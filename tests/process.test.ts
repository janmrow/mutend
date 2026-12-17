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
