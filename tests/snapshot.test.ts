import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fillSizes, listTree, materialize, verifyIntegrity } from "../src/execution/snapshot.js";
import { makeTempRepo } from "./helpers.js";

test("snapshot materializes committed content only, preserving modes and space paths", async () => {
  const repo = makeTempRepo({
    "package.json": "{}\n",
    "src/with space.js": "export const committed = true;\n",
    "src/run.sh": "#!/bin/sh\necho hi\n",
  }, {
    beforeCommit: (dir) => {
      chmodSync(join(dir, "src/run.sh"), 0o755);
    },
    afterCommit: (dir) => {
      // Dirty working-tree change after commit must not leak into the snapshot.
      writeFileSync(join(dir, "src/with space.js"), "export const committed = false; // dirty\n", "utf8");
      writeFileSync(join(dir, "src/untracked.js"), "untracked\n", "utf8");
    },
  });
  try {
    const entries = await listTree(repo.dir, repo.sha);
    await fillSizes(repo.dir, entries);
    const dest = join(repo.dir, "..", `snap-${Date.now()}`);
    const state = await materialize(repo.dir, entries, dest);
    try {
      assert.equal(readFileSync(join(dest, "src/with space.js"), "utf8"), "export const committed = true;\n");
      assert.equal((statSync(join(dest, "src/run.sh")).mode & 0o111) !== 0, true);
      assert.equal(state.get("src/run.sh")?.mode, "100755");
      await verifyIntegrity(dest, state, "test");
      // Tamper and expect drift detection.
      writeFileSync(join(dest, "src/with space.js"), "tampered\n", "utf8");
      await assert.rejects(() => verifyIntegrity(dest, state, "test"), /changed unexpectedly/);
    } finally {
      const { rmSync } = await import("node:fs");
      rmSync(dest, { recursive: true, force: true });
    }
  } finally {
    repo.cleanup();
  }
});

test("committed symlinks are rejected", async () => {
  const repo = makeTempRepo({ "src/real.js": "export const x = 1;\n" }, (dir) => {
    symlinkSync("real.js", join(dir, "src/link.js"));
  });
  try {
    await assert.rejects(() => listTree(repo.dir, repo.sha), /symbolic link/);
  } finally {
    repo.cleanup();
  }
});
