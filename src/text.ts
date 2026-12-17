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

/**
 * Normalize an assertion message for cross-run comparison.
 *
 * Preserves meaningful application values (routes, URLs, business data and
 * internal whitespace). Only identifiable execution-specific noise is
 * removed: ANSI/control characters, source locations (file:line:column),
 * and paths inside MutEnd's own temporary workspace. The workspace shape
 * is specific — a `mutend-XXXXXX` directory (Node `mkdtemp` suffix)
 * containing a `cell-*` directory — so application routes that merely
 * contain "/mutend-" are preserved. No length truncation here: callers
 * digest the complete normalized text, so differences past a
 * display-excerpt limit still change the fingerprint. Inputs are
 * reporter-bounded before they reach this function.
 */
export function normalizeForFingerprint(text: string): string {
  return sanitizeText(text, 10_000_000)
    .replace(/\r\n?/g, "\n")
    .replace(/\S+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts):\d+:\d+/g, "<location>")
    .replace(/[^\s"'()<>]*\/mutend-[A-Za-z0-9]{6}\/cell-[^\s"'()<>]*/g, "<path>")
    .trim();
}
