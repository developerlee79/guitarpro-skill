import { EditError } from './errors.js';
import { atDoubleSpeed, atHalfSpeed, readGrid } from './grid.js';
import { tempoOf } from './measure.js';
import type { Score } from './score.js';
import type { Style } from './style-sheet.js';

const PARTS = ['forms', 'rhythms', 'pitches', 'textures', 'drums', 'turns'] as const;
type Part = (typeof PARTS)[number];
type Choice = Readonly<Record<Part, number>>;

export interface Direction {
  readonly style: Style;
  readonly choice: Choice;
}

export interface Setting {
  readonly tempo: number;
  readonly barLength: number;
}

export type Random = () => number;

export function settingAt(score: Score, bar: number): Setting {
  return { tempo: Math.round(tempoOf(score, bar)), barLength: score.masterBars[bar - 1]!.calculateDuration(false) };
}

function shuffle<T>(items: readonly T[], random: Random): T[] {
  return items
    .map((item) => ({ item, order: random() }))
    .toSorted((a, b) => a.order - b.order)
    .map(({ item }) => item);
}

function preferred<T>(items: readonly T[], isPreferred: (item: T) => boolean): T[] {
  return [...items.filter(isPreferred), ...items.filter((item) => !isPreferred(item))];
}

const NEARLY = 1.1;

type Feel = 'as written' | 'half speed' | 'double speed' | 'untypical';

export function feelOf({ tempo: [slowest, fastest] }: Style, tempo: number): Feel {
  const feels = [
    ['as written', tempo],
    ['half speed', tempo / 2],
    ['double speed', tempo * 2],
  ] as const;
  const within = (margin: number) => feels.find(([, felt]) => felt * margin >= slowest && felt <= fastest * margin)?.[0];
  return within(1) ?? within(NEARLY) ?? 'untypical';
}

function convert(grid: string, feel: Feel): string {
  if (feel === 'half speed') return atHalfSpeed(grid);
  return feel === 'double speed' ? atDoubleSpeed(grid) : grid;
}

function fitsMeter(grid: string, barLength: number): boolean {
  return readGrid(grid).every((bar) => bar.length === barLength);
}

function orderOf(style: Style, part: Part, { tempo, barLength }: Setting, random: Random): number[] {
  const fits = (grid: string) => fitsMeter(convert(grid, feelOf(style, tempo)), barLength);
  const order = shuffle([...style[part].keys()], random);
  if (part === 'rhythms') return preferred(order, (i) => fits(style.rhythms[i]!.grid));
  if (part === 'drums') return preferred(order, (i) => fits(style.drums[i]!.kick));
  return order;
}

function isInTriplets(grid: string): boolean {
  return grid.trim().split(/\s+/)[0]!.length % 3 === 0;
}

function suitingDrums(style: Style, rhythm: number, order: readonly number[], used: readonly number[]): number {
  const hasTriplets = isInTriplets(style.rhythms[rhythm]!.grid);
  const suiting = order.filter((i) => isInTriplets(style.drums[i]!.kick) === hasTriplets);
  const usable = suiting.length > 0 ? suiting : order;
  return usable.find((i) => !used.includes(i)) ?? usable[0]!;
}

function dealFrom(style: Style, rounds: number, setting: Setting, random: Random): Direction[] {
  const orders = PARTS.map((part) => orderOf(style, part, setting, random));
  return Array.from({ length: rounds }).reduce<Direction[]>((dealt, _, round) => {
    const choice = Object.fromEntries(PARTS.map((part, p) => [part, orders[p]![round % orders[p]!.length]!])) as Choice;
    const used = dealt.map((direction) => direction.choice.drums);
    const drums = suitingDrums(style, choice.rhythms, orders[PARTS.indexOf('drums')]!, used);
    return [...dealt, { style, choice: { ...choice, drums } }];
  }, []);
}

