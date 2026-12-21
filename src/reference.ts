import { describePulse, listBars, partName, percent } from './analyze.js';
import { EditError } from './errors.js';
import { groupBy } from './group-by.js';
import { RETURNS, type RiffBar, notesOf, overlap, riffBars } from './likeness.js';
import { type Bars, type Hit, gridOf, hits, measurePart, staves, tempoOf } from './measure.js';
import type { Note, Score, Staff } from './score.js';

const MOST_SHOWN = 12;
const MOST_DRUMS = 4;
const MOVED = 0.9;
const AUDIBLE_SHARE = 0.01;
const INTERVALS = ['unison', 'flat 2', '2', 'flat 3', '3', '4', 'flat 5', '5', 'flat 6', '6', 'flat 7', '7'];
const TECHNIQUES: Readonly<Record<string, (note: Note) => boolean>> = {
  'palm muted': (note) => note.isPalmMute,
  'dead notes': (note) => note.isDead,
  ringing: (note) => note.isLetRing,
  'hammer-ons and pull-offs': (note) => note.isHammerPullOrigin,
  slides: (note) => note.slideOutType !== 0 || note.slideInType !== 0,
  bends: (note) => note.hasBend,
  vibrato: (note) => note.vibrato !== 0,
  harmonics: (note) => note.isHarmonic,
  staccato: (note) => note.isStaccato,
  'tremolo picking': (note) => note.beat.isTremolo,
};

interface Shape {
  readonly name: string;
  readonly first: RiffBar;
  readonly bars: readonly number[];
}

function nameOf(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : `P${index + 1}`;
}

function findShapes(played: readonly RiffBar[]): { readonly names: ReadonlyMap<number, string>; readonly shapes: readonly Shape[] } {
  return played.reduce<{ names: ReadonlyMap<number, string>; shapes: readonly Shape[] }>(
    ({ names, shapes }, bar) => {
      const likeness = shapes.map(({ first }) => overlap(notesOf(first.played), notesOf(bar.played)));
      const best = likeness.indexOf(Math.max(...likeness));
      const move = likeness[best]! >= RETURNS ? undefined : findMove(shapes, bar);
      if (move) return { names: new Map([...names, [bar.bar, move]]), shapes };
      if (best < 0 || likeness[best]! < RETURNS) {
        const name = nameOf(shapes.length);
        return { names: new Map([...names, [bar.bar, name]]), shapes: [...shapes, { name, first: bar, bars: [bar.bar] }] };
      }
      const label = `${shapes[best]!.name}${likeness[best] === 1 ? '' : "'"}`;
      const extended = shapes.map((shape, i) => (i === best ? { ...shape, bars: [...shape.bars, bar.bar] } : shape));
      return { names: new Map([...names, [bar.bar, label]]), shapes: extended };
    },
    { names: new Map(), shapes: [] },
  );
}

function findMove(shapes: readonly Shape[], bar: RiffBar): string | undefined {
  return shapes.flatMap(({ name, first }) => {
    const [from, to] = [first, bar].map(({ lowest }) => lowest.find(({ pitch }) => pitch !== undefined)?.pitch);
    if (from === undefined || to === undefined || from === to) return [];
    const isMoved = overlap(notesOf(first.played, to - from), notesOf(bar.played)) >= MOVED;
    return isMoved ? [`${name}(${to > from ? '+' : ''}${to - from})`] : [];
  })[0];
}

function mostCommon<T>(values: readonly T[]): T | undefined {
  return [...groupBy(values, (value) => value).values()].toSorted((a, b) => b.length - a.length)[0]?.[0];
}

function describeMovement({ lowest }: RiffBar, root: number): string {
  const steps = lowest.map(({ pitch }) => (pitch === undefined ? 'x' : `${pitch > root ? '+' : ''}${pitch - root}`));
  return steps.reduce<{ step: string; count: number }[]>((runs, step) => {
    const last = runs.at(-1);
    return last?.step === step ? [...runs.slice(0, -1), { step, count: last.count + 1 }] : [...runs, { step, count: 1 }];
  }, []).map(({ step, count }) => (count > 1 ? `${step} (${count} times)` : step)).join(', ');
}

