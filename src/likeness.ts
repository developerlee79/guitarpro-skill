import { groupBy } from './group-by.js';
import { readGrid } from './grid.js';
import { type Bars, type Hit, hits } from './measure.js';
import type { Staff } from './score.js';

const FOLLOWS_GRID = 0.6;
export const RETURNS = 0.5;
const HITS_TO_TRANSPOSE = 4;
const WHOLE_TICKS = 3840;

interface PlayedNote {
  readonly tick: number;
  readonly pitch: number | undefined;
}

type Line = readonly PlayedNote[];

export interface RiffBar {
  readonly bar: number;
  readonly length: number;
  readonly rhythm: ReadonlySet<number>;
  readonly strokes: ReadonlySet<number>;
  readonly played: Line;
  readonly lowest: Line;
  readonly highest: Line;
}

export interface Likeness {
  readonly rhythm: number;
  readonly notes: number;
}

export function riffBars(staff: Staff, bars: Bars): RiffBar[] {
  return [...groupBy(hits(staff, bars), ({ bar }) => bar)].map(([bar, struck]) => ({
    bar,
    length: staff.track.score.masterBars[bar - 1]!.calculateDuration(),
    rhythm: new Set(struck.map(({ tick }) => tick)),
    strokes: new Set(struck.flatMap(strokesOf)),
    played: struck.flatMap((hit) => pitchesIn(hit).map((pitch) => ({ tick: hit.tick, pitch }))),
    lowest: struck.map((hit) => ({ tick: hit.tick, pitch: pitchesIn(hit)[0] })),
    highest: struck.map((hit) => ({ tick: hit.tick, pitch: pitchesIn(hit).at(-1) })),
  }));
}

function pitchesIn({ notes }: Hit): (number | undefined)[] {
  const pitches = notes.filter((note) => !note.isDead).map((note) => note.realValue);
  return pitches.length > 0 ? pitches.toSorted((a, b) => a - b) : [undefined];
}

function strokesOf({ tick, notes }: Hit): number[] {
  const { beat } = notes[0]!;
  const speed = beat.tremoloSpeed;
  const stroke = speed === null ? beat.displayDuration : WHOLE_TICKS / speed;
  return Array.from({ length: Math.max(1, Math.round(beat.displayDuration / stroke)) }, (_, i) => tick + i * stroke);
}

export function notesOf(line: Line, shift = 0): ReadonlySet<string> {
  return new Set(line.map(({ tick, pitch }) => `${tick}:${pitch === undefined ? 'x' : pitch + shift}`));
}

function pitchesOf(lines: readonly Line[]): number[] {
  return [...new Set(lines.flat().flatMap(({ pitch }) => (pitch === undefined ? [] : [pitch])))];
}

export function overlap<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): number {
  const shared = [...a].filter((item) => b.has(item)).length;
  return shared / (a.size + b.size - shared);
}

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function closest<T>(bars: readonly ReadonlySet<T>[], others: readonly ReadonlySet<T>[]): number {
  return average(bars.map((bar) => Math.max(...others.map((other) => overlap(bar, other)))));
}

function likenessOf<T>(a: readonly ReadonlySet<T>[], b: readonly ReadonlySet<T>[]): number {
  return average([closest(a, b), closest(b, a)]);
}

function likenessInAnyKey(a: readonly Line[], b: readonly Line[]): number {
  const target = b.map((line) => notesOf(line));
  const shifts = new Set([0, ...pitchesOf(a).flatMap((from) => pitchesOf(b).map((to) => to - from))]);
  return Math.max(...[...shifts].map((shift) => likenessOf(a.map((line) => notesOf(line, shift)), target)));
}

export function compareRiffs(a: Staff, aBars: Bars, b: Staff, bBars: Bars): Likeness | undefined {
  const first = riffBars(a, aBars);
  const second = riffBars(b, bBars);
  if (first.length === 0 || second.length === 0) return undefined;
  const lineLikeness = (line: 'lowest' | 'highest') =>
    likenessInAnyKey(first.map((bar) => bar[line]), second.map((bar) => bar[line]));
  return {
    rhythm: likenessOf(first.map((bar) => bar.rhythm), second.map((bar) => bar.rhythm)),
    notes: Math.min(lineLikeness('lowest'), lineLikeness('highest')),
  };
}

export interface OnGrid {
  readonly following: number;
  readonly compared: number;
}

export function countOnGrid(staff: Staff, bars: Bars, gridAt: (bar: number) => string): OnGrid {
  const compared = riffBars(staff, bars).flatMap((bar) => {
    const patterns = readGrid(gridAt(bar.bar)).filter(({ length }) => length === bar.length);
    return patterns.length > 0 ? [patterns.some(({ hits: ticks }) => follows(bar, new Set(ticks)))] : [];
  });
  return { following: compared.filter(Boolean).length, compared: compared.length };
}

function follows({ rhythm, strokes }: RiffBar, pattern: ReadonlySet<number>): boolean {
  return [rhythm, strokes].some((own) => overlap(own, pattern) >= FOLLOWS_GRID);
}

function likenessOfBars(a: RiffBar, b: RiffBar): number {
  return Math.min(a.rhythm.size, b.rhythm.size) >= HITS_TO_TRANSPOSE
    ? likenessInAnyKey([a.played], [b.played])
    : overlap(notesOf(a.played), notesOf(b.played));
}

export function describeShape(staff: Staff, bars: Bars): string | undefined {
  const played = riffBars(staff, bars);
  if (played.length < 3) return undefined;
  const sounds = played.map((bar) => notesOf(bar.played));
  const different = (bars: readonly ReadonlySet<unknown>[]) => new Set(bars.map((bar) => [...bar].toSorted().join(' '))).size;
  const notes = different(sounds);
  const returns = played.some((bar, i) => played.slice(i + 1).some((later) => likenessOfBars(bar, later) >= RETURNS));
  const verdict = notes === 1 ? ', one bar over and over' : returns ? '' : ', no bar ever returns, not even changed';
  return `${played.length} bars played, ${notes} of them different, ${different(played.map((bar) => bar.rhythm))} rhythms${verdict}`;
}
