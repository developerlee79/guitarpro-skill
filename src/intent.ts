import { describePart, describePulse, listBars, partName, percent } from './analyze.js';
import { EditError } from './errors.js';
import { groupBy } from './group-by.js';
import { pitchClassName, pitchClassWeights, pitchName } from './harmony.js';
import { type Bars, type PartMeasures, barRange, measureDrums, measurePart, runsOf, soundingBar, staves } from './measure.js';
import { writeVoice } from './notation.js';
import type { BarEdit } from './replace-bars.js';
import { type Bar, type Score, type Staff, findStaff } from './score.js';

const SAME_SHARE = 0.05;
const SAME_RATIO = 0.1;
const SMALL_GAP = 2;

type Format = (value: number) => string;
const rate: Format = (value) => `${value.toFixed(1)} per second`;

interface Measure {
  readonly read: (score: Score, bars: Bars, staff: Staff | undefined) => number | undefined;
  readonly format: Format;
  readonly tolerance: (before: number) => number;
  readonly needsTrack: boolean;
}

const relative = (before: number) => Math.abs(before) * SAME_RATIO;
const ofPart = (
  key: keyof Pick<PartMeasures, 'silence' | 'palmMute' | 'chords' | 'lowestString' | 'withKick'>,
): Measure => ({
  read: (_, bars, staff) => measurePart(staff!, bars)[key],
  format: percent,
  tolerance: () => SAME_SHARE,
  needsTrack: true,
});

export const MEASURE_NAMES = [
  'snare_spacing',
  'kick_rate',
  'hit_rate',
  'silence',
  'pitch',
  'lowest_string',
  'palm_mute',
  'chords',
  'hits_with_kick',
] as const;

export type MeasureName = (typeof MEASURE_NAMES)[number];

const MEASURES: Readonly<Record<MeasureName, Measure>> = {
  snare_spacing: {
    read: (score, bars) => measureDrums(score, bars).snareSpacing,
    format: (value) => `snare usually every ${value.toFixed(2)} s`,
    tolerance: relative,
    needsTrack: false,
  },
  kick_rate: {
    read: (score, bars) => measureDrums(score, bars).kicksPerSecond,
    format: rate,
    tolerance: relative,
    needsTrack: false,
  },
  hit_rate: {
    read: (_, bars, staff) => measurePart(staff!, bars).hitsPerSecond,
    format: rate,
    tolerance: relative,
    needsTrack: true,
  },
  pitch: {
    read: (_, bars, staff) => measurePart(staff!, bars).averagePitch,
    format: (value) => `around ${pitchName(Math.round(value))}`,
    tolerance: () => 1,
    needsTrack: true,
  },
  silence: ofPart('silence'),
  palm_mute: ofPart('palmMute'),
  chords: ofPart('chords'),
  lowest_string: ofPart('lowestString'),
  hits_with_kick: ofPart('withKick'),
};

export interface Expectation {
  readonly measure: MeasureName;
  readonly track?: number;
  readonly staff?: number;
  readonly change: 'up' | 'down' | 'same';
}

interface ChangedStaff {
  readonly staff: Staff;
  readonly bars: Bars;
}

export interface Passage {
  readonly before: Score;
  readonly after: Score;
  readonly bars: Bars;
  readonly changed: readonly ChangedStaff[];
}

function withoutSmallGaps(bars: Bars): Bars {
  const runs = runsOf(bars);
  return runs.flatMap((run, i) => {
    const next = runs[i + 1]?.[0];
    const last = run.at(-1)!;
    return next !== undefined && next - last - 1 <= SMALL_GAP ? [...run, ...barRange(last + 1, next - 1)] : run;
  });
}

export function findPassage(before: Score, after: Score, edits: readonly BarEdit[]): Passage {
  const write = (bar: Bar) => bar.voices.map((voice) => writeVoice(bar, voice)).join('|');
  const edited = edits.map((edit) => {
    const old = findStaff(before, edit.track, edit.staff);
    const staff = findStaff(after, edit.track, edit.staff);
    const sent = edit.bars.map((_, i) => edit.from + i);
    const isChanged = (bar: number) =>
      old.bars[bar - 1]!.simileMark !== staff.bars[bar - 1]!.simileMark ||
      write(old.bars[bar - 1]!) !== write(staff.bars[bar - 1]!);
    return { staff, bars: sent.filter(isChanged) };
  });
  if (edited.every(({ bars }) => bars.length === 0)) {
    throw new EditError('invalid-target', 'The new bars are the same as the old ones, so there is nothing to save.');
  }
  const changed = [...groupBy(edited, ({ staff }) => staff)].map(([staff, parts]) => ({
    staff,
    bars: [...new Set(parts.flatMap((part) => part.bars))].toSorted((a, b) => a - b),
  }));
  const all = [...new Set(changed.flatMap(({ bars }) => bars))];
  return { before, after, changed, bars: withoutSmallGaps(all) };
}

export function checkExpectations(passage: Passage, expectations: readonly Expectation[]): string[] {
  if (!expectations.some((expectation) => changedParts(passage, expectation).length > 0)) {
    throw new EditError('invalid-target', 'At least one expectation must be about a track whose notes change.');
  }
  const results = expectations.map((expectation) => check(passage, expectation));
  const unmet = results.filter((result) => !result.isMet).map((result) => result.text);
  if (unmet.length > 0) {
    throw new EditError(
      'unmet-expectation',
      'Nothing was saved. The notes do not do what you described. Change the notes, or correct the description if the notes are right:',
      unmet,
    );
  }
  return results.map((result) => result.text);
}