export function dealDirections(
  styles: readonly Style[],
  count: number,
  setting: Setting,
  random: Random = Math.random,
): Direction[] {
  const dealt = preferred(shuffle(styles, random), (style) => feelOf(style, setting.tempo) !== 'untypical').slice(0, count);
  const hands = dealt.map((style) => dealFrom(style, Math.ceil(count / dealt.length), setting, random));
  return Array.from({ length: count }, (_, i) => hands[i % dealt.length]![Math.floor(i / dealt.length)]!);
}

export function writeCode({ style, choice }: Direction): string {
  return `${style.id.normalize('NFC')}:${PARTS.map((part) => choice[part] + 1).join('.')}`;
}

export function readCode(styles: readonly Style[], text: string): Direction {
  const code = text.normalize('NFC');
  const [id, numbers = ''] = code.split(':');
  const style = styles.find((candidate) => candidate.id.normalize('NFC') === id);
  const picked = numbers.split('.').map((number) => Number(number) - 1);
  if (!style || picked.length !== PARTS.length || PARTS.some((part, p) => style[part][picked[p]!] === undefined)) {
    throw notADirection(code);
  }
  const direction = { style, choice: Object.fromEntries(PARTS.map((part, p) => [part, picked[p]!])) as Choice };
  if (writeCode(direction) !== code) throw notADirection(code);
  return direction;
}

function notADirection(code: string): EditError {
  return new EditError('invalid-target', `"${code}" is not a direction from suggest_directions.`);
}

export function describeDirection(direction: Direction, { tempo, barLength }: Setting): string {
  const { style, choice } = direction;
  const rhythm = style.rhythms[choice.rhythms]!;
  const drums = style.drums[choice.drums]!;
  const grid = rhythmOfDirection(direction, { tempo, barLength });
  const feel = feelOf(style, tempo);
  return [
    `${writeCode(direction)} | ${style.name}`,
    `  Sound: ${style.sound}`,
    `  Tempo: usually ${style.tempo.join('-')} BPM${adviceFor(direction, tempo)}`,
    `  Form: ${style.forms[choice.forms]}`,
    `  Rhythm: ${grid} (${rhythm.note})${fitsMeter(grid, barLength) ? '' : '. Its bars are not as long as the bars of the song: adapt it'}`,
    `  Notes: ${style.pitches[choice.pitches]}`,
    `  Playing: ${style.textures[choice.textures]}`,
    `  Drums: kick ${convert(drums.kick, feel)} / snare ${convert(drums.snare, feel)} (${drums.note})`,
    `  Turn: ${style.turns[choice.turns]}`,
    `  Reflex to avoid: ${style.reflex}`,
    `  Compare: ${style.listen.join('; ')}`,
    `  Sheet: ${style.path}`,
    `  Based on: ${describeSources(style)}`,
  ].join('\n');
}

function describeSources({ sources }: Style): string {
  const isGeneral = (source: string) => /general knowledge/i.test(source);
  const named = sources.filter((source) => !isGeneral(source)).length;
  return [`${named} ${named === 1 ? 'source' : 'sources'} named in the sheet`, ...sources.filter(isGeneral)].join('; ');
}

function adviceFor({ style }: Direction, tempo: number): string {
  const song = `. The song is ${tempo > style.tempo[1] ? 'faster' : 'slower'}`;
  const converted = 'The grids below are already converted. Beats and bars named in the text are those of the style';
  switch (feelOf(style, tempo)) {
    case 'as written':
      return '';
    case 'half speed':
      return `${song}, so feel the beat at half speed: one bar of the style fills two bars of the song. ${converted}`;
    case 'double speed':
      return `${song}, so feel the beat at double speed: two bars of the style fill one bar of the song. ${converted}`;
    case 'untypical':
      return `${song}, so it will not sound typical`;
  }
}

export function rhythmOfDirection({ style, choice }: Direction, { tempo }: Setting): string {
  return convert(style.rhythms[choice.rhythms]!.grid, feelOf(style, tempo));
}
