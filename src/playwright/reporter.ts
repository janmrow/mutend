/**
 * Standalone MutEnd Playwright reporter.
 *
 * Loaded by the consumer project's Playwright runner. Type-only imports are
 * erased; the compiled file is self-contained. Evidence is written once, to
 * the fresh private path given by MUTEND_RESULT_PATH, and embeds the
 * MUTEND_ATTEMPT_ID chosen by the engine for this exact execution.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, sep } from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestError,
  TestResult,
  TestStep,
} from "@playwright/test/reporter";
import type { EvidenceError, EvidenceStep, EvidenceTest, ReporterEvidence } from "./evidence.js";

// eslint-disable-next-line no-control-regex -- matching terminal control sequences is the point
const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

function clean(text: string, maxLength: number): string {
  return cleanWithMeta(text, maxLength).text;
}

interface CleanedText {
  text: string;
  truncated: boolean;
  /** SHA-256 of the complete cleaned text; lets confirmation distinguish messages that differ past the bound. */
  digest: string;
}

/** Exported for a drift-guard test against normalizeForFingerprint (src/text.ts). */
export function cleanWithMeta(text: string, maxLength: number): CleanedText {
  const cleaned = text
    .replace(ANSI_PATTERN, "")
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
  const truncated = cleaned.length > maxLength;
  // Digest the fingerprint-normalized complete message (same normalization
  // as normalizeForFingerprint in src/text.ts: line endings, source
  // locations, and MutEnd workspace cell paths), so equivalent failures in
  // different temporary cell directories digest identically while
  // meaningful differences past the bound still change the digest.
  const normalized = cleaned
    .replace(/\r\n?/g, "\n")
    .replace(/\S+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts):\d+:\d+/g, "<location>")
    .replace(/[^\s"'()<>]*\/mutend-[A-Za-z0-9]{6}\/cell-[^\s"'()<>]*/g, "<path>")
    .trim();
  return {
    text: truncated ? cleaned.slice(0, maxLength) : cleaned,
    truncated,
    digest: createHash("sha256").update(normalized).digest("hex"),
  };
}

function toPosixRelative(absolute: string | undefined): string | null {
  if (!absolute) return null;
  const rel = relative(process.cwd(), absolute);
  return rel.split(sep).join("/");
}

function errorToEvidence(error: TestError): EvidenceError {
  const message = cleanWithMeta(error.message ?? error.value ?? "", 1500);
  return {
    message: message.text,
    file: toPosixRelative(error.location?.file),
    line: error.location?.line ?? null,
    column: error.location?.column ?? null,
    truncated: message.truncated,
    messageDigest: message.truncated ? message.digest : null,
  };
}

function flattenSteps(steps: TestStep[], out: EvidenceStep[], state: { truncated: boolean }): void {
  for (const step of steps) {
    if (out.length >= 500) {
      state.truncated = true;
      return;
    }
    const error = step.error ? cleanWithMeta(step.error.message ?? "", 1500) : null;
    out.push({
      category: step.category,
      title: clean(step.title, 200),
      file: toPosixRelative(step.location?.file),
      line: step.location?.line ?? null,
      column: step.location?.column ?? null,
      errorMessage: error ? error.text : null,
      errorMessageTruncated: error?.truncated ?? false,
      errorMessageDigest: error?.truncated ? error.digest : null,
    });
    flattenSteps(step.steps, out, state);
  }
}

function resultToEvidence(result: TestResult) {
  const steps: EvidenceStep[] = [];
  const state = { truncated: false };
  flattenSteps(result.steps, steps, state);
  return {
    status: result.status,
    retry: result.retry,
    durationMs: Math.max(0, Math.round(result.duration)),
    errors: result.errors.slice(0, 20).map(errorToEvidence),
    steps,
    stepsTruncated: state.truncated,
    errorsTruncated: result.errors.length > 20,
  };
}

interface WebServerInfo {
  scope: string;
  url: string | null;
  port: number | null;
  reuseExistingServer: boolean | null;
}

function webServerRecord(raw: unknown, scope: string): WebServerInfo | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as { url?: unknown; port?: unknown; reuseExistingServer?: unknown };
  return {
    scope,
    url: typeof record.url === "string" ? clean(record.url, 300) : null,
    port: typeof record.port === "number" ? record.port : null,
    reuseExistingServer: typeof record.reuseExistingServer === "boolean" ? record.reuseExistingServer : null,
  };
}

