import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { test } from "node:test";
import { copyPreparedTree, findEscapingBinLink } from "../src/engine.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "mutend-engine-test-"));
}

function makePreparedTree(root: string): void {
  mkdirSync(join(root, "node_modules", "@playwright", "test"), { recursive: true });
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(root, "node_modules", "@playwright", "test", "cli.js"), "// cli\n", "utf8");
  // npm-generated relative binary link, as `npm ci` creates it.
  symlinkSync(join("..", "@playwright", "test", "cli.js"), join(root, "node_modules", ".bin", "playwright"));
}

test("REGRESSION: copied npm binaries resolve inside their own cell, not the prepared tree", async () => {
  const work = tempDir();
  try {
    const prepared = join(work, "prepared");
    const cell = join(work, "cell-B-1");
    makePreparedTree(prepared);

    await copyPreparedTree(prepared, cell);

    const binInCell = join(cell, "node_modules", ".bin", "playwright");
    // The relative link is preserved verbatim...
    assert.equal(readlinkSync(binInCell), join("..", "@playwright", "test", "cli.js"));
    // ...so it resolves into the cell copy...
    const resolved = realpathSync(binInCell);
    const cellReal = realpathSync(cell);
    assert.ok(resolved.startsWith(cellReal + sep), `${resolved} escapes ${cellReal}`);
    assert.equal(await findEscapingBinLink(cell), null);

    // ...and the copy is physically independent of the prepared tree.
    writeFileSync(join(cell, "node_modules", "@playwright", "test", "cli.js"), "// mutated in cell\n", "utf8");
    assert.equal(readFileSync(join(prepared, "node_modules", "@playwright", "test", "cli.js"), "utf8"), "// cli\n");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("escaping dependency binaries are detected before execution; internal broken links are not isolation failures", async () => {
  const work = tempDir();
  try {
    const prepared = join(work, "prepared");
    const cell = join(work, "cell-A-1");
    makePreparedTree(prepared);
    await copyPreparedTree(prepared, cell);

    // Absolute link escaping the cell.
    symlinkSync("/etc/hostname", join(cell, "node_modules", ".bin", "escaping-tool"));
    const problem = await findEscapingBinLink(cell);
    assert.ok(problem && problem.includes("escaping-tool"), problem ?? "no problem reported");

    // Broken link whose target stays inside the cell: not an isolation issue.
    rmSync(join(cell, "node_modules", ".bin", "escaping-tool"));
    symlinkSync(join("..", "missing", "cli.js"), join(cell, "node_modules", ".bin", "broken-tool"));
    assert.equal(await findEscapingBinLink(cell), null);

    // Broken relative link that lexically escapes the cell.
    rmSync(join(cell, "node_modules", ".bin", "broken-tool"));
    symlinkSync(join("..", "..", "..", "outside-tool"), join(cell, "node_modules", ".bin", "escaping-tool"));
    const escapingBroken = await findEscapingBinLink(cell);
    assert.ok(escapingBroken && escapingBroken.includes("escaping-tool"), escapingBroken ?? "no problem reported");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
