import assert from "node:assert/strict";
import { test } from "node:test";
import { runProcess } from "../src/execution/process.js";

const ENV = { PATH: process.env["PATH"] ?? "/usr/bin:/bin" };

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
    assert.throws(() => process.kill(gcPid, 0), "detached grandchild survived its tracked parent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
