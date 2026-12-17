import { spawn } from "node:child_process";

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

    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => finish({ spawnError: error.message }));
    child.on("close", (code, signal) => finish({ exitCode: code, signal }));
  });
}
