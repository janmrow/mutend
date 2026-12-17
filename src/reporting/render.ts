import { sanitizeText } from "../text.js";
import type { ReportCell, ReportV1 } from "../protocol/types.js";

function cellLabel(cell: ReportCell): string {
  const left = cell.cell;
  const production = cell.production === "mutated" ? "Mutated code" : "Original code";
  const test = cell.testKind === "candidate" ? "Candidate test" : "Original test";
  let outcome = "NOT RUN";
  if (cell.outcome === "passed") outcome = "PASS";
  else if (cell.outcome === "failed_at_target") outcome = "FAIL at target";
  else if (cell.outcome === "inconclusive") outcome = `INCONCLUSIVE${cell.reasonCode ? ` (${cell.reasonCode})` : ""}`;
  return `${left}  ${production.padEnd(13)} / ${test.padEnd(14)} ${outcome}`;
}

function previewLines(text: string, prefix: string): string[] {
  return text
    .split("\n")
    .slice(0, 6)
    .map((line) => `    ${prefix} ${sanitizeText(line, 160)}`);
}

const OBSERVATION_LABELS: Record<string, string> = {
  detected_at_target: "Detected at target",
  no_detection_observed: "No detection observed",
  improvement_observed: "Improvement observed",
  no_improvement_observed: "No improvement observed",
  inconclusive: "Inconclusive",
};

/** Concise human-readable rendering. No ANSI, no stack traces for ordinary errors. */
export function renderText(report: ReportV1): string {
  const lines: string[] = [];
  const title = report.id ? `MutEnd — ${report.id}` : "MutEnd";
  lines.push(title);

  if (report.test) {
    lines.push("");
    lines.push(`Test     ${sanitizeText(report.test.title, 200)}`);
    lines.push(`Project  ${sanitizeText(report.test.project, 120)}`);
  }
  if (report.resolvedBase || report.base) {
    const shown = (report.resolvedBase ?? report.base ?? "").slice(0, 12);
    lines.push(`Base     ${shown}`);
  }

  if (report.command === "check") {
    if (report.preview) {
      lines.push("");
      lines.push(`Mutation (${report.preview.mutation.file}):`);
      lines.push(...previewLines(report.preview.mutation.before, "-"));
      lines.push(...previewLines(report.preview.mutation.after, "+"));
      if (report.preview.candidate) {
        lines.push(`Candidate (${report.test?.file ?? ""}):`);
        lines.push(...previewLines(report.preview.candidate.before, "-"));
        lines.push(...previewLines(report.preview.candidate.after, "+"));
      }
    }
    if (report.plannedSequence.length > 0) {
      lines.push("");
      lines.push("Planned sequence:");
      for (const step of report.plannedSequence) lines.push(`  ${sanitizeText(step, 160)}`);
    }
    if (report.maxTestExecutions !== null) {
      lines.push(`Maximum test executions: ${report.maxTestExecutions}`);
    }
  }

  if (report.cells.length > 0) {
    lines.push("");
    for (const cell of report.cells) {
      lines.push(cellLabel(cell));
      if (cell.outcome === "inconclusive" && cell.diagnostic) {
        lines.push(`    ${sanitizeText(cell.diagnostic, 300)}`);
      }
    }
  }

  if (report.observation) {
    lines.push("");
    lines.push(OBSERVATION_LABELS[report.observation] ?? report.observation);
  }

  const failing = report.cells.find((cell) => cell.outcome === "failed_at_target");
  if (failing && (failing.expected || failing.received)) {
    lines.push("");
    if (failing.expected) lines.push(`Expected  ${sanitizeText(failing.expected, 300)}`);
    if (failing.received) lines.push(`Received  ${sanitizeText(failing.received, 300)}`);
  }

  if (report.repeatability !== "not_checked") {
    lines.push("");
    lines.push(`Confirmation  ${report.repeatability === "reproduced" ? "Reproduced" : "Inconsistent"}`);
    if (report.repeatability === "inconsistent") {
      lines.push("The independent confirmation run disagreed with the first run; do not rely on either result yet.");
    }
  }

  if (report.message) {
    lines.push("");
    lines.push(sanitizeText(report.message, 600));
  }
  if (report.nextAction) {
    lines.push(`Next: ${sanitizeText(report.nextAction, 400)}`);
  }
  for (const warning of report.warnings) {
    lines.push(`Note: ${sanitizeText(warning, 400)}`);
  }

  if (report.status === "ok" && report.command === "run") {
    lines.push("");
    lines.push("Semantic review is still required: MutEnd observes behavior, it does not prove the mutation is a realistic defect or that a candidate should be adopted permanently.");
  }
  if (report.cleanup === "failed") {
    lines.push("Cleanup FAILED: temporary execution directories could not be fully removed. Check the messages above before trusting this result.");
  }
  return lines.join("\n") + "\n";
}
