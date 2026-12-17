import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertAssertionLineInBounds,
  decodeEditable,
  literalReplace,
  validateProductionPath,
  validateTestPath,
} from "../src/experiment/paths.js";
import { MutendError } from "../src/errors.js";

function reason(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof MutendError, `expected MutendError, got ${String(error)}`);
    return error.reasonCode;
  }
  throw new Error("expected function to throw");
}

test("literal replacement is exact and preserves replacement tokens literally", () => {
  assert.equal(literalReplace("a $& b $` c", "$& b", "$& $'"), "a $& $' $` c");
  assert.equal(literalReplace("x\ny\nz", "y", "line1\nline2"), "x\nline1\nline2\nz");
});

test("literal replacement rejects missing, ambiguous, empty and no-op", () => {
  assert.equal(reason(() => literalReplace("abc", "missing", "x")), "edit_not_applicable");
  assert.equal(reason(() => literalReplace("dup dup", "dup", "x")), "edit_ambiguous");
  assert.equal(reason(() => literalReplace("abc", "", "x")), "invalid_edit");
  assert.equal(reason(() => literalReplace("abc", "b", "b")), "invalid_edit");
  // Overlapping occurrences count as ambiguous ambiguity zone: "aa" in "aaa" occurs once non-overlapping from 0, next from 2 no match.
  assert.equal(literalReplace("aaa", "aa", "b"), "ba");
});

test("CRLF and BOM survive a decode-edit-encode round trip byte-for-byte outside the edit", () => {
  const original = Buffer.from("\uFEFFline1\r\nconst x = 1;\r\n", "utf8");
  const text = decodeEditable(original, "src/a.js");
  const edited = literalReplace(text, "const x = 1;", "const x = 2;");
  assert.equal(edited, "\uFEFFline1\r\nconst x = 2;\r\n");
  assert.deepEqual(Buffer.from(edited, "utf8").subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
});

test("binary and invalid UTF-8 edit targets are rejected", () => {
  assert.equal(reason(() => decodeEditable(Buffer.from([0x61, 0x00, 0x62]), "src/a.js")), "unsupported_file_content");
  assert.equal(reason(() => decodeEditable(Buffer.from([0xff, 0xfe, 0x61]), "src/a.js")), "unsupported_file_content");
});

test("production path rules", () => {
  for (const ok of ["src/a.ts", "lib/deep/file-name.test-utils.js", "app/ui/page.html", "src/my file.js"]) {
    assert.doesNotThrow(() => validateProductionPath(ok), ok);
  }
  const bad: Array<[string, string]> = [
    ["src/../etc/passwd", "invalid_path"],
    ["/abs/src/a.js", "invalid_path"],
    ["src\\a.js", "invalid_path"],
    ["src/.hidden/a.js", "invalid_path"],
    ["src/a.spec.ts", "unsupported_mutation_path"],
    ["src/a.test.ts", "unsupported_mutation_path"],
    ["tests/helper.ts", "unsupported_mutation_path"],
    ["src/__snapshots__/a.ts", "unsupported_mutation_path"],
    ["src/node_modules/pkg/index.js", "unsupported_mutation_path"],
    ["dist/out.js", "unsupported_mutation_path"],
    ["src/data.json", "unsupported_mutation_path"],
    ["other/a.js", "unsupported_mutation_path"],
    ["src//a.js", "invalid_path"],
    ["src/./a.js", "invalid_path"],
  ];
  for (const [path, expected] of bad) {
    assert.equal(reason(() => validateProductionPath(path)), expected, path);
  }
});

test("test path rules", () => {
  for (const ok of ["e2e/slots.spec.ts", "tests/deep/login.test.js", "e2e/a.spec.tsx"]) {
    assert.doesNotThrow(() => validateTestPath(ok), ok);
  }
  const bad: Array<[string, string]> = [
    ["src/slots.spec.ts", "unsupported_test_path"],
    ["e2e/helper.ts", "unsupported_test_path"],
    ["e2e/slots.spec.py", "unsupported_test_path"],
    ["../e2e/slots.spec.ts", "invalid_path"],
    ["e2e\\slots.spec.ts", "invalid_path"],
  ];
  for (const [path, expected] of bad) {
    assert.equal(reason(() => validateTestPath(path)), expected, path);
  }
});

test("assertion line bounds use 1-based lines with trailing newline handling", () => {
  assert.doesNotThrow(() => assertAssertionLineInBounds("a\nb\n", 2, "file"));
  assert.equal(reason(() => assertAssertionLineInBounds("a\nb\n", 3, "file")), "assertion_line_out_of_bounds");
  assert.equal(reason(() => assertAssertionLineInBounds("a\nb", 3, "file")), "assertion_line_out_of_bounds");
  assert.doesNotThrow(() => assertAssertionLineInBounds("a\nb", 2, "file"));
});
