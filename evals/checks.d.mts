export interface Expected {
  new_version?: boolean;
  bars?: readonly number[];
  tracks?: readonly number[];
}

export interface Outcome {
  exitCode: number | null;
  events: readonly { type?: string }[];
  originalUnchanged: boolean;
  versions: readonly string[];
  differences: readonly string[];
  mentionsProgram: boolean;
}

export const CHECK_KEYS: string[];
export function isSongFile(file: string): boolean;
export function eventsOf(output: string): { type?: string; subtype?: string }[];
export function barsOf(text: string): number[];
export function isWithin(line: string, expected: Expected): boolean;
export function judge(outcome: Outcome, expected: Expected, mode: string): Record<string, boolean>;
