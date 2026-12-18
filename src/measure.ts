import * as alphaTab from '@coderline/alphatab';
import { groupBy } from './group-by.js';
import type { Bar, Beat, Note, Score, Staff } from './score.js';

const QUARTER_TICKS = 960;
const KICK = [35, 36];
const SNARE = [38, 40];
const SIDE_STICK = [37];
const NOT_A_DRUM = /^(sticks|metronome)/i;
const RHYTHM_STEPS = [960, 480, 320, 240, 160, 120];

export type Bars = readonly number[];

export function barRange(from: number, to: number): Bars {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

export function staves(score: Score): Staff[] {
  return score.tracks.flatMap((track) => track.staves);
}

export function soundingBar(bar: Bar): Bar {
  const { None, Simple } = alphaTab.model.SimileMark;
  if (bar.simileMark === None) return bar;
  const source = bar.staff.bars[bar.index - (bar.simileMark === Simple ? 1 : 2)];
  return source ? soundingBar(source) : bar;
}

interface Sound {
  readonly bar: number;
  readonly start: number;
  readonly end: number;
  readonly beat: Beat;
}

export function soundsIn(staff: Staff, bars: Bars): Sound[] {
  return bars.flatMap((bar) => {
    const length = staff.track.score.masterBars[bar - 1]!.calculateDuration();
    return soundingBar(staff.bars[bar - 1]!)
      .voices.flatMap((voice) => voice.beats)
      .filter((beat) => beat.notes.length > 0 && beat.graceType === alphaTab.model.GraceType.None)
      .map((beat) => ({
        bar,
        start: beat.displayStart,
        end: Math.min(length, beat.displayStart + beat.displayDuration),
        beat,
      }))
      .filter((sound) => sound.end > sound.start)
      .toSorted((a, b) => a.start - b.start);
  });
}

interface Hit {
  readonly bar: number;
  readonly tick: number;
  readonly notes: readonly Note[];
}

function hits(staff: Staff, bars: Bars): Hit[] {
  const groups = groupBy(soundsIn(staff, bars), ({ bar, start }) => `${bar}:${start}`);
  return [...groups.values()].flatMap((sounds) => {
    const notes = sounds.flatMap((sound) => sound.beat.notes.filter((note) => !note.isTieDestination));
    return notes.length > 0 ? [{ bar: sounds[0]!.bar, tick: sounds[0]!.start, notes }] : [];
  });
}

interface TempoPoint {
  readonly tick: number;
  readonly seconds: number;
  readonly secondsPerTick: number;
}

interface BarTiming {
  readonly start: number;
  readonly length: number;
  readonly points: readonly TempoPoint[];
}

const timelines = new WeakMap<Score, readonly BarTiming[]>();

function timeline(score: Score): readonly BarTiming[] {
  const known = timelines.get(score);
  if (known) return known;
  let secondsPerTick = 60 / score.tempo / QUARTER_TICKS;
  let start = 0;
  const timings = score.masterBars.map((masterBar) => {
    const duration = masterBar.calculateDuration();
    const points: TempoPoint[] = [{ tick: 0, seconds: 0, secondsPerTick }];
    for (const { ratioPosition, value } of masterBar.tempoAutomations.toSorted((a, b) => a.ratioPosition - b.ratioPosition)) {
      const tick = ratioPosition * duration;
      const last = points.at(-1)!;
      secondsPerTick = 60 / value / QUARTER_TICKS;
      points.push({ tick, seconds: last.seconds + (tick - last.tick) * last.secondsPerTick, secondsPerTick });
    }
    const last = points.at(-1)!;
    const timing = { start, points, length: last.seconds + (duration - last.tick) * last.secondsPerTick };
    start += timing.length;
    return timing;
  });
  timelines.set(score, timings);
  return timings;
}

export function secondsOf(score: Score, bars: Bars): number {
  return bars.reduce((sum, bar) => sum + timeline(score)[bar - 1]!.length, 0);
}

function timeAt(score: Score, { bar, tick }: Pick<Hit, 'bar' | 'tick'>): number {
  const { start, points } = timeline(score)[bar - 1]!;
  const point = points.findLast((p) => p.tick <= tick)!;
  return start + point.seconds + (tick - point.tick) * point.secondsPerTick;
}

function isDrum(note: Note, sounds: readonly number[]): boolean {
  const sound = note.beat.voice.bar.staff.track.percussionArticulations[note.percussionArticulation];
  return (
    !(note.isGhost && sounds === SNARE) &&
    !NOT_A_DRUM.test(sound?.elementType ?? '') &&
    sounds.includes(sound?.outputMidiNumber ?? note.percussionArticulation)
  );
}

function drumHits(score: Score, bars: Bars, sounds: readonly number[]): Hit[] {
  const found = staves(score)
    .filter((staff) => staff.isPercussion)
    .flatMap((staff) => hits(staff, bars).filter((hit) => hit.notes.some((note) => isDrum(note, sounds))));
  return [...new Map(found.map((hit) => [`${hit.bar}:${hit.tick}`, hit])).values()].toSorted(
    (a, b) => a.bar - b.bar || a.tick - b.tick,
  );
}

export function runsOf(bars: Bars): Bars[] {
  return bars
    .toSorted((a, b) => a - b)
    .reduce<number[][]>((runs, bar) => {
      const last = runs.at(-1);
      return last && last.at(-1) === bar - 1 ? [...runs.slice(0, -1), [...last, bar]] : [...runs, [bar]];
    }, []);
}

function usualSpacing(score: Score, bars: Bars, sounds: readonly number[]): number | undefined {
  const gaps = runsOf(bars).flatMap((run) => {
    const times = drumHits(score, run, sounds).map((hit) => timeAt(score, hit));
    if (times.length === 0) return [];
    const nextRound = times[0]! + secondsOf(score, run);
    return [...times.slice(1), nextRound].map((time, i) => time - times[i]!);
  });
  const half = gaps.reduce((sum, gap) => sum + gap, 0) / 2;
  let covered = 0;
  return gaps
    .toSorted((a, b) => a - b)
    .find((gap) => {
      covered += gap;
      return covered >= half;
    });
}

export interface DrumMeasures {
  readonly snareSpacing: number | undefined;
  readonly barsWithSnare: number;
  readonly sideStickSpacing: number | undefined;
  readonly kicksPerSecond: number;
}

export function measureDrums(score: Score, bars: Bars): DrumMeasures {
  return {
    snareSpacing: usualSpacing(score, bars, SNARE),
    barsWithSnare: new Set(drumHits(score, bars, SNARE).map((hit) => hit.bar)).size,
    sideStickSpacing: usualSpacing(score, bars, SIDE_STICK),
    kicksPerSecond: drumHits(score, bars, KICK).length / secondsOf(score, bars),
  };
}

function soundingTicks(sounds: readonly Sound[]): number {
  let total = 0;
  let bar = 0;
  let reached = 0;
  for (const sound of sounds) {
    if (sound.bar !== bar) reached = 0;
    bar = sound.bar;
    total += Math.max(0, sound.end - Math.max(sound.start, reached));
    reached = Math.max(reached, sound.end);
  }
  return total;
}

export interface PartMeasures {
  readonly hits: number;
  readonly hitsPerSecond: number;
  readonly silence: number;
  readonly palmMute: number;
  readonly chords: number;
  readonly lowestString: number;
  readonly withKick: number | undefined;
  readonly averagePitch: number | undefined;
  readonly pitchRange: readonly [number, number] | undefined;
}

export function measurePart(staff: Staff, bars: Bars): PartMeasures {
  const { score } = staff.track;
  const struck = hits(staff, bars);
  const share = (matches: (hit: Hit) => boolean) =>
    struck.length === 0 ? 0 : struck.filter(matches).length / struck.length;
  const kicks = new Set(drumHits(score, bars, KICK).map((hit) => `${hit.bar}:${hit.tick}`));
  const length = bars.reduce((sum, bar) => sum + score.masterBars[bar - 1]!.calculateDuration(), 0);
  const pitches = staff.isPercussion
    ? []
    : struck.flatMap((hit) => hit.notes.filter((note) => !note.isDead).map((note) => note.realValue));
  return {
    hits: struck.length,
    hitsPerSecond: struck.length / secondsOf(score, bars),
    silence: 1 - soundingTicks(soundsIn(staff, bars)) / length,
    palmMute: share((hit) => hit.notes.some((note) => note.isPalmMute)),
    chords: share((hit) => hit.notes.length > 1),
    lowestString: share((hit) => hit.notes.some((note) => note.string === 1)),
    withKick: kicks.size === 0 || struck.length === 0 ? undefined : share((hit) => kicks.has(`${hit.bar}:${hit.tick}`)),
    averagePitch: pitches.length === 0 ? undefined : pitches.reduce((sum, p) => sum + p, 0) / pitches.length,
    pitchRange:
      pitches.length === 0
        ? undefined
        : [pitches.reduce((a, b) => Math.min(a, b)), pitches.reduce((a, b) => Math.max(a, b))],
  };
}

export function rhythmOf(staff: Staff, bar: number, drum?: 'kick' | 'snare'): string | undefined {
  const sounds = drum === 'kick' ? KICK : SNARE;
  const positions = new Set(
    hits(staff, [bar])
      .filter((hit) => drum === undefined || hit.notes.some((note) => isDrum(note, sounds)))
      .map((hit) => hit.tick),
  );
  if (positions.size === 0) return undefined;
  const length = staff.track.score.masterBars[bar - 1]!.calculateDuration();
  const step = RHYTHM_STEPS.find((size) => [length, ...positions].every((tick) => tick % size === 0));
  if (step === undefined) return 'irregular';
  const perBeat = QUARTER_TICKS / step;
  return Array.from(
    { length: length / step },
    (_, i) => `${i > 0 && i % perBeat === 0 ? ' ' : ''}${positions.has(i * step) ? 'x' : '.'}`,
  ).join('');
}
