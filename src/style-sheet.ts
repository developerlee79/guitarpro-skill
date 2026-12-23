import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { EditError } from './errors.js';
import { resolvePath } from './files.js';
import { type GridBar, readGrid } from './grid.js';
import { normalizeOrder } from './forms.js';
import { overlap } from './likeness.js';

const ENDING = '.style.json';
const BEAT = /^[Xx.]{1,8}$/;
const BEAT_STEPS = [2, 3, 4, 6, 8];
const SAME_RHYTHM = 0.8;
const LONG_GAP = 960;
const MAX_EVEN_SHARE = 1 / 3;

const text = z.string().min(15).max(300);
const grid = z.string().describe(
  'One character per step, a space between quarter notes, " | " between bars. X is an accented or ringing hit, x a lighter or muted one, a dot a step without a new hit. 4 steps per beat are sixteenths, 2 eighths, 3 triplets. 7/8 is "Xx xx Xx x".',
);

export const SHEET_FIELDS = {
  name: z.string().min(2).describe('Name of the style. Split an umbrella term into its sub-styles, one sheet each.'),
  sound: text.describe('What the listener hears and what the job of the guitar is, in one or two sentences'),
  tempo: z.tuple([z.number().positive(), z.number().positive()]).describe('Usual lowest and highest quarter-note BPM of the style itself, whatever the tempo of the song. Grids are converted when they are dealt.'),
  forms: z.array(text).min(4).describe('How 2, 4 or 8 bars are built: what returns, what changes, where'),
  rhythms: z.array(z.strictObject({ grid, note: text })).min(6).describe('Rhythms of the part'),
  pitches: z.array(text).min(4).describe("Movement as intervals above the riff's root, never fixed keys or frets"),
  textures: z.array(text).min(4).describe('What the hands do: strings, single notes or chords, muting, ringing, techniques'),
  drums: z
    .array(z.strictObject({ kick: grid, snare: grid, note: text }))
    .min(3)
    .describe('Beats the part is written against, also if the song has no drums'),
  turns: z.array(text).min(4).describe('Set-ups, surprises and ways in and out'),
  reflex: text.describe('The cliche of this style and what to write in its place'),
  songs: z
    .array(
      z.strictObject({
        order: z
          .string()
          .regex(/^[A-Z]( [A-Z])+$/)
          .describe('One capital letter per section of the whole song, intro and ending included, in order. The same letter is the same material, for example "A B A B C B"'),
        note: text,
        feel: z
          .string()
          .regex(/^(same|half|double)( (same|half|double))*$/)
          .optional()
          .describe('Optional, one word per section: same, half or double, for how fast the beat feels against the tempo of the song, for example "same same half same"'),
      }),
    )
    .min(3)
    .optional()
    .describe('Whole songs of the style: which material comes when, and what the sections do. From real songs where possible'),
  listen: z.array(z.string().min(3)).min(2).describe('"Band, Song", real ones only'),
  sources: z
    .array(z.string().min(10))
    .min(1)
    .describe('Where the entries come from: page, file and bars, or "general knowledge", each with the entries it supports'),
  exceptions: z
    .array(text)
    .min(1)
    .optional()
    .describe('Only if a check on variety contradicts the style: what is always so in it, and how you know, for example from measured songs'),
};

const SHEET = z.strictObject(SHEET_FIELDS);

export type Sheet = z.infer<typeof SHEET>;

export interface Style extends Sheet {
  readonly id: string;
  readonly path: string;
}

function checkGrid(where: string, source: string): string[] {
  return source.split('|').flatMap((bar) => {
    const beats = bar.trim().split(/\s+/);
    const size = beats[0]!.length;
    const isWellFormed =
      beats.every((beat) => BEAT.test(beat)) &&
      BEAT_STEPS.includes(size) &&
      beats.slice(0, -1).every((beat) => beat.length === size) &&
      beats.at(-1)!.length <= size;
    return isWellFormed
      ? []
      : [`${where}: "${bar.trim()}" is not a grid. Use X, x and dots, ${BEAT_STEPS.join(', ')} steps per beat, the same number in every beat of a bar, only the last beat may be shorter`];
  });
}

function checkGrids({ rhythms, drums }: Sheet): string[] {
  return [
    ...rhythms.flatMap((rhythm, i) => checkGrid(`Rhythm ${i + 1}`, rhythm.grid)),
    ...drums.flatMap((beat, i) => [...checkGrid(`Drums ${i + 1}, kick`, beat.kick), ...checkGrid(`Drums ${i + 1}, snare`, beat.snare)]),
  ];
}

interface Timed {
  readonly length: number;
  readonly hits: ReadonlySet<number>;
}

function inOneLine(bars: readonly GridBar[]): Timed {
  const starts = bars.map((_, i) => bars.slice(0, i).reduce((sum, bar) => sum + bar.length, 0));
  return {
    length: bars.reduce((sum, bar) => sum + bar.length, 0),
    hits: new Set(bars.flatMap((bar, i) => bar.hits.map((tick) => starts[i]! + tick))),
  };
}

