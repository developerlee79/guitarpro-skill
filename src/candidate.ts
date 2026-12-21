import { listBars, partName, percent } from './analyze.js';
import { type Direction, rhythmOfDirection, settingAt, writeCode } from './directions.js';
import { EditError } from './errors.js';
import { groupBy } from './group-by.js';
import type { Passage } from './intent.js';
import { compareRiffs, describeShape, shareOnGrid } from './likeness.js';
import { measurePart } from './measure.js';
import type { BarEdit } from './replace-bars.js';
import { type Score, type Staff, findStaff } from './score.js';

const SKETCH_BARS = 4;
const ENOUGH_ON_GRID = 0.5;
const TOO_SIMILAR = 0.5;

export interface OtherVersion {
  readonly path: string;
  readonly score: Score;
}

function riffs({ changed }: Passage) {
  return changed.filter(({ staff, bars }) => !staff.isPercussion && bars.length > 0);
}

export function assertSketch(edits: readonly BarEdit[], direction: string | undefined): void {
  const bars = edits.flatMap((edit) => edit.bars.map((_, i) => edit.from + i));
  if (direction === undefined || new Set(bars).size > SKETCH_BARS) {
    throw new EditError(
      'invalid-target',
      `A sketch to choose from needs a direction and covers at most ${SKETCH_BARS} bars. Write the whole part after the user has chosen.`,
    );
  }
}

export function checkDirection(passage: Passage, direction: Direction, track: number, staffNumber?: number): string {
  const staff = findStaff(passage.after, track, staffNumber);
  const part = riffs(passage).find((riff) => riff.staff === staff);
  if (!part) {
    throw new EditError('invalid-target', `The direction is for track ${track}, but the edit changes no guitar or bass notes there.`);
  }
  if (measurePart(staff, part.bars).hits === 0) {
    throw new EditError('invalid-target', `The direction is for track ${track}, but the new bars there are silent.`);
  }
  const gridAt = (bar: number) => rhythmOfDirection(direction, settingAt(passage.after, bar));
  const grids = [...groupBy(part.bars, gridAt)];
  const rhythm = grids.map(([grid, bars]) => (grids.length > 1 ? `${grid} in bars ${listBars(bars)}` : grid)).join('; ');
  const share = shareOnGrid(staff, part.bars, gridAt);
  if (share === undefined) return `${writeCode(direction)}: the rhythm has other bar lengths than the song, so it was not compared`;
  const text = `${writeCode(direction)}: ${percent(share)} of the bars of ${partName(staff)} follow the rhythm ${rhythm}`;
  if (share < ENOUGH_ON_GRID) {
    throw new EditError(
      'unmet-expectation',
      'Nothing was saved. The part does not have the rhythm of its direction. Write the rhythm first and put the notes on it, or leave the direction out if the user wants something else:',
      [text],
    );
  }
  return text;
}

function counterpartOf(staff: Staff, lastBar: number, path: string, score: Score): Staff {
  const other = score.tracks[staff.track.index]?.staves[staff.index];
  if (!other || other.bars.length < lastBar) {
    throw new EditError('invalid-target', `${path} has no bar ${lastBar} on ${partName(staff)}, so it cannot be compared.`);
  }
  return other;
}

export function checkDifference(passage: Passage, others: readonly OtherVersion[]): string[] {
  const results = others.flatMap(({ path, score }) => {
    const alike = riffs(passage).flatMap(({ staff, bars }) => {
      const likeness = compareRiffs(staff, bars, counterpartOf(staff, bars.at(-1)!, path, score), bars);
      return likeness ? [{ staff, ...likeness }] : [];
    });
    if (alike.length === 0) return [];
    const text = alike.map(
      ({ staff, rhythm, notes }) => `${partName(staff)}: ${percent(rhythm)} same rhythm, ${percent(notes)} same rhythm and notes`,
    );
    return [{ text: `${path}: ${text.join('; ')}`, isTooSimilar: alike.every(({ notes }) => notes >= TOO_SIMILAR) }];
  });
  const tooSimilar = results.filter((result) => result.isTooSimilar).map((result) => result.text);
  if (tooSimilar.length > 0) {
    throw new EditError(
      'too-similar',
      'Nothing was saved. This is nearly the same part as another version, even if the key differs. Change where the hits fall and how the line moves, not only the last chord:',
      tooSimilar,
    );
  }
  return results.map((result) => result.text);
}

export function describeShapes(passage: Passage): string[] {
  return riffs(passage).flatMap(({ staff, bars }) => {
    const shape = describeShape(staff, bars);
    return shape ? [`${partName(staff)}: ${shape}`] : [];
  });
}
