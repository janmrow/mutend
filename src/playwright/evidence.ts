/** Structured evidence produced by the packaged Playwright reporter (v1). */

export interface EvidenceLocation {
  file: string | null;
  line: number | null;
}

export interface EvidenceError {
  message: string;
  file: string | null;
  line: number | null;
  column: number | null;
  /** True when `message` was truncated to the reporter's bound. */
  truncated: boolean;
  /** SHA-256 of the complete cleaned message, present when truncated. */
  messageDigest: string | null;
}

export interface EvidenceStep {
  category: string;
  title: string;
  file: string | null;
  line: number | null;
  column: number | null;
  errorMessage: string | null;
  /** True when `errorMessage` was truncated to the reporter's bound. */
  errorMessageTruncated: boolean;
  /** SHA-256 of the complete cleaned error message, present when truncated. */
  errorMessageDigest: string | null;
}

export interface EvidenceResult {
  status: string;
  retry: number;
  durationMs: number;
  errors: EvidenceError[];
  steps: EvidenceStep[];
  /** True when recorded steps hit the reporter's bound and later steps were omitted. */
  stepsTruncated: boolean;
  /** True when recorded errors hit the reporter's bound and later errors were omitted. */
  errorsTruncated: boolean;
}

export interface EvidenceTest {
  project: string;
  file: string | null;
  title: string;
  titlePath: string[];
  locationLine: number | null;
  expectedStatus: string;
  outcome: string;
  retries: number;
  results: EvidenceResult[];
}

export interface EvidenceWebServer {
  /** "top" for the top-level single-object webServer, otherwise "project:<name>". */
  scope: string;
  url: string | null;
  port: number | null;
  reuseExistingServer: boolean | null;
}

export interface ReporterEvidence {
  attemptId: string;
  runnerStatus: string;
  globalErrors: EvidenceError[];
  /** True when global errors hit the reporter's bound and later ones were omitted. */
  globalErrorsTruncated: boolean;
  config: {
    playwrightVersion: string | null;
    workers: string | null;
    forbidOnly: boolean | null;
    updateSnapshots: string | null;
    /** Every webServer visible through the public reporter API. */
    webServers: EvidenceWebServer[];
    /**
     * Occurrences of `webServer:` in the consumer config file text, when the
     * reporter could read it. Playwright does not expose top-level webServer
     * arrays in FullConfig (config.webServer is null then), so a mismatch
     * between occurrences and visible servers means hidden servers whose
     * reuse/loopback settings cannot be verified.
     */
    webServerOccurrences: number | null;
  };
  tests: EvidenceTest[];
}

export interface CellTarget {
  project: string;
  file: string;
  title: string;
  assertionLine: number;
  /** Locked @playwright/test version the effective reporter must match, when known. */
  playwrightVersion?: string | null;
}

export type ClassificationKind = "valid_pass" | "target_failure" | "inconclusive";

export interface Classification {
  kind: ClassificationKind;
  reasonCode: string | null;
  expected: string | null;
  received: string | null;
  fingerprint: string | null;
  diagnostic: string | null;
  /**
   * Source column of the target expect that executed (the single distinct
   * column at the target line), when reporter evidence carries one. Lets
   * pair comparison require the same assertion identity across cells.
   */
  targetColumn: number | null;
}
