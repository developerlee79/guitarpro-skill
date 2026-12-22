import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { EditError } from '../src/errors.js';
import { OPERATIONS } from '../src/operations.js';
import { exportNotation, rhythms, sheet } from './fixture.js';

type Song = { order: string; note: string };
type Section = Record<string, unknown>;

const songOf = (order: string, which: string): Song => ({ order, note: `The ${which} form of this style in its own words` });
const ORDERS = ['A B A C', 'A B A B', 'A B C B A'];
const SONGS = ORDERS.map((order, i) => songOf(order, ['first', 'second', 'third'][i]!));
const OTHER_SONGS = ORDERS.map((order, i) => songOf(order, ['opening', 'middle', 'closing'][i]!));
const CHANGE = 'Doubles the rhythm of the guitar';
const EXCEPTIONS = ['This song really is built like that on purpose'];

const section = (name: string, bars: number, material: string, kind: string, energy: number, change?: string): Section => ({
  name,
  bars,
  material,
  kind,
  energy,
  plays: `The ${name} plays its part as planned`,
  transition: `The ${name} leads on into what follows`,
  ...(change ? { change } : {}),
});

const FIRST_FORM_PLAN = [
  section('Verse', 2, 'V', 'new', 2),
  section('Verse again', 2, 'V', 'repeat', 3),
  section('Chorus', 2, 'C', 'new', 4),
  section('Last verse', 3, 'V', 'variation', 3, CHANGE),
  section('Outro', 2, 'M', 'new', 1),
];
const FIRST_FORM_BARS = 11;

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-forms-'));
  path = join(folder, 'song.gp');
});

afterEach(() => rm(folder, { recursive: true }));

const writeSong = (count: number, tempo = 120) =>
  writeFile(path, exportNotation(`\\tempo ${tempo} \\track "Guitar" \\staff {tabs} \\ts (4 4) ${Array<string>(count).fill('r.1').join(' | ')}`));

async function run(name: string, input: Record<string, unknown>) {
  const operation = OPERATIONS.find((o) => o.name === name)!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse(input)));
}

const saveSheet = (where: string, changes: Record<string, unknown> = {}) => run('save_style_sheet', { folder: where, ...sheet(), ...changes });
const saveSongs = (where: string, songs: unknown, name = 'Own Style') => saveSheet(where, { name, songs });
const suggest = (input: Record<string, unknown> = {}) => run('suggest_forms', { path, ...input });
const savePlan = (sections: Section[], extra: Record<string, unknown> = {}) => run('save_song_plan', { path, sections, ...extra });

