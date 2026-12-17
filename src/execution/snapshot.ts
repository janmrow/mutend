import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fail } from "../errors.js";
import { MAX_SNAPSHOT_FILES, MAX_SNAPSHOT_FILE_BYTES, MAX_SNAPSHOT_TOTAL_BYTES, TIMEOUTS } from "../limits.js";
import { runProcess } from "./process.js";

export interface TrackedEntry {
  path: string;
  mode: "100644" | "100755";
  oid: string;
  size: number;
}

export interface TrackedFileState {
  sha256: string;
  mode: "100644" | "100755";
}

export interface ResolvedRepo {
  root: string;
  head: string;
  objectFormat: string;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    LANG: "C",
  };
  if (process.env["PATH"]) env["PATH"] = process.env["PATH"];
  if (process.env["HOME"]) env["HOME"] = process.env["HOME"];
  return env;
}

async function gitText(repo: string, args: string[], stage: string, maxOutputBytes = 16 * 1024 * 1024, abortSignal?: AbortSignal): Promise<string> {
  const result = await runProcess({
    command: "git",
    args: ["-C", repo, ...args],
    cwd: repo,
    env: gitEnv(),
    timeoutMs: TIMEOUTS.gitMs,
    maxOutputBytes,
    ...(abortSignal ? { abortSignal } : {}),
  });
  if (result.aborted) {
    fail(stage, "interrupted", "Git read was interrupted.");
  }
  if (result.stdoutTruncated || result.stderrTruncated) {
    fail(stage, "snapshot_too_large", "A Git listing exceeded the output bound.", "Use MutEnd on a smaller consumer snapshot.");
  }
  if (result.spawnError) {
    fail(stage, "git_failed", `Git could not be executed: ${result.spawnError}`, "Install Git and ensure it is on PATH.");
  }
  if (result.timedOut) {
    fail(stage, "git_timeout", "A Git read operation timed out.");
  }
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim().split("\n")[0] ?? "";
    fail(stage, "git_failed", `Git failed (${args[0] ?? "command"}): ${detail}`);
  }
  return result.stdout;
}

/** Resolve a directory to its repository root, HEAD and object format. Read-only. */
export async function resolveRepo(dir: string, abortSignal?: AbortSignal): Promise<ResolvedRepo> {
  const top = (await gitText(dir, ["rev-parse", "--show-toplevel"], "preflight", undefined, abortSignal)).trim();
  if (!top) {
    fail("preflight", "not_a_git_repository", `"${dir}" is not inside a Git repository.`, "Pass --repo pointing at a Git repository (or run from its root).");
  }
  let objectFormat = "sha1";
  try {
    objectFormat = (await gitText(top, ["rev-parse", "--show-object-format"], "preflight", undefined, abortSignal)).trim() || "sha1";
  } catch {
    objectFormat = "sha1";
  }
  const head = (await gitText(top, ["rev-parse", "HEAD"], "preflight", undefined, abortSignal)).trim();
  if (!/^[0-9a-f]+$/.test(head)) {
    fail("preflight", "unborn_head", "The repository has no HEAD commit yet.", "Commit the consumer project first, then pin the experiment to that commit.");
  }
  return { root: top, head, objectFormat };
}

function validateSnapshotPath(path: string): void {
  if (path.length === 0 || path.startsWith("/")) {
    fail("snapshot", "unsupported_git_entry", `Tracked path "${path}" is not a plain relative path.`);
  }
  for (const segment of path.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      fail("snapshot", "unsupported_git_entry", `Tracked path "${path}" contains an unsafe segment.`);
    }
  }
  if (path.includes("\u0000")) {
    fail("snapshot", "unsupported_git_entry", "Tracked path contains a NUL byte.");
  }
}

