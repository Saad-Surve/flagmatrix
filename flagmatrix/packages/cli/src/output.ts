let printed = false;
export function resultPrinted(): boolean {
  return printed;
}

/** Output channel: in --json mode stdout carries one JSON document and nothing else. */
export class Output {
  constructor(readonly json: boolean) {}
  /** Human text (stdout). Silent in --json mode. */
  log(text = ""): void {
    if (!this.json) console.log(text);
  }
  /** Diagnostics always go to stderr. */
  warn(text: string): void {
    console.error(text);
  }
  /** The machine-readable result (stdout). */
  result(value: unknown): void {
    if (this.json) {
      printed = true;
      console.log(JSON.stringify(value, null, 2));
    }
  }
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
