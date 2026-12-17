import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseExperiment, validateReport } from "../src/protocol/validate.js";
import { emptyReport } from "../src/reporting/report.js";
import { MutendError } from "../src/errors.js";
import { MUTEND_VERSION } from "../src/version.js";
import { minimalExperiment } from "./helpers.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function bytesOf(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

function expectInvalid(value: unknown, pattern?: RegExp): void {
  assert.throws(
    () => parseExperiment(bytesOf(value)),
    (error: unknown) => {
      assert.ok(error instanceof MutendError);
      assert.equal(error.reasonCode, "invalid_experiment");
      if (pattern) assert.match(error.message, pattern);
      return true;
    },
  );
}

test("valid minimal experiment parses and digest covers exact bytes", () => {
  const bytes = bytesOf(minimalExperiment(SHA));
  const { experiment, digest } = parseExperiment(bytes);
  assert.equal(experiment.id, "test-experiment");
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
});

test("unknown top-level and nested properties are rejected", () => {
  const value = minimalExperiment(SHA) as Record<string, unknown>;
  value["surprise"] = true;
  expectInvalid(value);
  const nested = minimalExperiment(SHA) as { test: Record<string, unknown> };
  nested.test["extra"] = 1;
  expectInvalid(nested);
});

test("short or uppercase SHA, bad version and bad ids are rejected", () => {
  expectInvalid({ ...minimalExperiment(SHA), base: "abc123" });
  expectInvalid({ ...minimalExperiment(SHA), base: SHA.toUpperCase() });
  expectInvalid({ ...minimalExperiment(SHA), version: 2 });
  expectInvalid({ ...minimalExperiment(SHA), id: "Bad Id!" });
});

test("missing required fields and wrong types are rejected", () => {
  const missing = minimalExperiment(SHA) as Record<string, unknown>;
  delete missing["mutation"];
  expectInvalid(missing);
  expectInvalid({ ...minimalExperiment(SHA), build: "rm -rf /" });
  expectInvalid({ ...minimalExperiment(SHA), build: "build; echo hacked" });
  const badLine = minimalExperiment(SHA) as { test: Record<string, unknown> };
  badLine.test["assertionLine"] = 0;
  expectInvalid(badLine);
});

test("empty before text and control characters are rejected; empty after (deletion) is allowed", () => {
  const emptyBefore = minimalExperiment(SHA) as { mutation: Record<string, unknown> };
  emptyBefore.mutation["before"] = "";
  expectInvalid(emptyBefore);
  const ok = minimalExperiment(SHA) as { mutation: Record<string, unknown> };
  ok.mutation["after"] = "";
  assert.doesNotThrow(() => parseExperiment(bytesOf(ok)));
  const control = minimalExperiment(SHA) as { intent: string };
  control.intent = "bad\u0001intent";
  expectInvalid(control);
});

test("non-JSON and oversized inputs are rejected as invalid_experiment", () => {
  assert.throws(() => parseExperiment(Buffer.from("not json", "utf8")), (error: unknown) => {
    assert.ok(error instanceof MutendError);
    assert.match(error.message, /not valid JSON/);
    return true;
  });
  assert.throws(() => parseExperiment(Buffer.alloc(300 * 1024, 0x61)), (error: unknown) => {
    assert.ok(error instanceof MutendError);
    assert.match(error.message, /byte limit/);
    return true;
  });
});

test("empty report skeleton validates against the shipped report schema", () => {
  assert.equal(validateReport(emptyReport("run")), null);
  assert.equal(validateReport(emptyReport("check")), null);
  assert.equal(validateReport(emptyReport(null)), null);
});

test("package version stays in sync with MUTEND_VERSION", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as { version: string };
  assert.equal(pkg.version, MUTEND_VERSION);
});