async function refusal(attempt: () => Promise<string>, where = folder): Promise<string> {
  const before = (await readdir(where)).sort();
  const error = await attempt().then(
    (text) => Promise.reject(new Error(`Expected a refusal, but got: ${text}`)),
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(EditError);
  expect((await readdir(where)).sort()).toEqual(before);
  return (error as EditError).message;
}

const codes = (answer: string) => [...new Set([...answer.matchAll(/\b(own-style|other-style):song\d+\b/g)].map((m) => m[0]))];

const orderOf = (code: string) => {
  const [id, song] = code.split(':') as [string, string];
  const songs = id === 'own-style' ? SONGS : OTHER_SONGS;
  return songs[Number(song.replace('song', '')) - 1]!.order;
};

describe('songs of a style sheet', () => {
  test.each<[string, Song[]]>([
    ['three songs', SONGS],
    ['the shortest note', [...SONGS.slice(0, 2), { order: 'A B C B A', note: 'x'.repeat(15) }]],
    ['the longest note', [...SONGS.slice(0, 2), { order: 'A B C B A', note: 'x'.repeat(300) }]],
    ['orders that only look alike', [songOf('A B A', 'one'), songOf('A B A B', 'two'), songOf('A B C', 'three')]],
  ])('are saved with %s', async (_, songs) => {
    await saveSongs(folder, songs);
    expect(await readdir(folder)).toEqual(['own-style.style.json']);
  });

  test.each<[string, unknown]>([
    ['two songs', SONGS.slice(0, 2)],
    ['an order of one letter', [...SONGS.slice(0, 2), { order: 'A', note: SONGS[2]!.note }]],
    ['an order in small letters', [...SONGS.slice(0, 2), { order: 'a b c', note: SONGS[2]!.note }]],
    ['an order without spaces', [...SONGS.slice(0, 2), { order: 'ABC', note: SONGS[2]!.note }]],
    ['an order with two spaces', [...SONGS.slice(0, 2), { order: 'A  B C', note: SONGS[2]!.note }]],
    ['an order with dashes', [...SONGS.slice(0, 2), { order: 'A-B-C', note: SONGS[2]!.note }]],
    ['a note of 14 characters', [...SONGS.slice(0, 2), { order: 'A B C B A', note: 'x'.repeat(14) }]],
    ['a note of 301 characters', [...SONGS.slice(0, 2), { order: 'A B C B A', note: 'x'.repeat(301) }]],
  ])('are rejected with %s', async (_, songs) => {
    await expect(saveSongs(folder, songs)).rejects.toThrow();
    expect(await readdir(folder)).toEqual([]);
  });

  test.each([
    ['the same order', 'A B A C', 'A B A C'],
    ['neighbouring equal letters', 'A B', 'A A B'],
    ['other letters', 'A B A', 'B A B'],
    ['letters in another order', 'A B', 'B A'],
    ['both at once', 'A A B A', 'C D C'],
  ])('are refused when two have the same order of materials with %s', async (_, first, second) => {
    const songs = [songOf(first, 'first'), songOf(second, 'second'), songOf('A B C D E', 'third')];
    await expect(saveSongs(folder, songs)).rejects.toThrow();
    expect(await readdir(folder)).toEqual([]);
  });
});

describe('suggest_forms', () => {
  const SONG_BARS = 37;

  beforeEach(() => writeSong(SONG_BARS));

  test('deals three forms from the folder of the song by default', async () => {
    await saveSongs(folder, [...SONGS, songOf('A B C A D', 'fourth')]);
    expect(codes(await suggest())).toHaveLength(3);
  });

  test.each([2, 3, 4])('deals %i forms when asked to', async (count) => {
    await saveSongs(folder, [...SONGS, songOf('A B C A D', 'fourth')]);
    expect(codes(await suggest({ count }))).toHaveLength(count);
  });

  test.each([1, 5])('rejects a count of %i', (count) => {
    const operation = OPERATIONS.find((o) => o.name === 'suggest_forms')!;
    expect(() => operation.schema.parse({ path, count })).toThrow();
  });

  test('shows the order and the note of each dealt form under its code', async () => {
    const songs = [...SONGS, songOf('A B C A D', 'fourth')];
    await saveSongs(folder, songs);
    const answer = await suggest({ count: 2 });
    const dealt = codes(answer);
    for (let n = 1; n <= songs.length; n += 1) {
      const song = songs[n - 1]!;
      if (dealt.includes(`own-style:song${n}`)) {
        expect(answer).toContain(song.order);
        expect(answer).toContain(song.note);
      } else {
        expect(answer).not.toContain(song.note);
      }
    }
  });

  test('shows the number of sections of each form and the bars of the song', async () => {
    await saveSongs(folder, [songOf('A B C', 'short'), songOf('A B C A B D', 'long'), songOf('A B A C A D A', 'longest')]);
    const answer = await suggest({ count: 3 });
    expect(answer).toMatch(/\b6\b/);
    expect(answer).toMatch(/\b7\b/);
    expect(answer).toMatch(new RegExp(`\\b${SONG_BARS}\\b`));
  });

  test('reads the sheets it is given', async () => {
    const elsewhere = join(folder, 'styles');
    await mkdir(elsewhere);
    await saveSongs(elsewhere, SONGS);
    expect(codes(await suggest({ sheets: [elsewhere] }))).toHaveLength(3);
    expect(codes(await suggest({ sheets: [join(elsewhere, 'own-style.style.json')] }))).toHaveLength(3);
  });

  test('deals only codes of songs that exist', async () => {
    await saveSongs(folder, SONGS);
    await saveSongs(folder, OTHER_SONGS, 'Other Style');
    for (let i = 0; i < 10; i += 1) {
      for (const code of codes(await suggest({ count: 4 }))) expect(code).toMatch(/:song[123]$/);
    }
  });

  test('deals forms with different orders while there are enough of them', async () => {
    await saveSongs(folder, SONGS);
    await saveSongs(folder, OTHER_SONGS, 'Other Style');
    for (let i = 0; i < 30; i += 1) {
      const dealt = codes(await suggest({ count: 3 }));
      expect(dealt).toHaveLength(3);
      expect(new Set(dealt.map(orderOf)).size).toBe(3);
    }
  });

  test('deals forms with the same order when there are not enough different orders', async () => {
    await saveSongs(folder, SONGS);
    await saveSongs(folder, OTHER_SONGS, 'Other Style');
    const dealt = codes(await suggest({ count: 4 }));
    expect(dealt).toHaveLength(4);
    expect(new Set(dealt.map(orderOf)).size).toBe(3);
  });

  test('deals differently on repeated calls', async () => {
    await saveSongs(folder, [...SONGS, songOf('A B C A D', 'fourth')]);
    const deals = new Set<string>();
    for (let i = 0; i < 30; i += 1) deals.add(codes(await suggest({ count: 2 })).sort().join(' '));
    expect(deals.size).toBeGreaterThan(1);
  });

  test('deals from every sheet over repeated calls', async () => {
    await saveSongs(folder, SONGS);
    await saveSongs(folder, OTHER_SONGS, 'Other Style');
    const sheets = new Set<string>();
    for (let i = 0; i < 30; i += 1) for (const code of codes(await suggest({ count: 2 }))) sheets.add(code.split(':')[0]!);
    expect([...sheets].sort()).toEqual(['other-style', 'own-style']);
  });

  test('is refused when no sheet has songs and says to add them', async () => {
    await saveSheet(folder);
    expect(await refusal(() => suggest())).toMatch(/songs/i);
  });
});

describe('save_song_plan with a form', () => {
  beforeEach(async () => {
    await writeSong(FIRST_FORM_BARS);
    await saveSongs(folder, SONGS);
  });

  test('stores the code and shows it with the plan', async () => {
    const answer = await savePlan(FIRST_FORM_PLAN, { form: 'own-style:song1' });
    expect(answer).toContain('Song form: own-style:song1');
    expect(await readFile(join(folder, 'song.plan.json'), 'utf8')).toContain('own-style:song1');
    expect(await run('inspect_score', { path })).toContain('own-style:song1');
  });

  test('accepts materials named in any way that follow the order of the form', async () => {
    const names: Record<string, string> = { V: 'Hook', C: 'Riff', M: 'Solo' };
    const renamed = FIRST_FORM_PLAN.map((s) => ({ ...s, material: names[String(s.material)] }));
    await savePlan(renamed, { form: 'own-style:song1' });
    expect(await readdir(folder)).toContain('song.plan.json');
  });

  test('is refused with both orders when the plan does not follow the form', async () => {
    const message = await refusal(() => savePlan(FIRST_FORM_PLAN, { form: 'own-style:song2' }));
    expect(message).toContain('A B A B');
    expect(message).toMatch(/A B A C|V\W+C\W+V\W+M|V\W+V\W+C\W+V\W+M/);
  });

  test.each([
    ['a song the sheet does not have', 'own-style:song4'],
    ['a code without a song number', 'own-style:song'],
    ['a code without a colon', 'own-style-song1'],
    ['a code in another shape', 'own-style:1.1.1'],
  ])('is refused for %s and says to give the code as dealt or deal again', async (_, form) => {
    const message = await refusal(() => savePlan(FIRST_FORM_PLAN, { form }));
    expect(message).toContain('suggest_forms');
    expect(message).toMatch(/exactly|as dealt/i);
  });

  test.each([
    ['the folder', ''],
    ['the file', 'own-style.style.json'],
  ])('is refused for a sheet that is not found and names formSheet and %s', async (_, place) => {
    const formSheet = join(folder, place);
    const message = await refusal(() => savePlan(FIRST_FORM_PLAN, { form: 'missing:song1', formSheet }));
    expect(message).toContain('formSheet');
    expect(message).toContain(formSheet);
  });

  test('is refused for a sheet that is not in the folder of the song and names formSheet', async () => {
    expect(await refusal(() => savePlan(FIRST_FORM_PLAN, { form: 'missing:song1' }))).toContain('formSheet');
  });

  test.each([
    ['a folder', ''],
    ['a file', 'own-style.style.json'],
  ])('reads the form from %s given as formSheet', async (_, place) => {
    const elsewhere = join(folder, 'styles');
    await mkdir(elsewhere);
    await saveSongs(elsewhere, [songOf('A B A C', 'only'), songOf('A B C', 'next'), songOf('A B C D', 'last')]);
    await rm(join(folder, 'own-style.style.json'));
    await savePlan(FIRST_FORM_PLAN, { form: 'own-style:song1', formSheet: join(elsewhere, place) });
    expect(await readdir(folder)).toContain('song.plan.json');
  });

  test('checks no form without a code', async () => {
    const plan = [section('Verse', 4, 'V', 'new', 2), section('Chorus', 3, 'C', 'new', 4), section('Verse again', 4, 'V', 'repeat', 3)];
    await savePlan(plan);
    expect(await readdir(folder)).toContain('song.plan.json');
  });
});

describe('plans of bars in fours', () => {
  const plan = (lengths: [number, number, number]) => [
    section('Verse', lengths[0], 'Riff', 'new', 2),
    section('Chorus', lengths[1], 'Hook', 'new', 4),
    section('Verse again', lengths[0], 'Riff', 'repeat', 3),
    section('Last chorus', lengths[2], 'Hook', 'variation', 5, CHANGE),
  ];
  const bars = (lengths: [number, number, number]) => 2 * lengths[0] + lengths[1] + lengths[2];

  const GRID_NOTE = /multiple of 4/i;

  test.each<[number, number, number]>([
    [4, 4, 4],
    [8, 4, 8],
    [4, 8, 12],
  ])('are saved with sections of %i, %i and %i bars and a note to break the grid', async (...lengths) => {
    await writeSong(bars(lengths));
    const answer = await savePlan(plan(lengths));
    expect(await readdir(folder)).toContain('song.plan.json');
    expect(answer).toMatch(GRID_NOTE);
    expect(answer).toMatch(/pickup|stretch|shorten/i);
  });

  test('carry the note also with exceptions', async () => {
    await writeSong(bars([4, 4, 4]));
    expect(await savePlan(plan([4, 4, 4]), { exceptions: EXCEPTIONS })).toMatch(GRID_NOTE);
  });

  test.each<[number, number, number]>([
    [4, 4, 6],
    [4, 4, 5],
    [4, 2, 4],
    [6, 4, 4],
  ])('have no note when one length differs: %i, %i and %i bars', async (...lengths) => {
    await writeSong(bars(lengths));
    const answer = await savePlan(plan(lengths));
    expect(await readdir(folder)).toContain('song.plan.json');
    expect(answer).not.toMatch(GRID_NOTE);
  });
});

describe('the feel of songs', () => {
  const withFeel = (feel: string, order = 'A B C B A') => [...SONGS.slice(0, 2), { ...songOf(order, 'third'), feel }];

  test.each([
    ['one word for each section', 'same same half same double'],
    ['every word', 'double half same half double'],
  ])('is saved with %s', async (_, feel) => {
    await saveSongs(folder, withFeel(feel));
    expect(await readdir(folder)).toEqual(['own-style.style.json']);
  });

  test.each([
    ['another word', 'same same slow same same'],
    ['a capital letter', 'Same same half same same'],
    ['two spaces', 'same  same half same same'],
    ['commas', 'same, same, half, same, same'],
  ])('is rejected with %s', async (_, feel) => {
    await expect(saveSongs(folder, withFeel(feel))).rejects.toThrow();
    expect(await readdir(folder)).toEqual([]);
  });

  test.each([
    ['fewer words', 'same same half same'],
    ['more words', 'same same half same same double'],
  ])('is refused with %s than sections and names the song', async (_, feel) => {
    const message = await refusal(() => saveSongs(folder, withFeel(feel)));
    expect(message).toMatch(/\b3\b/);
  });
});

describe('the hints of suggest_forms', () => {
  test('show each section of a form with its feel', async () => {
    await writeSong(8);
    await saveSongs(folder, [{ ...SONGS[0]!, feel: 'same half same double' }, ...SONGS.slice(1)]);
    const answer = await suggest({ count: 3 });
    expect(answer).toContain('A same, B half, A same, C double');
  });

  test('show no feel for a song without it', async () => {
    await writeSong(8);
    await saveSongs(folder, SONGS);
    expect(await suggest({ count: 3 })).not.toMatch(/\b[A-Z] (same|half|double)\b/);
  });

  test.each([120, 100, 140, 60, 50, 280, 300])('show the usual tempo and the tempo %i of the song without set_tempo', async (tempo) => {
    await writeSong(8, tempo);
    await saveSongs(folder, SONGS);
    const answer = await suggest({ count: 3 });
    expect(answer).toMatch(/usually 100-140 BPM/);
    expect(answer).toMatch(new RegExp(`\\b${tempo}\\b`));
    expect(answer).not.toContain('set_tempo');
  });

  test.each([320, 40, 30])('point to set_tempo for a tempo of %i far outside the usual one', async (tempo) => {
    await writeSong(8, tempo);
    await saveSongs(folder, SONGS);
    const answer = await suggest({ count: 3 });
    expect(answer).toMatch(new RegExp(`\\b${tempo}\\b`));
    expect(answer).toContain('set_tempo');
  });
});

describe('a neighbour sheet', () => {
  const OWN_RHYTHMS = rhythms(
    'X..x ..X. .x.x xx..',
    'X.xx x.x. X.xx x.x.',
    '.xx. x.xx .xx. x.xx',
    '.x xx .. x.',
    'X... .xx. ..x. x..x',
    '..xx x... .x.x x..x | x..x ..x. ..xx x...',
  );
  const saveNeighbour = (songs: Song[]) => saveSheet(folder, { name: 'Other Style', rhythms: OWN_RHYTHMS, exceptions: EXCEPTIONS, songs });

  beforeEach(() => saveSongs(folder, SONGS));

  test('with other orders is not named', async () => {
    const songs = [songOf('A B C D', 'one'), songOf('A B C A D', 'two'), songOf('A B C D B', 'three')];
    expect(await saveNeighbour(songs)).not.toMatch(/own[ -]style/i);
  });

  test.each([
    ['the same order', 'A B A C'],
    ['an order that is the same once merged and renamed', 'C C D C E'],
  ])('with a song of %s is named and the sheet is saved', async (_, order) => {
    const songs = [songOf(order, 'one'), songOf('A B C D', 'two'), songOf('A B C D B', 'three')];
    expect(await saveNeighbour(songs)).toMatch(/own[ -]style/i);
    expect((await readdir(folder)).sort()).toEqual(['other-style.style.json', 'own-style.style.json']);
  });
});

describe('a form with sections around it', () => {
  const FORM = 'own-style:song1';
  const save = (materials: string[], extra: Record<string, unknown> = {}) => {
    const lengths: Record<string, number> = {};
    const sections = materials.map((material, i) => {
      const seen = material in lengths;
      lengths[material] ??= material === 'V' ? 3 : 2;
      return section(`Part ${i + 1}`, lengths[material]!, material, seen ? 'repeat' : 'new', (i % 5) + 1);
    });
    return { sections, bars: sections.reduce((sum, s) => sum + Number(s.bars), 0), run: () => savePlan(sections, { form: FORM, ...extra }) };
  };

  beforeEach(() => saveSongs(folder, [songOf('A B A B C B', 'first'), songOf('A B C', 'second'), songOf('A B A C', 'third')]));

  test.each([
    ['an intro and an outro', 'P V C V C M C E'],
    ['an intro only', 'P V C V C M C'],
    ['an outro only', 'V C V C M C E'],
    ['an intro of two sections', 'P P V C V C M C'],
  ])('is saved with %s', async (_, order) => {
    const plan = save(order.split(' '));
    await writeSong(plan.bars);
    await plan.run();
    expect(await readdir(folder)).toContain('song.plan.json');
  });

  test.each([
    ['a material that starts the song and comes back', 'C V C V C M C'],
    ['a material that ends the song and appeared before', 'V C V C M C V'],
  ])('is refused with %s', async (_, order) => {
    const plan = save(order.split(' '));
    await writeSong(plan.bars);
    await refusal(plan.run);
  });

  test('is refused with a new material in the middle and names formDeviation', async () => {
    const plan = save('V C X V C M C'.split(' '));
    await writeSong(plan.bars);
    expect(await refusal(plan.run)).toContain('formDeviation');
  });

  test('is saved with a new material in the middle when formDeviation gives the reason, shown next to the code', async () => {
    const reason = 'A breakdown before the second verse on purpose';
    const plan = save('V C X V C M C'.split(' '), { formDeviation: reason });
    await writeSong(plan.bars);
    const line = (await plan.run()).split('\n').find((text) => text.includes(FORM)) ?? '';
    expect(line).toContain(reason);
    const shown = (await run('inspect_score', { path })).split('\n').find((text) => text.includes(FORM)) ?? '';
    expect(shown).toContain(reason);
  });

  test.each([
    ['9 characters', 'x'.repeat(9)],
    ['301 characters', 'x'.repeat(301)],
  ])('rejects a formDeviation of %s', (_, formDeviation) => {
    const operation = OPERATIONS.find((o) => o.name === 'save_song_plan')!;
    expect(() => operation.schema.parse({ path, sections: FIRST_FORM_PLAN, form: FORM, formDeviation })).toThrow();
  });
});

describe('suggest_directions with a form in the plan', () => {
  const directionSheets = (answer: string) => [...new Set([...answer.matchAll(/\b([\w-]+):\d+(?:\.\d+){5}\b/g)].map((m) => m[1]!))];
  const deal = (input: Record<string, unknown> = {}) => run('suggest_directions', { path, count: 4, ...input });

  beforeEach(async () => {
    await writeSong(FIRST_FORM_BARS);
    await saveSongs(folder, SONGS);
    await saveSongs(folder, OTHER_SONGS, 'Other Style');
  });

  test('deals only from the sheet of the form and says so', async () => {
    await savePlan(FIRST_FORM_PLAN, { form: 'own-style:song1' });
    for (let i = 0; i < 5; i += 1) {
      const answer = await deal();
      expect(directionSheets(answer)).toEqual(['own-style']);
      expect(answer).toMatch(/own-style:song1|song form|form/i);
    }
  });

  test('deals from every sheet when given sheets', async () => {
    await savePlan(FIRST_FORM_PLAN, { form: 'own-style:song1' });
    const found = new Set<string>();
    for (let i = 0; i < 10; i += 1) for (const id of directionSheets(await deal({ sheets: [folder] }))) found.add(id);
    expect([...found].sort()).toEqual(['other-style', 'own-style']);
  });

  test('deals from every sheet of the folder and says when the sheet of the form is not among them', async () => {
    const elsewhere = join(folder, 'styles');
    await mkdir(elsewhere);
    await saveSongs(elsewhere, SONGS);
    await rm(join(folder, 'own-style.style.json'));
    await saveSongs(folder, OTHER_SONGS, 'Third Style');
    await savePlan(FIRST_FORM_PLAN, { form: 'own-style:song1', formSheet: elsewhere });
    const found = new Set<string>();
    for (let i = 0; i < 10; i += 1) {
      const answer = await deal();
      for (const id of directionSheets(answer)) found.add(id);
      expect(answer).toContain('own-style');
    }
    expect([...found].sort()).toEqual(['other-style', 'third-style']);
  });
});

describe('suggest_forms with sheets of other tempos', () => {
  beforeEach(async () => {
    await writeSong(8, 120);
    await saveSongs(folder, SONGS);
    await saveSheet(folder, { name: 'Other Style', tempo: [170, 190], songs: OTHER_SONGS });
  });

  test('deals only forms of sheets that fit the tempo while there are enough', async () => {
    for (let i = 0; i < 20; i += 1) {
      expect(codes(await suggest({ count: 3 })).map((code) => code.split(':')[0]).sort()).toEqual(['own-style', 'own-style', 'own-style']);
    }
  });

  test('deals forms of other tempos only after all fitting forms', async () => {
    for (let i = 0; i < 10; i += 1) {
      const sheets = codes(await suggest({ count: 4 })).map((code) => code.split(':')[0]);
      expect(sheets.filter((id) => id === 'own-style')).toHaveLength(3);
      expect(sheets.filter((id) => id === 'other-style')).toHaveLength(1);
    }
  });
});

describe('a form that ends with its own material', () => {
  const FORM = 'own-style:song1';

  beforeEach(() => saveSongs(folder, [songOf('A B C B C D', 'first'), songOf('A B C', 'second'), songOf('A B A C', 'third')]));

  test.each([
    ['an intro', 'P A B C B C D'],
    ['an outro', 'A B C B C D E'],
    ['an intro and an outro', 'P A B C B C D E'],
    ['neither', 'A B C B C D'],
  ])('is followed by a plan with %s', async (_, order) => {
    const sections = order.split(' ').map((material, i, all) => {
      const seen = all.indexOf(material) < i;
      return section(`Part ${i + 1}`, 2, material, seen ? 'repeat' : 'new', (i % 5) + 1);
    });
    await writeSong(sections.length * 2);
    await savePlan(sections, { form: FORM });
    expect(await readdir(folder)).toContain('song.plan.json');
  });
});
