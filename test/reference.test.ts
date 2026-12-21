import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openArchive, saveArchive } from '../src/container.js';
import { readGrid } from '../src/grid.js';
import { OPERATIONS } from '../src/operations.js';
import { checkSheet } from '../src/style-sheet.js';
import { drums, exportNotation, sheet } from './fixture.js';

const A = ':8 0.6{pm} 0.6{pm} 3.6 0.6{pm} 5.6 r 3.6 1.6';
const OTHER_ENDING = ':8 0.6{pm} 0.6{pm} 3.6 0.6{pm} 5.6 r 8.6 7.6';
const B = ':4 (0.6 2.5) r 8.6 10.6';
const C = ':8{tu 3} r 5.5 7.5 5.5 7.5 5.5 r 5.5 7.5 7.5 5.5 5.5';
const BACKBEAT = ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"';
const HALF_TIME = ':8 "Kick (hit)" r r "Kick (hit)" "Snare (hit)" r r r';
const GRID = /[Xx.]{2,8}(?: [Xx.]{1,8})+(?: \| [Xx.]{2,8}(?: [Xx.]{1,8})+)*/g;

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-reference-'));
  path = join(folder, 'song.gp');
});

afterEach(() => rm(folder, { recursive: true }));

async function studyFile(song: Uint8Array, input: object = {}) {
  await writeFile(path, song);
  const operation = OPERATIONS.find(({ name }) => name === 'study_reference')!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse({ path, track: 1, ...input })));
}

async function study(bars: string[], kit: string[] = [], input: object = {}) {
  const drumTrack = kit.length === 0 ? '' : `\\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults ${kit.join(' | ')}`;
  return studyFile(exportNotation(`\\tempo 130 \\track "Guitar" \\staff {tabs} \\ts (4 4) ${bars.join(' | ')} ${drumTrack}`), input);
}

const line = (text: string, start: string) => text.split('\n').find((entry) => entry.trim().startsWith(start)) ?? '';

const form = (text: string) => line(text, 'Form').split(': ').at(-1);

function hits(grid: string) {
  const accents = readGrid(grid.replaceAll('x', '.'));
  return readGrid(grid).map((bar, i) => ({ ...bar, accents: accents[i]!.hits }));
}

const rhythmOf = (text: string, letter: string) => hits(line(text, `${letter},`).match(GRID)![0]);

const stepsOf = (text: string, letter: string) =>
  line(text, `${letter},`)
    .split(' | ')
    .at(-1)!
    .split(', ')
    .flatMap((step) => Array<number>(Number(/\((\d+) times\)/.exec(step)?.[1] ?? 1)).fill(Number.parseInt(step, 10)));

describe('the heading', () => {
  const seven = ':8 0.6 0.6 0.6 0.6 0.6 0.6 0.6';
  const kit = [BACKBEAT, BACKBEAT, ...Array(2).fill(':8 "Kick (hit)" r "Snare (hit)" r "Kick (hit)" r "Snare (hit)"')];
  const bars = [A, A, `\\tempo 200 \\ts (7 8) ${seven}`, seven];

  test.each([
    ['tempo and time signature of its first bar', {}, ['130 BPM', '4/4']],
    ['tempo and time signature after a change', { from: 3 }, ['200 BPM', '7/8']],
    ['the pulse of the passage only', { to: 2 }, ['0.92 s', '2 of 2 bars']],
    ['the pulse of the whole passage', {}, ['4 of 4 bars']],
  ])('gives %s', async (_, input, parts) => {
    const text = await study(bars, kit, input);
    for (const part of parts) expect(text).toContain(part);
  });
});