/** List the committed tree at `base` without checkout hooks or filters. */
export async function listTree(repoRoot: string, base: string, abortSignal?: AbortSignal): Promise<TrackedEntry[]> {
  const raw = await gitText(repoRoot, ["ls-tree", "-r", "-z", "--full-tree", base], "snapshot", 64 * 1024 * 1024, abortSignal);
  const entries: TrackedEntry[] = [];
  const seen = new Set<string>();
  for (const record of raw.split("\u0000")) {
    if (!record) continue;
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(record);
    if (!match) {
      fail("snapshot", "unsupported_git_entry", "Could not parse a git ls-tree entry.");
    }
    const [, mode, type, oid, path] = match as unknown as [string, string, string, string, string];
    validateSnapshotPath(path);
    if (seen.has(path)) {
      fail("snapshot", "unsupported_git_entry", `Duplicate tracked path "${path}".`);
    }
    seen.add(path);
    if (type !== "blob") {
      fail("snapshot", "unsupported_git_entry", `Tracked path "${path}" is a submodule/gitlink.`, "Submodules are not supported; vendor or remove the submodule.");
    }
    if (mode === "120000") {
      fail("snapshot", "unsupported_symlink", `Tracked path "${path}" is a symbolic link.`, "Replace symlinks with regular files in the committed tree.");
    }
    if (mode !== "100644" && mode !== "100755") {
      fail("snapshot", "unsupported_git_entry", `Tracked path "${path}" has unsupported mode ${mode}.`);
    }
    entries.push({ path, mode, oid, size: -1 });
    if (entries.length > MAX_SNAPSHOT_FILES) {
      fail("snapshot", "snapshot_too_large", `The committed tree exceeds ${MAX_SNAPSHOT_FILES} files.`, "Use MutEnd on a smaller consumer snapshot.");
    }
  }
  return entries;
}

interface BatchSpawn {
  done: Promise<{ exitCode: number | null; stderr: string }>;
}

function spawnCatFile(repoRoot: string, args: string[], input: string, onData: (chunk: Buffer) => void, abortSignal?: AbortSignal): BatchSpawn {
  const child = spawn("git", ["-C", repoRoot, "cat-file", ...args], {
    cwd: repoRoot,
    env: gitEnv(),
    shell: false,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stderrChunks: Buffer[] = [];
  child.stdout?.on("data", onData);
  child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
  child.stdin?.end(input);
  const killChild = (): void => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      // already gone
    }
  };
  if (abortSignal) {
    if (abortSignal.aborted) killChild();
    else abortSignal.addEventListener("abort", killChild, { once: true });
  }
  const done = new Promise<{ exitCode: number | null; stderr: string }>((resolvePromise) => {
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, TIMEOUTS.gitMs);
    child.on("error", () => {
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", killChild);
      resolvePromise({ exitCode: null, stderr: Buffer.concat(stderrChunks).toString("utf8") });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", killChild);
      resolvePromise({ exitCode: code, stderr: Buffer.concat(stderrChunks).toString("utf8") });
    });
  });
  return { done };
}

/** Fill entry sizes via a single framed batch-check; enforces snapshot limits. */
export async function fillSizes(repoRoot: string, entries: TrackedEntry[], abortSignal?: AbortSignal): Promise<void> {
  if (entries.length === 0) return;
  const chunks: Buffer[] = [];
  const input = entries.map((entry) => entry.oid).join("\n") + "\n";
  const batch = spawnCatFile(repoRoot, ["--batch-check=%(objecttype) %(objectsize)"], input, (chunk) => chunks.push(chunk), abortSignal);
  const { exitCode, stderr } = await batch.done;
  if (abortSignal?.aborted) fail("snapshot", "interrupted", "Git read was interrupted.");
  if (exitCode !== 0) {
    fail("snapshot", "git_failed", `git cat-file --batch-check failed: ${stderr.trim().split("\n")[0] ?? ""}`);
  }
  const lines = Buffer.concat(chunks).toString("utf8").split("\n");
  let total = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const line = lines[i] ?? "";
    const match = /^blob (\d+)$/.exec(line.trim());
    if (!match) {
      fail("snapshot", "unsupported_git_entry", `Object for "${entry.path}" is missing or not a blob.`);
    }
    entry.size = Number(match[1]);
    if (entry.size > MAX_SNAPSHOT_FILE_BYTES) {
      fail("snapshot", "snapshot_too_large", `Tracked file "${entry.path}" exceeds the per-file snapshot limit.`, "Remove very large tracked files from the consumer snapshot.");
    }
    total += entry.size;
    if (total > MAX_SNAPSHOT_TOTAL_BYTES) {
      fail("snapshot", "snapshot_too_large", "The committed tree exceeds the total snapshot size limit.", "Use MutEnd on a smaller consumer snapshot.");
    }
  }
}

/**
 * Read selected blobs through one length-framed `git cat-file --batch` run.
 * Returns contents in the order requested.
 */
