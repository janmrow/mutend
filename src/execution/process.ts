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
   * Record descendant PIDs (via /proc) while the child runs and terminate
   * any that survive it. Needed for Playwright webServers, which Playwright
   * launches detached in their own process groups: killing the Playwright
   * group alone would orphan them. Ownership is by recorded ancestry from
   * this invocation's child — never by port or process name.
   */
  trackDescendants?: boolean;
}

function readProcTable(): Map<number, { ppid: number; pgrp: number }> {
  const table = new Map<number, { ppid: number; pgrp: number }>();
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return table;
  }
  for (const name of names) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      if (close === -1) continue;
      const fields = stat.slice(close + 2).split(" ");
      // fields after comm: state ppid pgrp ...
      const ppid = Number(fields[1]);
      const pgrp = Number(fields[2]);
      if (Number.isInteger(ppid) && Number.isInteger(pgrp)) table.set(pid, { ppid, pgrp });
    } catch {
      // Process exited during the scan.
    }
  }
  return table;
}

function descendantsOf(rootPid: number, table: Map<number, { ppid: number; pgrp: number }>): number[] {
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

function signalPidGroup(pid: number, pgrp: number, signal: NodeJS.Signals): void {
  try {
    if (pgrp === pid) process.kill(-pid, signal);
    else process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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

/**
 * Supervised child process: argument array, no shell, bounded capture with
 * continued draining, timeout and abort escalation over the process group.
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

    const finish = (partial: Partial<ProcessResult>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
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

    const escalate = (): void => {
      killGroup(child, "SIGTERM");
      graceTimer = setTimeout(() => killGroup(child, "SIGKILL"), graceMs);
      graceTimer.unref?.();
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

    // Record descendants while the child runs (Playwright webServers are
    // detached into their own process groups and would otherwise orphan).
    const trackedDescendants = new Map<number, number>();
    let scanTimer: NodeJS.Timeout | null = null;
    if (options.trackDescendants && child.pid !== undefined) {
      const rootPid = child.pid;
      const scan = (): void => {
        const table = readProcTable();
        for (const pid of descendantsOf(rootPid, table)) {
          const info = table.get(pid);
          if (info) trackedDescendants.set(pid, info.pgrp);
        }
      };
      scan();
      scanTimer = setInterval(scan, 100);
      scanTimer.unref?.();
    }

    const cleanupDescendants = async (): Promise<void> => {
      if (scanTimer) clearInterval(scanTimer);
      if (!options.trackDescendants || trackedDescendants.size === 0) return;
      const rootPid = child.pid;
      const survivors = [...trackedDescendants.entries()].filter(([pid]) => pid !== rootPid && isAlive(pid));
      if (survivors.length === 0) return;
      for (const [pid, pgrp] of survivors) signalPidGroup(pid, pgrp, "SIGTERM");
      const deadline = Date.now() + graceMs;
      while (Date.now() < deadline) {
        if (survivors.every(([pid]) => !isAlive(pid))) return;
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
      }
      for (const [pid, pgrp] of survivors) {
        if (isAlive(pid)) signalPidGroup(pid, pgrp, "SIGKILL");
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => finish({ spawnError: error.message }));
    child.on("close", (code, signal) => {
      void cleanupDescendants().then(() => finish({ exitCode: code, signal }));
    });
  });
}
