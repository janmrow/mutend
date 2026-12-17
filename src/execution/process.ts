import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  spawnError: string | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
}

export interface RunProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  killGraceMs?: number;
  maxOutputBytes?: number;
  /** Set by the caller when SIGINT/SIGTERM arrives; checked periodically. */
  abortSignal?: AbortSignal;
  /**
   * Record descendant PIDs (with /proc starttime identity) while the child
   * runs and terminate any that survive it. Needed for Playwright
   * webServers, which Playwright launches detached in their own process
   * groups: killing the Playwright group alone would orphan them. Ownership
   * is by recorded ancestry plus starttime re-verification immediately
   * before signalling — never by port, name, or a bare recycled PID.
   */
  trackDescendants?: boolean;
}

interface ProcInfo {
  state: string;
  ppid: number;
  pgrp: number;
  /** /proc/<pid>/stat field 22: process start time in clock ticks since boot. */
  starttime: number;
}

function parseProcStat(stat: string): ProcInfo | null {
  const close = stat.lastIndexOf(")");
  if (close === -1) return null;
  const fields = stat.slice(close + 2).split(" ");
  // After comm: [0]=state(3) [1]=ppid(4) [2]=pgrp(5) ... [19]=starttime(22)
  const state = fields[0] ?? "";
  const ppid = Number(fields[1]);
  const pgrp = Number(fields[2]);
  const starttime = Number(fields[19]);
  if (!state || !Number.isInteger(ppid) || !Number.isInteger(pgrp) || !Number.isFinite(starttime)) return null;
  return { state, ppid, pgrp, starttime };
}

function readProcEntry(pid: number): ProcInfo | null {
  try {
    return parseProcStat(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return null;
  }
}

function readProcTable(): Map<number, ProcInfo> {
  const table = new Map<number, ProcInfo>();
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return table;
  }
  for (const name of names) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const info = readProcEntry(pid);
    if (info) table.set(pid, info);
  }
  return table;
}

function descendantsOf(rootPid: number, table: Map<number, ProcInfo>): number[] {
  const found: number[] = [];
  const queue = [rootPid];
  const seen = new Set([rootPid]);
  while (queue.length > 0) {
    const parent = queue.pop() ?? rootPid;
    for (const [pid, info] of table) {
      if (info.ppid === parent && !seen.has(pid)) {
        seen.add(pid);
        found.push(pid);
        queue.push(pid);
      }
    }
  }
  return found;
}

interface TrackedDescendant {
  starttime: number;
  pgrp: number;
}

/**
 * Signal a tracked descendant only if its current /proc identity still
 * matches the recorded one (same starttime, not a zombie). A recycled PID
 * belongs to a different process incarnation and is never signalled.
 * Group signalling requires the process to still lead its recorded group.
 */
