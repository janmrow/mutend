import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { cleanWithMeta } from "../src/playwright/reporter.js";
import { normalizeForFingerprint } from "../src/text.js";

test("reporter digest normalization stays in sync with fingerprint normalization", () => {
  const samples = [
    'Error: expect(received).toBe(expected)\n\nExpected: "/checkout"\nReceived: "/cart"',
    "Error: expect(received).toBe(expected)\n\nExpected: \"x\".repeat\nReceived: \"/mutend-dashboard/orders/2\"",
    "at Object.<anonymous> (/tmp/mutend-aaaaaa/cell-B-1/e2e/slots.spec.ts:7:19)",
    "missing file /tmp/mutend-zzzzzz/cell-D-confirm-9/data.json\r\nnext line",
    "\u001B[31mError: boom\u001B[39m\nExpected: 1",
    "Error: bell\u0007ring\nExpected: \"a\u0001b\"",
  ];
  for (const sample of samples) {
    const expected = createHash("sha256").update(normalizeForFingerprint(sample)).digest("hex");
    assert.equal(cleanWithMeta(sample, 10).digest, expected, sample.slice(0, 40));
  }
});

test("cleanWithMeta bounds text and reports truncation", () => {
  const long = "a".repeat(50);
  const result = cleanWithMeta(long, 10);
  assert.equal(result.text.length, 10);
  assert.equal(result.truncated, true);
  assert.equal(cleanWithMeta("short", 10).truncated, false);
});
