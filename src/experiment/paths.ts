import { fail } from "../errors.js";

const PRODUCTION_ROOTS = new Set(["src", "lib", "app"]);
const PRODUCTION_EXTENSIONS = new Set([
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".css", ".html", ".htm",
]);
const TEST_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"]);
const FORBIDDEN_SEGMENTS = new Set([
  "node_modules", "dist", "build", "coverage", "test", "tests", "e2e", "__tests__",
  "fixtures", "fixture", "__snapshots__", "snapshots", ".git",
]);

export function splitRelativePath(path: string, stage = "validation"): string[] {
  if (path.length === 0 || path.length > 512) {
    fail(stage, "invalid_path", `Path "${path}" has an invalid length.`, "Use a repository-relative path below 512 characters.");
  }
  if (path.startsWith("/") || path.endsWith("/")) {
    fail(stage, "invalid_path", `Path "${path}" must be relative and must not end with "/".`);
  }
  if (path.includes("\\")) {
    fail(stage, "invalid_path", `Path "${path}" must use "/" separators, not backslashes.`);
  }
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\u0000-\u001F\u007F]/.test(path)) {
    fail(stage, "invalid_path", `Path "${path}" contains control characters.`);
  }
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      fail(stage, "invalid_path", `Path "${path}" contains an empty, "." or ".." segment.`, "Use a plain repository-relative path without traversal.");
    }
    if (segment.startsWith(".")) {
      fail(stage, "invalid_path", `Path "${path}" contains a hidden segment "${segment}".`, "MutEnd does not edit hidden paths.");
    }
    if (segment.endsWith(".") || segment.endsWith(" ")) {
      fail(stage, "invalid_path", `Path "${path}" contains a segment ending with "." or a space.`);
    }
  }
  return segments;
}

function extensionOf(basename: string): string {
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? basename.slice(dot).toLowerCase() : "";
}

function isTestBasename(basename: string): boolean {
  return /\.spec\.[^.]+$/.test(basename) || /\.test\.[^.]+$/.test(basename) || basename.includes(".snap");
}

/** Validate the mutation target: an existing-family production source file. */
export function validateProductionPath(path: string): void {
  const segments = splitRelativePath(path);
  const root = segments[0] ?? "";
  if (!PRODUCTION_ROOTS.has(root)) {
    fail("validation", "unsupported_mutation_path", `Mutation file "${path}" must be under src/, lib/ or app/.`, "Point the mutation at a production source file under src/, lib/ or app/.");
  }
  for (const segment of segments) {
    if (segment.startsWith(".")) {
      fail("validation", "unsupported_mutation_path", `Mutation file "${path}" contains a hidden segment.`);
    }
    if (FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) {
      fail("validation", "unsupported_mutation_path", `Mutation file "${path}" is inside a test, fixture, generated-output or tooling directory.`);
    }
  }
  const basename = segments[segments.length - 1] ?? "";
  if (isTestBasename(basename)) {
    fail("validation", "unsupported_mutation_path", `Mutation file "${path}" looks like a test or snapshot file.`, "The mutation must target production code, not a test file.");
  }
  if (!PRODUCTION_EXTENSIONS.has(extensionOf(basename))) {
    fail("validation", "unsupported_mutation_path", `Mutation file "${path}" has an unsupported extension.`, "Supported production extensions: js/mjs/cjs/jsx/ts/tsx/mts/cts/css/html/htm.");
  }
}

/** Validate the selected test file pattern (applicability is checked against the snapshot). */
export function validateTestPath(path: string): void {
  const segments = splitRelativePath(path);
  const root = segments[0] ?? "";
  if (root !== "tests" && root !== "e2e") {
    fail("validation", "unsupported_test_path", `Test file "${path}" must be under tests/ or e2e/.`, "Move the selection to a conventional *.spec.* or *.test.* file under tests/ or e2e/.");
  }
  const basename = segments[segments.length - 1] ?? "";
  if (!/\.spec\.[^.]+$/.test(basename) && !/\.test\.[^.]+$/.test(basename)) {
    fail("validation", "unsupported_test_path", `Test file "${path}" must match *.spec.* or *.test.*.`);
  }
  if (!TEST_EXTENSIONS.has(extensionOf(basename))) {
    fail("validation", "unsupported_test_path", `Test file "${path}" has an unsupported extension.`);
  }
}

/**
 * One exact literal replacement. Returns the edited text.
 * Throws MutendError for empty `before`, no-op edits, or zero/multiple matches.
 */
export function literalReplace(text: string, before: string, after: string, stage = "validation", label = "edit"): string {
  if (before.length === 0) {
    fail(stage, "invalid_edit", `The ${label} has an empty "before" text.`);
  }
  if (before === after) {
    fail(stage, "invalid_edit", `The ${label} is a no-op ("before" equals "after").`, "Change the replacement so it actually alters the file.");
  }
  let count = 0;
  let index = -1;
  let from = 0;
  for (;;) {
    const at = text.indexOf(before, from);
    if (at === -1) break;
    count += 1;
    if (index === -1) index = at;
    from = at + 1; // count overlapping occurrences too: "aa" in "aaa" is ambiguous
    if (count > 1) break;
  }
  if (count === 0) {
    fail(stage, "edit_not_applicable", `The ${label} "before" text was not found in the target file.`, "Check the pinned revision and copy the exact literal text from that file.");
  }
  if (count > 1) {
    fail(stage, "edit_ambiguous", `The ${label} "before" text matches more than once in the target file.`, "Include enough surrounding context so the literal replacement is unique.");
  }
  return text.slice(0, index) + after + text.slice(index + before.length);
}

export function lineCount(text: string): number {
  if (text.length === 0) return 0;
  const lines = text.split("\n");
  return text.endsWith("\n") ? lines.length - 1 : lines.length;
}

export function assertAssertionLineInBounds(text: string, line: number, label: string): void {
  const count = lineCount(text);
  if (line < 1 || line > count) {
    fail("validation", "assertion_line_out_of_bounds", `Declared assertion line ${line} is outside ${label} (which has ${count} lines).`, "Set assertionLine to the 1-based line of the target expect(...) call at the pinned revision.");
  }
}

/** Decode a file that will be edited: strict UTF-8, no NUL/binary content. */
export function decodeEditable(bytes: Buffer, path: string): string {
  if (bytes.includes(0)) {
    fail("validation", "unsupported_file_content", `File "${path}" contains NUL bytes and looks binary.`, "MutEnd only edits UTF-8 text files.");
  }
  try {
    // ignoreBOM keeps a leading U+FEFF so re-encoding preserves the original bytes.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return fail("validation", "unsupported_file_content", `File "${path}" is not valid UTF-8.`, "MutEnd only edits UTF-8 text files.");
  }
}