function signalVerified(pid: number, entry: TrackedDescendant, signal: NodeJS.Signals): boolean {
  const current = readProcEntry(pid);
  if (!current || current.starttime !== entry.starttime || current.state === "Z" || current.state === "X") {
    return false;
  }
  try {
    if (entry.pgrp === pid && current.pgrp === pid) process.kill(-pid, signal);
    else process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function stillOurs(pid: number, entry: TrackedDescendant): boolean {
  const current = readProcEntry(pid);
  return current !== null && current.starttime === entry.starttime && current.state !== "Z" && current.state !== "X";
}

class BoundedCapture {
  private chunks: Buffer[] = [];
  private kept = 0;
  truncated = false;

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): void {
    if (this.kept >= this.maxBytes) {
      this.truncated = true;
      return;
    }
    const room = this.maxBytes - this.kept;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.kept += room;
      this.truncated = true;
    } else {
      this.chunks.push(chunk);
      this.kept += chunk.length;
    }
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

function killGroup(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (child.pid === undefined) {
    child.kill(signal);
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Process already gone.
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * Supervised child process: argument array, no shell, bounded capture with
 * continued draining, timeout and abort escalation over the process group.
 * Completion is driven by `exit` (not only `close`), so a detached
 * descendant holding inherited stdio pipes open cannot hang the promise:
 * tracked descendants are terminated (identity-verified) and the run always
 * resolves within timeout + grace + a bounded cleanup window.
 */
export function runProcess(options: RunProcessOptions): Promise<ProcessResult> {
  const graceMs = options.killGraceMs ?? 5_000;
  const maxOutput = options.maxOutputBytes ?? 2 * 1024 * 1024;
  const started = Date.now();
  const stdout = new BoundedCapture(maxOutput);
  const stderr = new BoundedCapture(maxOutput);

  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: false,
        spawnError: error instanceof Error ? error.message : String(error),
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        durationMs: Date.now() - started,
      });
      return;
    }

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let graceTimer: NodeJS.Timeout | null = null;
    let hardTimer: NodeJS.Timeout | null = null;

    const finish = (partial: Partial<ProcessResult>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (hardTimer) clearTimeout(hardTimer);
      options.abortSignal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode: partial.exitCode ?? null,
        signal: partial.signal ?? null,
        timedOut,
        aborted,
        spawnError: partial.spawnError ?? null,
        stdout: stdout.text(),
        stderr: stderr.text(),
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        durationMs: Date.now() - started,
      });
    };

    let escalationStarted = false;
    const escalate = (): void => {
      if (escalationStarted) return;
      escalationStarted = true;
      killGroup(child, "SIGTERM");
      graceTimer = setTimeout(() => killGroup(child, "SIGKILL"), graceMs);
      graceTimer.unref?.();
      // Last resort: if `exit` never arrives (uninterruptible sleep), still
      // complete so callers cannot hang beyond timeout + grace + cleanup.
      hardTimer = setTimeout(() => complete({ exitCode: null, signal: "SIGKILL" }), graceMs + 2_000);
      hardTimer.unref?.();
    };

    const onAbort = (): void => {
      aborted = true;
      escalate();
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      escalate();
    }, options.timeoutMs);
    timeoutTimer.unref?.();

    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        aborted = true;
        escalate();
      } else {
        options.abortSignal.addEventListener("abort", onAbort, { once: true });
      }
    }

    // Record descendants (with starttime identity) while the child runs.
    const trackedDescendants = new Map<number, TrackedDescendant>();
    let scanTimer: NodeJS.Timeout | null = null;
    if (options.trackDescendants && child.pid !== undefined) {
      const rootPid = child.pid;
      const scan = (): void => {
        const table = readProcTable();
        const current = descendantsOf(rootPid, table);
        const currentSet = new Set(current);
        for (const pid of current) {
          const info = table.get(pid);
          if (info) trackedDescendants.set(pid, { starttime: info.starttime, pgrp: info.pgrp });
        }
        // Prune entries that vanished or were recycled during scans — but
        // only while the root is demonstrably alive. Once the root dies its
        // descendants are reparented and stop appearing as descendants;
        // pruning then would forget exactly the orphans we must clean up.
        // Identity is re-verified by starttime before signalling.
        const rootInfo = table.get(rootPid);
        if (rootInfo && rootInfo.state !== "Z" && rootInfo.state !== "X") {
          for (const [pid, entry] of trackedDescendants) {
            const info = table.get(pid);
            if (!currentSet.has(pid) || !info || info.starttime !== entry.starttime) {
              trackedDescendants.delete(pid);
            }
          }
        }
      };
      scan();
      scanTimer = setInterval(scan, 100);
      scanTimer.unref?.();
    }

    const cleanupDescendants = async (): Promise<void> => {
      if (scanTimer) clearInterval(scanTimer);
      scanTimer = null;
      if (!options.trackDescendants || trackedDescendants.size === 0) return;
      const rootPid = child.pid;
      const survivors = [...trackedDescendants.entries()].filter(
        ([pid, entry]) => pid !== rootPid && stillOurs(pid, entry),
      );
      if (survivors.length === 0) return;
      for (const [pid, entry] of survivors) signalVerified(pid, entry, "SIGTERM");
      const deadline = Date.now() + graceMs;
      while (Date.now() < deadline) {
        if (survivors.every(([pid, entry]) => !stillOurs(pid, entry))) return;
        await delay(100);
      }
      for (const [pid, entry] of survivors) {
        if (stillOurs(pid, entry)) signalVerified(pid, entry, "SIGKILL");
      }
      const killDeadline = Date.now() + 1_000;
      while (Date.now() < killDeadline) {
        if (survivors.every(([pid, entry]) => !stillOurs(pid, entry))) return;
        await delay(100);
      }
    };

    let closeResolve: () => void = () => undefined;
    const closedPromise = new Promise<void>((resolvePromise) => {
      closeResolve = resolvePromise;
    });
    child.on("close", () => closeResolve());

    let completionStarted = false;
    const complete = (partial: Partial<ProcessResult>): void => {
      if (completionStarted) return;
      completionStarted = true;
      // The child already exited: a deadline expiring during cleanup must
      // not retroactively turn a completed run into a timeout.
      clearTimeout(timeoutTimer);
      void (async () => {
        await cleanupDescendants();
        // Let stdio drain briefly after `exit`; descendants are gone by now,
        // so inherited pipes end and `close` follows promptly.
        let drainTimer: NodeJS.Timeout | null = null;
        const drainTimeout = new Promise<void>((resolvePromise) => {
          drainTimer = setTimeout(resolvePromise, 500);
        });
        let closed = false;
        void closedPromise.then(() => {
          closed = true;
        });
        await Promise.race([closedPromise, drainTimeout]);
        if (drainTimer) clearTimeout(drainTimer);
        if (!closed) {
          // Destroying undrained streams may drop buffered output; say so.
          stdout.truncated = true;
          stderr.truncated = true;
        }
        try {
          child.stdout?.destroy();
        } catch {
          // Stream already closed.
        }
        try {
          child.stderr?.destroy();
        } catch {
          // Stream already closed.
        }
        finish(partial);
      })();
    };

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => complete({ spawnError: error.message }));
    child.on("exit", (code, signal) => complete({ exitCode: code, signal }));
  });
}