function collectWebServers(config: FullConfig): WebServerInfo[] {
  const out: WebServerInfo[] = [];
  const rawConfig = config as unknown as { webServer?: unknown; projects?: Array<{ name?: unknown; webServer?: unknown }> };
  const top = webServerRecord(rawConfig.webServer, "top");
  if (top) out.push(top);
  for (const project of rawConfig.projects ?? []) {
    const scope = `project:${typeof project.name === "string" ? project.name : ""}`;
    const servers = Array.isArray(project.webServer) ? project.webServer : project.webServer ? [project.webServer] : [];
    for (const server of servers) {
      const record = webServerRecord(server, scope);
      if (record) out.push(record);
    }
  }
  return out;
}

function countWebServerOccurrences(config: FullConfig): number | null {
  const configFile = (config as unknown as { configFile?: unknown }).configFile;
  if (typeof configFile !== "string" || configFile.length === 0) return null;
  try {
    if (!existsSync(configFile)) return null;
    const text = readFileSync(configFile, "utf8");
    return (text.match(/["']?webServer["']?\s*:/g) ?? []).length;
  } catch {
    return null;
  }
}

class MutEndReporter implements Reporter {
  private config: FullConfig | null = null;
  private suite: Suite | null = null;
  private readonly globalErrors: EvidenceError[] = [];
  private globalErrorsTruncated = false;

  onBegin(config: FullConfig, suite: Suite): void {
    this.config = config;
    this.suite = suite;
  }

  onError(error: TestError): void {
    if (this.globalErrors.length < 20) this.globalErrors.push(errorToEvidence(error));
    else this.globalErrorsTruncated = true;
  }

  onEnd(result: FullResult): void {
    const resultPath = process.env["MUTEND_RESULT_PATH"];
    const attemptId = process.env["MUTEND_ATTEMPT_ID"];
    if (!resultPath || !attemptId || !this.suite || !this.config) return;

    const tests: EvidenceTest[] = [];
    const visit = (suite: Suite, project: string): void => {
      const currentProject = suite.type === "project" ? suite.title : project;
      for (const test of suite.tests) {
        const titlePath = test.titlePath();
        tests.push({
          project: currentProject,
          file: toPosixRelative(test.location.file),
          title: test.title,
          titlePath: titlePath.slice(2),
          locationLine: test.location.line,
          expectedStatus: test.expectedStatus,
          outcome: test.outcome(),
          retries: test.retries,
          results: test.results.map(resultToEvidence),
        });
      }
      for (const child of suite.suites) visit(child, currentProject);
    };
    visit(this.suite, "");

    const evidence: ReporterEvidence = {
      attemptId,
      runnerStatus: result.status,
      globalErrors: this.globalErrors,
      globalErrorsTruncated: this.globalErrorsTruncated,
      config: {
        playwrightVersion: this.config.version ?? null,
        workers: this.config.workers !== undefined ? String(this.config.workers) : null,
        forbidOnly: this.config.forbidOnly ?? null,
        updateSnapshots: this.config.updateSnapshots !== undefined ? String(this.config.updateSnapshots) : null,
        webServers: collectWebServers(this.config),
        webServerOccurrences: countWebServerOccurrences(this.config),
      },
      tests,
    };

    try {
      // "wx": never overwrite an existing (stale) result file.
      writeFileSync(resultPath, JSON.stringify(evidence), { encoding: "utf8", flag: "wx" });
    } catch {
      // The engine detects the missing evidence file and reports inconclusive.
    }
  }
}

export default MutEndReporter;