describe('the form', () => {
  const moved = (by: number) => `:8 ${[5, 5, 8, 5].map((fret) => `${fret + by}.6`).join(' ')} (${10 + by}.6 ${12 + by}.5) r ${8 + by}.6 ${6 + by}.6`;

  test.each([
    ['names new, returning, changed and silent bars', [A, B, OTHER_ENDING, 'r.1', A, C], {}, "A B A' - A C"],
    ['starts anew in a passage', [A, B, OTHER_ENDING, 'r.1', A, C], { from: 2, to: 5 }, "A B - B'"],
    ['gives few shared notes a new letter', [A, ':8 0.6 8.6 9.6 11.6 12.6 13.6 8.6 12.6'], {}, 'A B'],
    ['goes on to the end without a last bar', [A, B, A, B], { from: 3 }, 'A B'],
    ['names a moved bar after its shape', [moved(0), moved(3), moved(-2), C], {}, 'A A(+3) A(-2) B'],
    ['names a moved bar after its first dead notes', [':8 x.6 x.6 5.6 8.6 5.6 r 10.6 6.6', ':8 x.6 x.6 8.6 11.6 8.6 r 13.6 9.6'], {}, 'A A(+3)'],
    ['names a changed return before a move', [':4 5.6 5.6 8.6 8.6', ':4 7.6 7.6 10.6 12.6', ':4 7.6 7.6 10.6 10.6'], {}, "A B B'"],
    ['names returns before moves', [moved(0), moved(3), moved(3), moved(0)], {}, 'A A(+3) A(+3) A'],
  ])('%s', async (_, bars, input, expected) => {
    expect(form(await study(bars, [], input))).toBe(expected);
  });

  test('names the bars of each letter', async () => {
    const text = await study([A, B, OTHER_ENDING, 'r.1', A, C]);
    expect(line(text, 'A,')).toMatch(/bars? 1, 3, 5\b/);
    expect(line(text, 'B,')).toMatch(/bars? 2\b/);
    expect(line(text, 'C,')).toMatch(/bars? 6\b/);
  });
});

describe('the rhythm', () => {
  test.each([
    ['eighths with muted notes', A, 'xx Xx X. XX'],
    ['triplets', C, '.XX XXX .XX XXX'],
    ['sixteenths', ':16 0.6 r r 0.6{pm} r r 3.6 r 0.6 r r r r r r 0.6', 'X..x ..X. X... ...X'],
    ['held notes', '0.6.2{d} 3.6.4', 'X. .. .. X.'],
    ['a tie', ':2 0.6 0.6{t}', 'X. .. .. ..'],
    ['dead notes', ':4 x.6 0.6 x.6 0.6', 'x. X. x. X.'],
    ['ghost notes', ':4 0.6{g} 0.6 0.6{g} 0.6', 'x. X. x. X.'],
    ['accented muted notes', ':4 0.6{pm ac} 0.6{pm} 0.6{pm ac} 0.6{pm}', 'X. x. X. x.'],
    ['a 7/8 bar', '\\ts (7 8) :8 0.6 0.6{pm} 0.6 r 0.6 0.6{pm} 0.6', 'Xx X. Xx X'],
  ])('shows %s', async (_, bar, grid) => {
    expect(rhythmOf(await study([bar]), 'A')).toEqual(hits(grid));
  });

  test('is irregular in a bar shorter than a quarter note', async () => {
    expect(line(await study([A, '\\ts (1 8) 0.6.8']), 'B,')).toMatch(/irregular/i);
  });

  test('can be used in a sheet unless it is irregular', async () => {
    const mixed = ':16 0.6 0.6 0.6 0.6 :8{tu 3} 0.6 0.6 0.6 :2 0.6';
    const fives = ':16{tu 5} 0.6 0.6 0.6 0.6 0.6 :4 0.6 0.6 0.6';
    const fast = ':32 0.6 0.6 0.6 0.6 :8 0.6 :4 0.6 :2 0.6';
    const bars = [A, B, C, mixed, fives, fast, '0.6.1'];
    const text = await study(bars, bars.map((_, i) => (i % 2 ? HALF_TIME : BACKBEAT)));
    const grids = text.match(GRID)!;
    expect(grids.length).toBeGreaterThanOrEqual(7);
    for (const grid of grids) expect(checkSheet(sheet({ drums: [...sheet().drums, drums(grid, grid)] })), grid).toEqual([]);
  });
});

describe('the lowest line', () => {
  test.each([
    ['in semitones above the most frequent low note', [A], {}, [0, 0, 3, 0, 5, 3, 1]],
    ['below it', [':8 3.6 3.6 3.6 1.6 3.6 0.6 8.6 3.6'], {}, [0, 0, 0, -2, 0, -3, 5, 0]],
    ['without the notes above it', [':4 (3.6 5.5 5.4) (3.6 8.5) (6.6 8.5) (3.6 5.5)'], {}, [0, 0, 3, 0]],
    ['measured in the passage only', [...Array(4).fill(':4 0.6 0.6 0.6 0.6'), ':4 5.6 5.6 8.6 5.6'], { from: 5 }, [0, 0, 3, 0]],
  ])('is shown %s', async (_, bars, input, steps) => {
    expect(stepsOf(await study(bars, [], input), 'A')).toEqual(steps);
  });
});

