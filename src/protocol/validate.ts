import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { fail } from "../errors.js";
import { MAX_EXPERIMENT_BYTES } from "../limits.js";
import type { ExperimentV1, ReportV1 } from "./types.js";

function findSchemaDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "schemas");
    if (existsSync(join(candidate, "experiment-v1.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return fail("validation", "schema_missing", "The bundled JSON Schemas could not be located next to the installed package.");
}

let cachedAjv: InstanceType<typeof Ajv2020> | null = null;
function ajv(): InstanceType<typeof Ajv2020> {
  if (cachedAjv === null) {
    cachedAjv = new Ajv2020({ strict: true, allErrors: false });
  }
  return cachedAjv;
}

const validatorCache = new Map<string, ReturnType<InstanceType<typeof Ajv2020>["compile"]>>();
function compiledValidator(name: string) {
  let validator = validatorCache.get(name);
  if (!validator) {
    validator = ajv().compile(loadSchema(name));
    validatorCache.set(name, validator);
  }
  return validator;
}

type AnySchema = Parameters<InstanceType<typeof Ajv2020>["compile"]>[0];

export function loadSchema(name: string): AnySchema {
  const path = join(findSchemaDir(), name);
  return JSON.parse(readFileSync(path, "utf8")) as AnySchema;
}

export interface ParsedExperiment {
  experiment: ExperimentV1;
  digest: string;
}

/** Parse and schema-validate experiment bytes. Reads no files; caller captures bytes once. */
export function parseExperiment(bytes: Buffer): ParsedExperiment {
  if (bytes.length === 0) {
    fail("validation", "invalid_experiment", "The experiment file is empty.", "Provide a MutEnd experiment JSON file (version 1).");
  }
  if (bytes.length > MAX_EXPERIMENT_BYTES) {
    fail("validation", "invalid_experiment", `The experiment file exceeds the ${MAX_EXPERIMENT_BYTES} byte limit.`, "Split or shrink the experiment description.");
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    return fail("validation", "invalid_experiment", "The experiment file is not valid JSON.", "Fix the JSON syntax and run `mutend check <experiment.json>` again.");
  }
  const validate = compiledValidator("experiment-v1.json");
  if (!validate(parsed)) {
    const first = validate.errors?.[0];
    const where = first ? `${first.instancePath || "/"} ${first.message ?? "is invalid"}` : "schema validation failed";
    return fail(
      "validation",
      "invalid_experiment",
      `Experiment does not match the v1 schema: ${where}.`,
      "Compare the file with schemas/experiment-v1.json shipped with MutEnd.",
    );
  }
  return { experiment: parsed as ExperimentV1, digest };
}

/** Validate a report object against the shipped report schema. Returns an error string or null. */
export function validateReport(report: ReportV1): string | null {
  const validate = compiledValidator("report-v1.json");
  if (validate(report)) return null;
  const first = validate.errors?.[0];
  return first ? `${first.instancePath || "/"} ${first.message ?? "is invalid"}` : "report schema validation failed";
}