function repeated({ length, hits }: Timed, total: number): ReadonlySet<number> {
  return new Set(Array.from({ length: Math.ceil(total / length) }, (_, i) => [...hits].map((tick) => tick + i * length)).flat());
}

function sameness(a: Timed, b: Timed): number {
  const total = Math.max(a.length, b.length);
  const [first, second] = [repeated(a, total), repeated(b, total)];
  return first.size + second.size === 0 ? 1 : overlap(first, second);
}

function isEven({ length, hits }: Timed): boolean {
  const ticks = [...hits].toSorted((a, b) => a - b);
  return ticks[0] === 0 && new Set(ticks.map((tick, i) => (ticks[i + 1] ?? length) - tick)).size === 1;
}

function hasGap({ length, hits }: Timed): boolean {
  const ticks = [...hits].toSorted((a, b) => a - b);
  return ticks.some((tick, i) => (ticks[i + 1] ?? length + ticks[0]!) - tick > LONG_GAP);
}

function isInTriplets(source: string): boolean {
  return source.trim().split(/\s+/)[0]!.length % 3 === 0;
}

function isSameRhythm(a: string, b: string): boolean {
  const lines = (source: string) => [source, source.replaceAll('x', '.')].map((marks) => inOneLine(readGrid(marks))) as [Timed, Timed];
  const [first, firstAccents] = lines(a);
  const [second, secondAccents] = lines(b);
  return sameness(first, second) >= SAME_RHYTHM && sameness(firstAccents, secondAccents) >= SAME_RHYTHM;
}

function isSameBeat(a: Sheet['drums'][number], b: Sheet['drums'][number]): boolean {
  return isInTriplets(a.kick) === isInTriplets(b.kick) && isSameRhythm(a.kick, b.kick) && isSameRhythm(a.snare, b.snare);
}

function checkHabits({ rhythms }: Sheet): string[] {
  const lines = rhythms.map(({ grid: source }) => inOneLine(readGrid(source)));
  return [
    ...(lines.filter(isEven).length > lines.length * MAX_EVEN_SHARE ? ['More than a third of the rhythms are even rows of hits'] : []),
    ...(lines.every(({ hits }) => hits.has(0)) ? ['Every rhythm starts on beat 1. Let at least one leave it empty'] : []),
    ...(lines.some(hasGap) ? [] : ['No rhythm holds or rests for more than a beat. Let at least one do so']),
    ...(rhythms.every(({ grid: source }) => new Set(source.split('|').map((bar) => bar.trim())).size === 1) ? ['Every rhythm is one bar long. Let at least one take two or more'] : []),
  ].map((problem) => `${problem}. If the style is really like that, explain it in exceptions`);
}

function checkVariety({ rhythms, drums, ...lists }: Sheet): string[] {
  const alike = rhythms.flatMap((a, i) =>
    rhythms
      .slice(i + 1)
      .flatMap((b, j) => (isSameRhythm(a.grid, b.grid) ? [`Rhythms ${i + 1} and ${i + j + 2} have nearly the same hits and accents`] : [])),
  );
  const sameDrums = drums.flatMap((a, i) =>
    drums
      .slice(i + 1)
      .flatMap((b, j) => (isSameBeat(a, b) ? [`Drums ${i + 1} and ${i + j + 2} are nearly the same beat`] : [])),
  );
  const plain = (entry: string) => entry.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const doubles = (['forms', 'pitches', 'textures', 'turns'] as const).filter(
    (part) => new Set(lists[part].map(plain)).size < lists[part].length,
  );
  const orders = (lists.songs ?? []).map(({ order }) => normalizeOrder(order.split(' ')));
  const feelCounts = (lists.songs ?? []).flatMap(({ order, feel }, i) =>
    feel && feel.split(' ').length !== order.split(' ').length
      ? [`Song ${i + 1}: feel names ${feel.split(' ').length} sections, the order ${order.split(' ').length}`]
      : [],
  );
  const sameSongs = orders.flatMap((a, i) =>
    orders.slice(i + 1).flatMap((b, j) => (a === b ? [`Songs ${i + 1} and ${i + j + 2} have the same order of materials`] : [])),
  );
  const unequal = drums.flatMap(({ kick, snare }, i) =>
    inOneLine(readGrid(kick)).length === inOneLine(readGrid(snare)).length ? [] : [`Drums ${i + 1}: kick and snare differ in length`],
  );
  const feels = [true, false].flatMap((triplets) =>
    rhythms.some((rhythm) => isInTriplets(rhythm.grid) === triplets) && !drums.some((beat) => isInTriplets(beat.kick) === triplets)
      ? [`There are ${triplets ? 'triplet' : 'straight'} rhythms, but no ${triplets ? 'triplet' : 'straight'} drums for them`]
      : [],
  );
  return [
    ...rhythms.flatMap((rhythm, i) => (/x/i.test(rhythm.grid) ? [] : [`Rhythm ${i + 1} has no hit`])),
    ...alike,
    ...sameDrums,
    ...doubles.map((part) => `The same entry twice in ${part}`),
    ...sameSongs,
    ...feelCounts,
    ...unequal,
    ...feels,
  ];
}