function changedParts({ after, changed }: Passage, expectation: Expectation): readonly ChangedStaff[] {
  const { needsTrack } = MEASURES[expectation.measure];
  const staff = needsTrack ? staffOf(after, expectation) : undefined;
  const usesDrums = !needsTrack || expectation.measure === 'hits_with_kick';
  return changed.filter(
    (part) => part.bars.length > 0 && (part.staff === staff || (usesDrums && part.staff.isPercussion)),
  );
}

function staffOf(score: Score, { measure, track, staff }: Expectation): Staff {
  if (track === undefined) {
    throw new EditError('invalid-target', `The expectation "${measure}" needs a track number.`);
  }
  return findStaff(score, track, staff);
}

function barsFor(passage: Passage, expectation: Expectation): Bars {
  const own = new Set(changedParts(passage, expectation).flatMap((part) => part.bars));
  if (own.size === 0) return passage.bars;
  const bars = [...own].toSorted((a, b) => a - b);
  return expectation.measure === 'snare_spacing' ? withoutSmallGaps(bars) : bars;
}

function check(passage: Passage, expectation: Expectation): { isMet: boolean; text: string } {
  const { measure, change } = expectation;
  const { read, format, tolerance, needsTrack } = MEASURES[measure];
  const staff = needsTrack ? staffOf(passage.after, expectation) : undefined;
  const bars = barsFor(passage, expectation);
  const old = read(passage.before, bars, needsTrack ? staffOf(passage.before, expectation) : undefined);
  const now = read(passage.after, bars, staff);
  const show = (value: number | undefined) => (value === undefined ? 'nothing to measure' : format(value));
  const part = staff ? ` of track ${expectation.track}${expectation.staff ? `, staff ${expectation.staff}` : ''}` : '';
  const name = `${measure}${part} in bars ${listBars(bars)}`;
  const text = `${name}: expected ${change}, ${show(old)} before, ${show(now)} after`;
  if (old === undefined || now === undefined) {
    const advice =
      old === now
        ? 'Leave this expectation out or use another measure'
        : 'Use hit_rate, silence or kick_rate when something starts or stops';
    return { isMet: false, text: `${text}. ${advice}` };
  }
  const difference = now - old;
  const actual = Math.abs(difference) <= tolerance(old) ? 'same' : difference > 0 ? 'up' : 'down';
  return { isMet: actual === change, text };
}

export function describeEffect({ before, after, bars, changed }: Passage): string {
  const first = bars[0]!;
  const lead = runsOf(bars).length === 1 ? barRange(Math.max(1, first - bars.length), first - 1) : [];
  const old = staves(before);
  const parts = staves(after).flatMap((staff, i) => {
    const own = changed.find((part) => part.staff === staff)?.bars ?? [];
    if (own.length === 0) {
      const part = measurePart(staff, bars);
      return part.hits > 0 ? [`${partName(staff)} keeps playing unchanged, ${part.hitsPerSecond.toFixed(1)} hits/s`] : [];
    }
    const describe = (version: Staff) => {
      const part = measurePart(version, own);
      return part.hits > 0 ? describePart(version, own, part) : 'silent';
    };
    const where = listBars(own) === listBars(bars) ? '' : ` in bars ${listBars(own)}`;
    return [`${partName(staff)}${where} before: ${describe(old[i]!)}`, `${partName(staff)}${where} after: ${describe(staff)}`];
  });
  const repeats = changed.flatMap(({ staff, bars: own }) => {
    const sources = new Set(own);
    const affected = staff.bars.filter((bar) => soundingBar(bar) !== bar && sources.has(soundingBar(bar).index + 1));
    return affected.length > 0
      ? [`${partName(staff)}: bars ${listBars(affected.map((bar) => bar.index + 1))} repeat the changed bars and change with them`]
      : [];
  });
  const leadIn = lead.length > 0 ? `, in bars ${listBars(lead)} just before: ${describePulse(after, lead)}` : '';
  return [
    `Measured in bars ${listBars(bars)}:`,
    `Pulse before: ${describePulse(before, bars)}, after: ${describePulse(after, bars)}${leadIn}`,
    ...parts,
    ...repeats,
    ...findForeignNotes(before, after, bars),
  ].join('\n');
}

function findForeignNotes(before: Score, after: Score, bars: Bars): string[] {
  const whole = barRange(1, before.masterBars.length);
  const known = pitchClassWeights(before, whole);
  const foreign = pitchClassWeights(after, bars).flatMap((weight, pitchClass) =>
    weight > 0 && known[pitchClass] === 0 ? [pitchClassName(pitchClass)] : [],
  );
  const beyond = staves(after).flatMap((staff, i) => {
    const old = measurePart(staves(before)[i]!, whole).pitchRange;
    const now = measurePart(staff, bars).pitchRange;
    if (!old || !now) return [];
    return [
      ...(now[0] < old[0] ? [`${partName(staff)} goes down to ${pitchName(now[0])}, lower than anywhere else in the song`] : []),
      ...(now[1] > old[1] ? [`${partName(staff)} goes up to ${pitchName(now[1])}, higher than anywhere else in the song`] : []),
    ];
  });
  return [
    ...(foreign.length > 0 ? [`Notes that appear nowhere else in the song: ${foreign.join(', ')}`] : []),
    ...beyond,
  ];
}
