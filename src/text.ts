// eslint-disable-next-line no-control-regex -- matching terminal control sequences is the point
const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

/** Remove ANSI escape sequences. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** Strip ANSI and control characters (keeping tab/newline), then truncate. */
export function sanitizeText(text: string, maxLength: number): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = stripAnsi(text).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
  return cleaned.length > maxLength ? `${cleaned.slice(0, Math.max(0, maxLength - 1))}…` : cleaned;
}

/** Normalize an assertion message for cross-run comparison. */
export function normalizeForFingerprint(text: string): string {
  return sanitizeText(text, 4000)
    .replace(/\S+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts):\d+:\d+/g, "<location>")
    .replace(/\/[^\s"']+/g, "<path>")
    .replace(/\s+/g, " ")
    .trim();
}
