/** Operational error with a stable machine-readable reason code. */
export class MutendError extends Error {
  readonly stage: string;
  readonly reasonCode: string;
  readonly nextAction: string | null;
  readonly exitCode: number;

  constructor(stage: string, reasonCode: string, message: string, nextAction: string | null = null, exitCode = 1) {
    super(message);
    this.name = "MutendError";
    this.stage = stage;
    this.reasonCode = reasonCode;
    this.nextAction = nextAction;
    this.exitCode = exitCode;
  }
}

export function fail(stage: string, reasonCode: string, message: string, nextAction: string | null = null): never {
  throw new MutendError(stage, reasonCode, message, nextAction);
}
