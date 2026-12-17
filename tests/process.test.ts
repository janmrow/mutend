import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runProcess } from "../src/execution/process.js";

const ENV = { PATH: process.env["PATH"] ?? "/usr/bin:/bin" };

/** A zombie (state Z) is dead for our purposes: its adoptive parent reaps it. */
function processIsDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return true;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
    return state === "Z" || state === "X";
  } catch {
    return true;
  }
}

test("captures exit code and output without a shell", async () => {
  const result = await runProcess({
    command: process.execPath,
    args: ["-e", "process.stdout.write('hello'); process.exit(3)"],
    cwd: "/tmp",
    env: ENV,
    timeoutMs: 10_000,
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "hello");
  assert.equal(result.timedOut, false);
});

test("timeout terminates a sleeper promptly", async () => {
  const started = Date.now();
  const result = await runProcess({
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
    cwd: "/tmp",
    env: ENV,
    timeoutMs: 300,
    killGraceMs: 200,
  });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 5_000);
});

test("output is bounded but the child keeps being drained", async () => {
  const result = await runProcess({
    command: process.execPath,
    args: ["-e", "process.stdout.write('x'.repeat(200000))"],
    cwd: "/tmp",
    env: ENV,
    timeoutMs: 10_000,
    maxOutputBytes: 1024,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdoutTruncated, true);
  assert.ok(Buffer.byteLength(result.stdout, "utf8") <= 1024);
});

test("tracked detached descendants do not outlive the child", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "mutend-proc-"));
  const pidFile = join(dir, "grandchild.pid");
  try {
    const parentScript = `
      const { spawn } = require("node:child_process");
      const fs = require("node:fs");
      const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
      gc.unref();
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
      setTimeout(() => process.exit(0), 800);
    `;
    const result = await runProcess({
      command: process.execPath,
      args: ["-e", parentScript],
      cwd: "/tmp",
      env: ENV,
      timeoutMs: 10_000,
      killGraceMs: 300,
      trackDescendants: true,
    });
    assert.equal(result.exitCode, 0);
    const gcPid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(Number.isInteger(gcPid) && gcPid > 0);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
    assert.equal(processIsDead(gcPid), true, "detached grandchild survived its tracked parent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timeout with a pipe-holding detached descendant still resolves and cleans up", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "mutend-proc-"));
  const pidFile = join(dir, "grandchild.pid");
  try {
    const parentScript = `
      const { spawn } = require("node:child_process");
      const fs = require("node:fs");
      const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "inherit" });
      gc.unref();
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
      setInterval(() => {}, 1000);
    `;
    const started = Date.now();
    const result = await runProcess({
      command: process.execPath,
      args: ["-e", parentScript],
      cwd: "/tmp",
      env: ENV,
      timeoutMs: 800,
      killGraceMs: 300,
      trackDescendants: true,
    });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 8_000, `runProcess took ${Date.now() - started}ms despite timeout`);
    const gcPid = Number(readFileSync(pidFile, "utf8"));
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
    assert.equal(processIsDead(gcPid), true, "pipe-holding grandchild survived timeout cleanup");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("processes that are not recorded descendants are never signalled", async () => {
  const { spawn } = await import("node:child_process");
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  assert.ok(unrelated.pid !== undefined, "unrelated child has no pid");
  const unrelatedPid: number = unrelated.pid;
  unrelated.unref();
  try {
    const result = await runProcess({
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(0), 300)"],
      cwd: "/tmp",
      env: ENV,
      timeoutMs: 10_000,
      killGraceMs: 200,
      trackDescendants: true,
    });
    assert.equal(result.exitCode, 0);
    assert.doesNotThrow(() => process.kill(unrelatedPid, 0), "unrelated process was signalled");
  } finally {
    try { process.kill(-unrelatedPid, "SIGKILL"); } catch { /* already gone */ }
  }
});

test("spawn failure is reported, not thrown", async () => {
  const result = await runProcess({
    command: "/definitely/not/a/real/binary-mutend-test",
    args: [],
    cwd: "/tmp",
    env: ENV,
    timeoutMs: 5_000,
  });
  assert.ok(result.spawnError);
  assert.equal(result.exitCode, null);
});
