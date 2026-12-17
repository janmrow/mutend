import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

export interface TempRepo {
  dir: string;
  sha: string;
  cleanup: () => void;
}

export interface TempRepoHooks {
  beforeCommit?: (dir: string) => void;
  afterCommit?: (dir: string) => void;
}

/** Create a temporary Git repository with the given files (path -> content) committed. */
export function makeTempRepo(files: Record<string, string>, hooks?: TempRepoHooks | ((dir: string) => void)): TempRepo {
  const dir = mkdtempSync(join(tmpdir(), "mutend-test-"));
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  const beforeCommit = typeof hooks === "function" ? hooks : hooks?.beforeCommit;
  const afterCommit = typeof hooks === "function" ? undefined : hooks?.afterCommit;
  beforeCommit?.(dir);
  git(dir, ["init", "-b", "main", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=MutEnd Test", "-c", "user.email=test@mutend.invalid", "commit", "-q", "-m", "chore: fixture"]);
  const sha = git(dir, ["rev-parse", "HEAD"]);
  afterCommit?.(dir);
  return { dir, sha, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function minimalConsumerFiles(): Record<string, string> {
  const lockfile = {
    name: "consumer",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: "consumer", devDependencies: { "@playwright/test": "1.66.0" } },
      "node_modules/@playwright/test": { version: "1.66.0", dev: true },
    },
  };
  return {
    "package.json": JSON.stringify({
      name: "consumer",
      private: true,
      type: "module",
      devDependencies: { "@playwright/test": "1.66.0" },
    }),
    "package-lock.json": JSON.stringify(lockfile),
    "playwright.config.ts": "export default {};\n",
    "src/slots.js": "const prices = [8, 3];\n",
    "e2e/slots.spec.ts": "import { test, expect } from \"@playwright/test\";\n\ntest(\"t\", async () => {\n  expect(1).toBe(1);\n});\n",
  };
}

export function minimalExperiment(base: string): Record<string, unknown> {
  return {
    version: 1,
    id: "test-experiment",
    base,
    intent: "intent",
    oracle: "oracle",
    expectedChange: "change",
    build: null,
    test: { project: "chromium", file: "e2e/slots.spec.ts", title: "t", assertionLine: 4 },
    mutation: { file: "src/slots.js", before: "const prices = [8, 3];", after: "const prices = [3, 8];" },
  };
}