export function checkSheet(sheet: Sheet): string[] {
  const malformed = checkGrids(sheet);
  const tempo = sheet.tempo[0] < sheet.tempo[1] ? [] : ['Tempo: the first number is the lower one'];
  if (malformed.length > 0) return [...tempo, ...malformed];
  return [...tempo, ...checkVariety(sheet), ...(sheet.exceptions ? [] : checkHabits(sheet))];
}

function idOf(name: string): string {
  return name.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export async function saveSheet(folder: string, sheet: Sheet, replacesExisting: boolean): Promise<string> {
  const id = idOf(sheet.name);
  const problems = [...(id === '' ? ['The name needs letters or digits'] : []), ...checkSheet(sheet)];
  if (problems.length > 0) {
    throw new EditError('invalid-sheet', 'The style sheet was not saved. One entry of every list is drawn at random, so the lists need correct and really different entries:', problems);
  }
  const path = join(resolvePath(folder), `${id}${ENDING}`);
  try {
    await writeFile(path, `${JSON.stringify(sheet, null, 2)}\n`, { flag: replacesExisting ? 'w' : 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new EditError(
      'existing-sheet',
      `${path} exists already, and the user may have corrected it. Use it, or keep what is still true and save again with replacesExisting set to true.\n\n${await readFile(path, 'utf8')}`,
    );
  }
  return path;
}

export async function loadNeighbours(sheetPath: string): Promise<Style[]> {
  const files = (await sheetFiles(dirname(sheetPath))).filter((file) => file !== sheetPath);
  const loaded = await Promise.allSettled(files.map(loadSheet));
  return loaded.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
}

export function compareWithNeighbours(sheet: Sheet, neighbours: readonly Style[]): string[] {
  const orderOf = ({ order }: { readonly order: string }) => normalizeOrder(order.split(' '));
  return neighbours.flatMap(({ name, rhythms, songs = [] }) => {
    const shared = sheet.rhythms.flatMap((own, i) => (rhythms.some((other) => isSameRhythm(own.grid, other.grid)) ? [i + 1] : []));
    const sameForms = (sheet.songs ?? []).flatMap((own, i) => (songs.some((other) => orderOf(other) === orderOf(own)) ? [i + 1] : []));
    return [
      ...(shared.length > 0 ? [`Rhythm ${shared.join(', ')} is also in "${name}"`] : []),
      ...(sameForms.length > 0 ? [`Song ${sameForms.join(', ')} has the same order of materials as a song in "${name}"`] : []),
    ];
  });
}

async function loadSheet(path: string): Promise<Style> {
  const sheet = SHEET.safeParse(parseJson(path, await readFile(path, 'utf8')));
  const problems = sheet.success ? checkSheet(sheet.data) : z.prettifyError(sheet.error).split('\n');
  if (!sheet.success || problems.length > 0) throw new EditError('invalid-sheet', `${path} is not a usable style sheet:`, problems);
  return { ...sheet.data, path, id: idIn(path) };
}

function idIn(path: string): string {
  return basename(path, ENDING).normalize('NFC');
}

function parseJson(path: string, source: string): unknown {
  try {
    return JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch (cause) {
    throw new EditError('invalid-sheet', `${path} is not valid JSON: ${(cause as Error).message}`);
  }
}

async function sheetsIn(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((file) => file.endsWith(ENDING)).toSorted().map((file) => join(folder, file));
}

async function sheetFiles(source: string): Promise<string[]> {
  const path = resolvePath(source);
  const found = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (found) return found.isDirectory() ? sheetsIn(path) : [path];
  const others = await sheetsIn(dirname(path));
  throw new EditError(
    'missing-sheet',
    `There is no sheet or folder at ${path}.${others.length > 0 ? ' The sheets in that folder are:' : ''}`,
    others.map((file) => basename(file)),
  );
}

export async function loadSheets(sources: readonly string[]): Promise<Style[]> {
  const files = [...new Set((await Promise.all(sources.map(sheetFiles))).flat())];
  if (files.length === 0) {
    throw new EditError(
      'missing-sheet',
      `There is no style sheet in ${sources.join(', ')}. Find out what the style consists of, write it down with save_style_sheet, then ask again.`,
    );
  }
  return Promise.all(files.map(loadSheet));
}

export async function loadSheetOf(code: string, source: string, field = 'intent.direction.sheet'): Promise<Style> {
  const id = code.split(':')[0]!;
  const file = (await sheetFiles(source)).find((path) => idIn(path) === id.normalize('NFC'));
  if (!file) {
    throw new EditError('missing-sheet', `There is no sheet "${id}" in ${source}. If the code was dealt from another place, name its sheet in ${field}.`);
  }
  return loadSheet(file);
}
