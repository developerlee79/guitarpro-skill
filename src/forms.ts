import { feelOf } from './directions.js';
import { EditError } from './errors.js';
import type { Style } from './style-sheet.js';

export interface SongForm {
  readonly style: Style;
  readonly index: number;
}

type Random = () => number;

export function normalizeOrder(materials: readonly string[]): string {
  const names = new Map<string, string>();
  return materials
    .filter((material, i) => material !== materials[i - 1])
    .map((material) => {
      if (!names.has(material)) names.set(material, String.fromCharCode(65 + names.size));
      return names.get(material)!;
    })
    .join(' ');
}

function orderOf({ style, index }: SongForm): string {
  return normalizeOrder(style.songs![index]!.order.split(' '));
}

export function dealForms(styles: readonly Style[], count: number, tempo: number, random: Random = Math.random): SongForm[] {
  const fits = ({ style }: SongForm) => feelOf(style, tempo) !== 'untypical';
  const dealt = styles
    .flatMap((style) => (style.songs ?? []).map((_, index) => ({ form: { style, index }, order: random() })))
    .toSorted((a, b) => a.order - b.order)
    .map(({ form }) => form);
  const shuffled = [...dealt.filter(fits), ...dealt.filter((form) => !fits(form))];
  if (shuffled.length === 0) {
    throw new EditError(
      'missing-sheet',
      'None of these sheets lists whole songs. Find out how songs of the style are built, add them as "songs" to the sheet with save_style_sheet and replacesExisting, then ask again.',
    );
  }
  const distinct = shuffled.filter((form, i) => !shuffled.slice(0, i).some((other) => orderOf(other) === orderOf(form)));
  return [...distinct, ...shuffled.filter((form) => !distinct.includes(form))].slice(0, count);
}

export function writeFormCode({ style, index }: SongForm): string {
  return `${style.id.normalize('NFC')}:song${index + 1}`;
}

function notAForm(code: string): EditError {
  return new EditError('invalid-plan', `"${code}" is not a song form from suggest_forms. Give a code exactly as it was dealt, or call suggest_forms again.`);
}

function partsOf(text: string): { readonly code: string; readonly id: string; readonly index: number } {
  const code = text.normalize('NFC');
  const match = /^(.+):song(\d+)$/.exec(code);
  if (!match) throw notAForm(code);
  return { code, id: match[1]!, index: Number(match[2]) - 1 };
}

export function sheetIdOf(form: string): string | undefined {
  return /^(.+):song\d+$/.exec(form.normalize('NFC'))?.[1];
}

export function sheetIdOfForm(text: string): string {
  return partsOf(text).id;
}

export function readFormCode(styles: readonly Style[], text: string): SongForm {
  const { code, id, index } = partsOf(text);
  const style = styles.find((candidate) => candidate.id.normalize('NFC') === id);
  if (!style?.songs?.[index]) throw notAForm(code);
  return { style, index };
}

const TEMPO_ADVICE = {
  'as written': 'within that range',
  'half speed': 'faster than that, so the beat of the style feels at half speed',
  'double speed': 'slower than that, so the beat of the style feels at double speed',
  untypical: 'far from that. If this is a new song, or the user agrees, set a tempo in the range with set_tempo',
} as const;

export function describeForm(form: SongForm, barCount: number, tempo: number): string {
  const { order, note, feel } = form.style.songs![form.index]!;
  const letters = order.split(' ');
  return [
    `${writeFormCode(form)} (${form.style.name}): ${order}, ${letters.length} sections`,
    `  ${note}`,
    ...(feel ? [`  Feel by section: ${feel.split(' ').map((word, i) => `${letters[i]} ${word}`).join(', ')}`] : []),
    `  Tempo of the style: usually ${form.style.tempo.join('-')} BPM. The song is at ${tempo} BPM, ${TEMPO_ADVICE[feelOf(form.style, tempo)]}.`,
    `  Fit it to the ${barCount} bars of the song. A phrase may be stretched, cut short or led in by a pickup bar.`,
  ].join('\n');
}

function edgeLength(materials: readonly string[], index: number, step: number): number {
  let length = 0;
  while (materials[index + length * step] === materials[index]) length++;
  return materials.filter((material) => material === materials[index]).length === length ? length : 0;
}

function withoutEdges(materials: readonly string[]): string[][] {
  const start = edgeLength(materials, 0, 1);
  const end = edgeLength(materials, materials.length - 1, -1);
  return [
    [start, 0],
    [0, end],
    [start, end],
  ].flatMap(([head, tail]) => (head! + tail! < materials.length ? [materials.slice(head, materials.length - tail!)] : []));
}

export function checkForm(materials: readonly string[], form: SongForm, deviation: string | undefined): string[] {
  const dealt = orderOf(form);
  const follows = [materials, ...withoutEdges(materials)].some((order) => normalizeOrder(order) === dealt);
  return follows || deviation
    ? []
    : [
        `The sections do not follow ${writeFormCode(form)}: it has the materials in the order ${dealt}, the plan has ${normalizeOrder(materials)}. Material of its own at the very start or end, such as an intro, an ending or a pickup, is fine. Follow the form, deal another one, or say in formDeviation why this song departs from it`,
      ];
}