export async function readBlobs(repoRoot: string, entries: TrackedEntry[], abortSignal?: AbortSignal): Promise<Buffer[]> {
  const results: Buffer[] = [];
  let buffer = Buffer.alloc(0);
  let pending: { entry: TrackedEntry; remaining: number } | null = null;
  let currentChunks: Buffer[] = [];
  let headerText = "";
  let expectNewline = false;

  let streamError: unknown = null;
  const frames = spawnCatFile(
    repoRoot,
    ["--batch"],
    entries.map((entry) => entry.oid).join("\n") + "\n",
    (chunk: Buffer) => {
      if (streamError !== null) return;
      try {
        buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (expectNewline) {
          if (buffer.length === 0) return;
          if (buffer[0] !== 0x0a) {
            fail("snapshot", "git_failed", "Malformed git cat-file batch framing.");
          }
          buffer = buffer.subarray(1);
          expectNewline = false;
          continue;
        }
        if (pending === null) {
          const nl = buffer.indexOf(0x0a);
          if (nl === -1) return;
          headerText = buffer.subarray(0, nl).toString("utf8");
          buffer = buffer.subarray(nl + 1);
          const match = /^([0-9a-f]+) blob (\d+)$/.exec(headerText.trim());
          if (!match) {
            fail("snapshot", "git_failed", `Unexpected git cat-file header "${headerText.slice(0, 80)}".`);
          }
          const entry = entries[results.length];
          if (!entry || entry.oid !== match[1]) {
            fail("snapshot", "git_failed", "git cat-file batch response is out of sync.");
          }
          pending = { entry, remaining: Number(match[2]) };
          currentChunks = [];
          continue;
        }
        if (pending.remaining === 0) {
          results.push(Buffer.concat(currentChunks));
          currentChunks = [];
          pending = null;
          expectNewline = true;
          continue;
        }
        if (buffer.length === 0) return;
        const take = Math.min(buffer.length, pending.remaining);
        currentChunks.push(buffer.subarray(0, take));
        buffer = buffer.subarray(take);
        pending.remaining -= take;
        }
      } catch (error) {
        streamError = error;
      }
    },
    abortSignal,
  );
  const { exitCode, stderr } = await frames.done;
  if (abortSignal?.aborted) fail("snapshot", "interrupted", "Git read was interrupted.");
  if (streamError !== null) throw streamError;
  if (exitCode !== 0) {
    fail("snapshot", "git_failed", `git cat-file --batch failed: ${stderr.trim().split("\n")[0] ?? ""}`);
  }
  if (results.length !== entries.length) {
    fail("snapshot", "git_failed", "git cat-file --batch returned fewer objects than requested.");
  }
  return results;
}

/** Materialize the committed tree into `destDir`. Returns path -> state. */
export async function materialize(
  repoRoot: string,
  entries: TrackedEntry[],
  destDir: string,
  abortSignal?: AbortSignal,
): Promise<Map<string, TrackedFileState>> {
  await mkdir(destDir, { recursive: true });
  const contents = await readBlobs(repoRoot, entries, abortSignal);
  const state = new Map<string, TrackedFileState>();
  const destRoot = resolve(destDir);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const content = contents[i];
    if (!entry || !content) continue;
    const target = resolve(join(destRoot, entry.path));
    if (target !== destRoot && !target.startsWith(destRoot + sep)) {
      fail("snapshot", "unsupported_git_entry", `Tracked path "${entry.path}" escapes the snapshot directory.`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, { mode: entry.mode === "100755" ? 0o755 : 0o644 });
    await chmod(target, entry.mode === "100755" ? 0o755 : 0o644);
    state.set(entry.path, { sha256: sha256Hex(content), mode: entry.mode });
  }
  return state;
}

export async function hashFileContent(path: string): Promise<string> {
  return sha256Hex(await readFile(path));
}

/**
 * Verify every tracked file in `dir` still matches `expected` exactly:
 * present, regular file (not a symlink), same bytes, same executable bit.
 */
export async function verifyIntegrity(
  dir: string,
  expected: Map<string, TrackedFileState>,
  stageLabel: string,
): Promise<void> {
  for (const [path, want] of expected) {
    const target = join(dir, path);
    let stats;
    try {
      stats = await lstat(target);
    } catch {
      return fail("execution", "source_drift", `${stageLabel}: tracked file "${path}" disappeared.`, "The consumer build or test modified tracked files; MutEnd cannot attribute the result.");
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return fail("execution", "source_drift", `${stageLabel}: tracked file "${path}" is no longer a regular file.`);
    }
    const modeNow: "100644" | "100755" = (stats.mode & 0o111) !== 0 ? "100755" : "100644";
    if (modeNow !== want.mode) {
      return fail("execution", "source_drift", `${stageLabel}: tracked file "${path}" changed mode.`);
    }
    const digest = sha256Hex(await readFile(target));
    if (digest !== want.sha256) {
      return fail("execution", "source_drift", `${stageLabel}: tracked file "${path}" changed unexpectedly.`, "The consumer build or test modified tracked files; MutEnd cannot attribute the result.");
    }
  }
}
