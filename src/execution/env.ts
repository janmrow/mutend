import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Minimal, explicit environment for every spawned child. Nothing is inherited implicitly. */
export function baseChildEnv(home: string, tmpDir: string): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    TMPDIR: tmpDir,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
    CI: "1",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    TERM: "dumb",
  };
  return env;
}

/**
 * Resolve an existing Playwright browser cache before a private HOME hides it.
 * Returns undefined when no usable cache is visible; the runner then fails
 * with browser evidence missing instead of downloading anything.
 */
export function resolveBrowsersPath(): string | undefined {
  const explicit = process.env["PLAYWRIGHT_BROWSERS_PATH"];
  if (explicit && explicit.length > 0) return explicit;
  const candidate = join(homedir(), ".cache", "ms-playwright");
  return existsSync(candidate) ? candidate : undefined;
}
