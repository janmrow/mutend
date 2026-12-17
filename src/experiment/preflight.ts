import { fail } from "../errors.js";
import { MAX_EDITED_FILE_BYTES } from "../limits.js";
import type { ExperimentV1 } from "../protocol/types.js";
import { fillSizes, listTree, readBlobs, resolveRepo, sha256Hex, type ResolvedRepo, type TrackedEntry } from "../execution/snapshot.js";
import {
  assertAssertionLineInBounds,
  decodeEditable,
  literalReplace,
  validateProductionPath,
  validateTestPath,
} from "./paths.js";

export interface Preflight {
  repo: ResolvedRepo;
  entries: TrackedEntry[];
  playwrightVersion: string;
  lockfileDigest: string;
  configFile: string;
  mutationOriginalText: string;
  mutationEditedText: string;
  testOriginalText: string;
  testCandidateText: string | null;
  preview: {
    mutation: { file: string; before: string; after: string; originalSha256: string; editedSha256: string };
    candidate: { before: string; after: string; assertionLine: number; originalSha256: string; editedSha256: string } | null;
  };
}

export function assertPlatform(): void {
  if (process.platform !== "linux") {
    fail(
      "preflight",
      "unsupported_platform",
      `MutEnd MVP supports Linux only (current platform: ${process.platform}).`,
      "Run MutEnd on Linux, or use WSL2 on Windows.",
    );
  }
}

