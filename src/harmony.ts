import { groupBy } from './group-by.js';
import { type Bars, soundsIn, staves } from './measure.js';
import type { Beat, Score, Staff } from './score.js';

const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const SCALES: Readonly<Record<string, readonly number[]>> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  'harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  'phrygian dominant': [0, 1, 4, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  locrian: [0, 1, 3, 5, 6, 8, 10],
};
const CLEAR_SCALE = 0.9;
const OPENING_WEIGHT = 1;
const AUDIBLE_SHARE = 0.01;
const EQUAL_FIT = 0.005;

export function pitchName(value: number): string {
  return `${NAMES[value % 12]}${Math.floor(value / 12) - 1}`;
}

export function pitchClassName(pitchClass: number): string {
  return NAMES[pitchClass]!;
}

interface PitchedNote {
  readonly staff: Staff;
  readonly beat: Beat;
  readonly pitch: number;
  readonly ticks: number;
}

function pitchedNotes(score: Score, bars: Bars): PitchedNote[] {
  return staves(score)
    .filter((staff) => !staff.isPercussion)
    .flatMap((staff) =>
      soundsIn(staff, bars).flatMap(({ beat, start, end }) =>
        beat.notes
          .filter((note) => !note.isDead)
          .map((note) => ({ staff, beat, pitch: note.realValue, ticks: end - start })),
      ),
    );
}

export function pitchClassWeights(score: Score, bars: Bars): number[] {
  const weights = Array<number>(12).fill(0);
  for (const { pitch, ticks } of pitchedNotes(score, bars)) weights[pitch % 12]! += ticks;
  return weights;
}

function heaviest(weights: readonly number[]): number {
  return weights.indexOf(Math.max(...weights));
}

function lowestPitch(notes: readonly PitchedNote[]): number {
  return notes.reduce((lowest, { pitch }) => Math.min(lowest, pitch), Infinity);
}

export function rootOf(score: Score, bar: number): number | undefined {
  const parts = [...groupBy(pitchedNotes(score, [bar]), (note) => note.staff).values()];
  const lowest = parts.toSorted((a, b) => lowestPitch(a) - lowestPitch(b))[0];
  if (!lowest) return undefined;
  const weights = Array<number>(12).fill(0);
  [...groupBy(lowest, (note) => note.beat).values()].forEach((notes, i) => {
    weights[lowestPitch(notes) % 12]! += notes[0]!.ticks + (i === 0 ? OPENING_WEIGHT : 0);
  });
  return heaviest(weights);
}

export function describeRoots(score: Score, bars: Bars): string {
  const runs: { root: number | undefined; from: number; to: number }[] = [];
  for (const bar of bars) {
    const root = rootOf(score, bar);
    const last = runs.at(-1);
    if (last && last.root === root && last.to === bar - 1) last.to = bar;
    else runs.push({ root, from: bar, to: bar });
  }
  return runs
    .map(({ root, from, to }) => `${root === undefined ? 'no pitch' : NAMES[root]} ${from === to ? from : `${from}-${to}`}`)
    .join(', ');
}

export function describeScale(score: Score, bars: Bars): string {
  const weights = pitchClassWeights(score, bars);
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total === 0) return 'no pitched notes';
  const roots = Array<number>(12).fill(0);
  bars.forEach((bar, i) => {
    const root = rootOf(score, bar);
    if (root !== undefined) roots[root]! += i === 0 ? 1.5 : 1;
  });
  const used = weights
    .map((weight, pitchClass) => ({ pitchClass, share: weight / total }))
    .filter(({ share }) => share >= AUDIBLE_SHARE)
    .toSorted((a, b) => b.share - a.share);
  const notes = used.map(({ pitchClass, share }) => `${NAMES[pitchClass]} ${Math.round(100 * share)}%`).join(', ');
  return `${nameScale(heaviest(roots), weights.map((weight) => weight / total))}. Notes by time: ${notes}`;
}

function nameScale(tonic: number, shares: readonly number[]): string {
  const centre = `centred on ${NAMES[tonic]}`;
  const isAudible = (interval: number) => shares[(tonic + interval) % 12]! >= AUDIBLE_SHARE;
  if (!isAudible(3) && !isAudible(4)) return `${centre}, no third is played, so major or minor is open`;
  const fits = Object.entries(SCALES).map(([name, steps]) => ({
    name,
    coverage: steps.reduce((sum, step) => sum + shares[(tonic + step) % 12]!, 0),
  }));
  const best = Math.max(...fits.map((fit) => fit.coverage));
  if (best < CLEAR_SCALE) return `${centre}, no common scale covers ${Math.round(CLEAR_SCALE * 100)}% of the notes`;
  const names = fits.filter((fit) => fit.coverage >= best - EQUAL_FIT).map((fit) => `${NAMES[tonic]} ${fit.name}`);
  const open = names.length > 1 ? '. The notes do not decide between them' : '';
  return `${centre}, ${Math.round(best * 100)}% fits ${names.join(' or ')}${open}`;
}