describe('the habits', () => {
  const LATE = ':4 r 0.6 0.6 0.6';

  test.each([
    ['most bars', [A, B, A, LATE], '75%'],
    ['silent bars left out', [A, 'r.1', LATE, 'r.1'], '50%'],
  ])('count the bars struck on beat 1 with %s', async (_, bars, share) => {
    expect(line(await study(bars), 'Bars struck')).toContain(share);
  });

  test('count single notes, two notes and more', async () => {
    const text = line(await study([':8 0.6 0.6 0.6 0.6 0.6 (0.6 2.5) (0.6 2.5) (0.6 2.5 2.4)']), 'Hits');
    expect(text).toMatch(/single notes 6[23]%.*two notes 25%.*three or more 1[23]%/);
  });

  test.each([
    ['fifths', '(0.6 2.5)', '5'],
    ['octaves', '(0.6 2.4)', 'octave'],
    ['fourths', '(0.6 0.5)', '4'],
    ['minor thirds', '(3.6 1.5)', 'flat 3'],
  ])('name two-note hits as %s', async (_, chord, interval) => {
    expect(line(await study([`:4 ${chord} ${chord} ${chord} ${chord}`]), 'Two-note')).toContain(`: ${interval} `);
  });

  test.each([
    ['palm muting', '0.6{pm}', /palm mut/i],
    ['dead notes', 'x.6', /dead/i],
    ['hammer-ons', '0.6{h}', /hammer/i],
    ['slides', '5.6{sl}', /slide/i],
    ['bends', '5.6{b (0 4)}', /bend/i],
    ['tremolo picking', '5.6{tp 2}', /tremolo/i],
    ['harmonics', '12.6{nh}', /harmonic/i],
    ['vibrato', '5.6{v}', /vibrato/i],
    ['let ring', '5.6{lr}', /ring/i],
  ])('name %s only when they are there', async (_, note, words) => {
    expect(line(await study([`:4 0.6 ${note} 3.6 3.6`]), 'Techniques')).toMatch(words);
    expect(line(await study([':4 0.6 5.6 3.6 3.6']), 'Techniques')).not.toMatch(words);
  });

  test('count the notes on each string', async () => {
    const text = line(await study([':4 (0.6 2.5) 0.6 3.1 0.6']), 'Notes per string');
    for (const part of ['1 (1)', '5 (1)', '6 (3)']) expect(text).toContain(part);
  });
});

describe('the drums', () => {
  const withKick = (text: string) => text.split('\n').filter((entry) => /%/.test(entry) && /kick/i.test(entry));

  test('are shown as grids with their bars', async () => {
    const text = await study([A, A, A, A], [BACKBEAT, BACKBEAT, HALF_TIME, HALF_TIME]);
    const shown = text.split('\n').filter((entry) => /kick .*snare /.test(entry));
    expect(shown.map((entry) => /(\d+)-(\d+)/.exec(entry)![0])).toEqual(['1-2', '3-4']);
    expect(shown.map((entry) => entry.match(GRID)!.map((grid) => readGrid(grid)[0]!.hits))).toEqual([
      [[0, 1920], [960, 2880]],
      [[0, 1440], [1920]],
    ]);
  });

  test('share their kicks with a part of the hits', async () => {
    const [entry, ...rest] = withKick(await study([':8 0.6 0.6 0.6 0.6 0.6 0.6 0.6 0.6'], [BACKBEAT]));
    expect(entry).toContain('25%');
    expect(rest).toEqual([]);
  });

  test('are said to be missing', async () => {
    const text = await study([A]);
    expect(text).toMatch(/no drums|drums: none/i);
    expect(withKick(text)).toEqual([]);
  });
});

describe('what cannot be studied', () => {
  test.each([
    ['a drum track', { track: 2 }],
    ['a track that does not exist', { track: 3 }],
    ['a silent passage', { from: 2, to: 3 }],
    ['a first bar after the song', { from: 5 }],
    ['a last bar after the song', { to: 5 }],
    ['a passage that ends before it starts', { from: 4, to: 3 }],
  ])('is %s', async (_, input) => {
    await expect(study([A, 'r.1', 'r.1', A], Array(4).fill(BACKBEAT), input)).rejects.toThrow();
  });
});

test('a track without strings cannot be studied', async () => {
  const archive = openArchive(exportNotation('\\track "Keys" \\staff {score} \\tuning piano \\ts (4 4) C4.1 | C4.1'));
  const gpif = archive.gpif.replace(/<Property name="Tuning">[\s\S]*?<\/Property>/, '');
  await expect(studyFile(saveArchive({ ...archive, gpif }))).rejects.toThrow(/Keys has no/);
});

test('nothing is written', async () => {
  await study([A, B]);
  expect(await readdir(folder)).toEqual(['song.gp']);
});