function describePlaying(struck: readonly Hit[]): string[] {
  const sounding = struck.map(({ notes }) => notes.filter((note) => !note.isDead).map((note) => note.realValue).toSorted((a, b) => a - b));
  const share = (count: number) => percent(count / struck.length);
  const sizes = [
    ['single notes', sounding.filter((pitches) => pitches.length === 1).length],
    ['two notes', sounding.filter((pitches) => pitches.length === 2).length],
    ['three or more', sounding.filter((pitches) => pitches.length > 2).length],
  ] as const;
  const dyads = [...groupBy(sounding.filter((pitches) => pitches.length === 2), ([low, high]) => intervalName(high! - low!))]
    .toSorted((a, b) => b[1].length - a[1].length)
    .slice(0, 4)
    .map(([name, found]) => `${name} ${share(found.length)}`);
  const techniques = Object.entries(TECHNIQUES).flatMap(([name, isUsed]) => {
    const count = struck.filter(({ notes }) => notes.some(isUsed)).length;
    return count / struck.length >= AUDIBLE_SHARE ? [`${name} ${share(count)}`] : [];
  });
  const strings = [...groupBy(struck.flatMap(({ notes }) => notes), (note) => note.beat.voice.bar.staff.tuning.length - note.string + 1)]
    .toSorted((a, b) => a[0] - b[0])
    .map(([string, notes]) => `${string} (${notes.length})`);
  return [
    `Hits: ${sizes.flatMap(([name, count]) => (count > 0 ? [`${name} ${share(count)}`] : [])).join(', ')}`,
    ...(dyads.length > 0 ? [`Two-note shapes: ${dyads.join(', ')}`] : []),
    `Techniques: ${techniques.join(', ') || 'none marked'}`,
    `Notes per string: ${strings.join(', ')}`,
  ];
}

function intervalName(semitones: number): string {
  const name = INTERVALS[semitones % 12]!;
  return semitones >= 12 ? (semitones === 12 ? 'octave' : `octave and ${name}`) : name;
}

function describeBeats(score: Score, bars: Bars): string[] {
  const drums = staves(score).find((staff) => staff.isPercussion && hits(staff, bars).length > 0);
  if (!drums) return ['Drums: none in these bars'];
  const beats = groupBy(bars, (bar) => `kick ${gridOf(drums, bar, 'kick') ?? 'silent'} / snare ${gridOf(drums, bar, 'snare') ?? 'silent'}`);
  return [...beats]
    .toSorted((a, b) => b[1].length - a[1].length)
    .slice(0, MOST_DRUMS)
    .map(([beat, where]) => `Drums in bars ${listBars(where)}: ${beat}`);
}

export function studyReference(score: Score, staff: Staff, bars: Bars): string {
  const played = riffBars(staff, bars);
  if (staff.isPercussion || !staff.isStringed || played.length === 0) {
    throw new EditError('invalid-target', `${partName(staff)} has no guitar or bass notes in bars ${listBars(bars)}.`);
  }
  const { names, shapes } = findShapes(played);
  const root = mostCommon(played.flatMap(({ lowest }) => lowest.flatMap(({ pitch }) => (pitch === undefined ? [] : [pitch])))) ?? 0;
  const { withKick } = measurePart(staff, bars);
  const { timeSignatureNumerator, timeSignatureDenominator } = score.masterBars[bars[0]! - 1]!;
  return [
    `${score.title || 'Untitled'}, ${partName(staff)}, bars ${listBars(bars)}: ${Math.round(tempoOf(score, bars[0]!))} BPM, ${timeSignatureNumerator}/${timeSignatureDenominator}, ${describePulse(score, bars)}`,
    `Form, one letter per bar (' is a changed return, (+3) the same shape moved by semitones, - is silent): ${bars.map((bar) => names.get(bar) ?? '-').join(' ')}`,
    'Shapes with rhythm (X open or accented, x muted or light) and lowest line in semitones from the most common low note:',
    ...shapes
      .toSorted((a, b) => b.bars.length - a.bars.length)
      .slice(0, MOST_SHOWN)
      .map(({ name, first, bars: where }) => `  ${name}, bars ${listBars(where)}: ${gridOf(staff, first.bar)} | ${describeMovement(first, root)}`),
    ...(shapes.length > MOST_SHOWN ? [`  and ${shapes.length - MOST_SHOWN} more. Study fewer bars to see them`] : []),
    `Bars struck on beat 1: ${percent(played.filter(({ rhythm }) => rhythm.has(0)).length / played.length)}`,
    ...describePlaying(hits(staff, bars)),
    ...(withKick === undefined ? [] : [`Hits that fall on a kick: ${percent(withKick)}`]),
    ...describeBeats(score, bars),
    'Write the habits into the style sheet, not the riff itself.',
  ].join('\n');
}
