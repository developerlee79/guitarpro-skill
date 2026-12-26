export type EditErrorCode =
  | 'unsupported-file'
  | 'invalid-target'
  | 'invalid-notation'
  | 'wrong-bar-length'
  | 'broken-links'
  | 'notes-past-bar-end'
  | 'missing-brief'
  | 'existing-brief'
  | 'unmet-expectation'
  | 'too-similar'
  | 'invalid-sheet'
  | 'missing-sheet'
  | 'existing-sheet'
  | 'invalid-plan'
  | 'existing-plan'
  | 'repeated-section'
  | 'verification-failed';

export class EditError extends Error {
  readonly code: EditErrorCode;
  readonly problems: readonly string[];

  constructor(code: EditErrorCode, message: string, problems: readonly string[] = []) {
    super(problems.length > 0 ? `${message}\n${problems.map((p) => `- ${p}`).join('\n')}` : message);
    this.name = 'EditError';
    this.code = code;
    this.problems = problems;
  }
}
