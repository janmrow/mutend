/** Structured evidence produced by the packaged Playwright reporter (v1). */

export interface EvidenceLocation {
  file: string | null;
  line: number | null;
}

export interface EvidenceError {
  message: string;
  file: string | null;
  line: number | null;
}

export interface EvidenceStep {
  category: string;
  title: string;
  file: string | null;
  line: number | null;
  errorMessage: string | null;
}

export interface EvidenceResult {
  status: string;
  retry: number;
  durationMs: number;
  errors: EvidenceError[];
  steps: EvidenceStep[];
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

export interface ReporterEvidence {
  attemptId: string;
  runnerStatus: string;
  globalErrors: EvidenceError[];
  config: {
    playwrightVersion: string | null;
    workers: string | null;
    forbidOnly: boolean | null;
    updateSnapshots: string | null;
    webServer: { url: string | null; reuseExistingServer: boolean | null } | null;
  };
  tests: EvidenceTest[];
}

export interface CellTarget {
  project: string;
  file: string;
  title: string;
  assertionLine: number;
}

export type ClassificationKind = "valid_pass" | "target_failure" | "inconclusive";

export interface Classification {
  kind: ClassificationKind;
  reasonCode: string | null;
  expected: string | null;
  received: string | null;
  fingerprint: string | null;
  diagnostic: string | null;
}