function parseJsonBytes(bytes: Buffer, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    return fail("preflight", "unsupported_project", `${label} is not valid JSON.`, "Fix the tracked manifest/lockfile at the pinned revision.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return fail("preflight", "unsupported_project", `${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

const UNSUPPORTED_DEP_PREFIXES = [
  "file:", "link:", "portal:", "git+", "git@", "github:", "gitlab:", "bitbucket:", "git://", "ssh://", "git+ssh:", "workspace:", "catalog:",
];

function assertOrdinaryDependencies(deps: Record<string, string>, extra: unknown, packageName: string): void {
  const check = (name: string, spec: string): void => {
    const lower = spec.toLowerCase();
    if (
      UNSUPPORTED_DEP_PREFIXES.some((prefix) => lower.startsWith(prefix)) ||
      lower.endsWith(".tgz") ||
      lower.endsWith(".tar.gz") ||
      lower.endsWith(".git") ||
      /^[\w.-]+\/[\w.-]+$/.test(spec) // owner/repo GitHub shorthand
    ) {
      fail(
        "preflight",
        "unsupported_dependency",
        `Dependency "${name}" in package.json uses unsupported spec "${spec}".`,
        "MutEnd supports ordinary registry dependencies only (no file:, link:, tarball or Git dependencies).",
      );
    }
  };
  for (const [name, spec] of Object.entries(deps)) check(name, spec);
  if (typeof extra === "object" && extra !== null && !Array.isArray(extra)) {
    for (const [name, spec] of Object.entries(extra)) {
      if (typeof spec === "string") check(name, spec);
      else if (typeof spec === "object" && spec !== null) assertOrdinaryDependencies({}, spec, packageName);
    }
  }
}

const CONFIG_PATTERN = /^playwright\.config\.(ts|js|mjs|cjs|mts|cts)$/;

/**
 * Non-executing preflight against the pinned committed tree.
 * Reads tracked blobs only; imports no consumer code and installs nothing.
 */
export async function preflight(repoDir: string, experiment: ExperimentV1, abortSignal?: AbortSignal): Promise<Preflight> {
  assertPlatform();
  validateProductionPath(experiment.mutation.file);
  validateTestPath(experiment.test.file);
  if (experiment.mutation.file === experiment.test.file) {
    fail("validation", "invalid_path", "The mutation file and the test file must differ.");
  }

  const repo = await resolveRepo(repoDir, abortSignal);
  const expectedLength = repo.objectFormat === "sha256" ? 64 : 40;
  if (experiment.base.length !== expectedLength) {
    fail(
      "preflight",
      "base_format_mismatch",
      `Experiment base is ${experiment.base.length} hex characters but this repository uses ${repo.objectFormat} object IDs (${expectedLength}).`,
      "Pin the full commit ID reported by `git rev-parse HEAD`.",
    );
  }
  if (experiment.base !== repo.head) {
    fail(
      "preflight",
      "stale_base",
      `Experiment base ${experiment.base.slice(0, 12)}… does not match the repository HEAD ${repo.head.slice(0, 12)}….`,
      "Update the experiment base to the current HEAD (`git rev-parse HEAD`) or check out that commit; MutEnd never rebases a plan silently.",
    );
  }

  const entries = await listTree(repo.root, experiment.base, abortSignal);
  await fillSizes(repo.root, entries, abortSignal);
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));

  if (byPath.has(".npmrc")) {
    fail("preflight", "unsupported_npmrc", "The consumer tracks a project .npmrc file.", "Project .npmrc files are not supported; move registry configuration to trusted machine-level configuration.");
  }
  if (byPath.has(".gitmodules")) {
    fail("preflight", "unsupported_submodules", "The consumer tracks .gitmodules (submodules).", "Submodules are not supported in the MVP.");
  }
  if (byPath.has("npm-shrinkwrap.json")) {
    fail(
      "preflight",
      "conflicting_lockfile",
      "The consumer tracks npm-shrinkwrap.json alongside package-lock.json; npm gives the shrinkwrap precedence, so the versions `npm ci` installs could differ from the package-lock.json versions MutEnd reports.",
      "Remove the tracked npm-shrinkwrap.json; package-lock.json is the single supported npm lockfile.",
    );
  }

  const packageEntry = byPath.get("package.json");
  if (!packageEntry) {
    fail("preflight", "unsupported_project", "No tracked package.json at the repository root.", "The MVP supports trusted npm projects rooted at the Git root.");
  }
  const lockEntry = byPath.get("package-lock.json");
  if (!lockEntry) {
    fail("preflight", "unsupported_project", "No tracked package-lock.json at the repository root.", "Commit the npm lockfile so dependencies install reproducibly with `npm ci`.");
  }
  const mutationEntry = byPath.get(experiment.mutation.file);
  if (!mutationEntry) {
    fail("preflight", "target_file_missing", `Mutation file "${experiment.mutation.file}" is not tracked at the pinned revision.`, "Check the path against `git ls-tree` at the pinned commit.");
  }
  const testEntry = byPath.get(experiment.test.file);
  if (!testEntry) {
    fail("preflight", "target_file_missing", `Test file "${experiment.test.file}" is not tracked at the pinned revision.`, "Select an existing tracked Playwright test file.");
  }
  const configEntries = entries.filter((entry) => CONFIG_PATTERN.test(entry.path));
  if (configEntries.length === 0) {
    fail("preflight", "unsupported_project", "No playwright.config.* file at the repository root.", "The MVP requires a Playwright configuration file at the repository root.");
  }
  if (configEntries.length > 1) {
    fail("preflight", "unsupported_project", "Multiple playwright.config.* files at the repository root are ambiguous.", "Keep exactly one root Playwright configuration.");
  }
  const configFile = configEntries[0]?.path ?? "";

  for (const [label, entry] of [["mutation file", mutationEntry], ["test file", testEntry]] as const) {
    if (entry.size > MAX_EDITED_FILE_BYTES) {
      fail("preflight", "edit_target_too_large", `The ${label} "${entry.path}" exceeds the ${MAX_EDITED_FILE_BYTES} byte edit limit.`);
    }
  }

  const selected = [packageEntry, lockEntry, mutationEntry, testEntry];
  const contents = await readBlobs(repo.root, selected, abortSignal);
  const [packageBytes, lockBytes, mutationBytes, testBytes] = contents as [Buffer, Buffer, Buffer, Buffer];
  const lockfileDigest = sha256Hex(lockBytes);

  const manifest = parseJsonBytes(packageBytes, "package.json");
  if ("workspaces" in manifest) {
    fail("preflight", "unsupported_workspace", "package.json declares npm workspaces.", "Workspace layouts are not supported in the MVP; use a single-package project.");
  }
  const dependencies = stringRecord(manifest["dependencies"]);
  const devDependencies = stringRecord(manifest["devDependencies"]);
  const optionalDependencies = stringRecord(manifest["optionalDependencies"]);
  const peerDependencies = stringRecord(manifest["peerDependencies"]);
  assertOrdinaryDependencies(
    { ...dependencies, ...devDependencies, ...optionalDependencies, ...peerDependencies },
    manifest["overrides"],
    "package.json",
  );
  if (!("@playwright/test" in dependencies) && !("@playwright/test" in devDependencies)) {
    fail("preflight", "playwright_missing", "@playwright/test is not listed in package.json dependencies.", "Add @playwright/test as a devDependency and commit the updated lockfile.");
  }

  const scripts = stringRecord(manifest["scripts"]);
  if (experiment.build !== null) {
    const script = scripts[experiment.build];
    if (!script) {
      fail("preflight", "build_script_missing", `npm script "${experiment.build}" does not exist in package.json.`, "Declare the build script at the pinned revision or set \"build\" to null.");
    }
    if (`pre${experiment.build}` in scripts || `post${experiment.build}` in scripts) {
      fail("preflight", "unsupported_lifecycle_script", `The build script "${experiment.build}" has pre/post lifecycle scripts.`, "Inline pre/post steps into the build script itself; implicit lifecycle scripts are not executed.");
    }
  }

  const lockfile = parseJsonBytes(lockBytes, "package-lock.json");
  const packagesRoot = lockfile["packages"];
  const playwrightEntry =
    typeof packagesRoot === "object" && packagesRoot !== null && !Array.isArray(packagesRoot)
      ? (packagesRoot as Record<string, unknown>)["node_modules/@playwright/test"]
      : undefined;
  const playwrightVersion = stringRecord(playwrightEntry)["version"];
  if (!playwrightVersion) {
    fail("preflight", "playwright_not_locked", "package-lock.json does not contain node_modules/@playwright/test.", "Install @playwright/test through the lockfile so the consumer runner version is pinned.");
  }

  const mutationOriginalText = decodeEditable(mutationBytes, experiment.mutation.file);
  const mutationEditedText = literalReplace(
    mutationOriginalText,
    experiment.mutation.before,
    experiment.mutation.after,
    "validation",
    "mutation",
  );
  if (Buffer.byteLength(mutationEditedText, "utf8") > MAX_EDITED_FILE_BYTES) {
    fail("preflight", "edit_target_too_large", "The edited mutation file would exceed the size limit.");
  }

  const testOriginalText = decodeEditable(testBytes, experiment.test.file);
  assertAssertionLineInBounds(testOriginalText, experiment.test.assertionLine, "original test file");
  let testCandidateText: string | null = null;
  let candidatePreview: Preflight["preview"]["candidate"] = null;
  if (experiment.candidate) {
    testCandidateText = literalReplace(
      testOriginalText,
      experiment.candidate.before,
      experiment.candidate.after,
      "validation",
      "candidate",
    );
    assertAssertionLineInBounds(testCandidateText, experiment.candidate.assertionLine, "candidate test file");
    candidatePreview = {
      before: experiment.candidate.before,
      after: experiment.candidate.after,
      assertionLine: experiment.candidate.assertionLine,
      originalSha256: sha256Hex(testBytes),
      editedSha256: sha256Hex(Buffer.from(testCandidateText, "utf8")),
    };
  }

  return {
    repo,
    entries,
    playwrightVersion,
    lockfileDigest,
    configFile,
    mutationOriginalText,
    mutationEditedText,
    testOriginalText,
    testCandidateText,
    preview: {
      mutation: {
        file: experiment.mutation.file,
        before: experiment.mutation.before,
        after: experiment.mutation.after,
        originalSha256: sha256Hex(mutationBytes),
        editedSha256: sha256Hex(Buffer.from(mutationEditedText, "utf8")),
      },
      candidate: candidatePreview,
    },
  };
}
