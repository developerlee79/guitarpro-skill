import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EditError } from '../src/errors.js';
import { OPERATIONS, explain } from '../src/operations.js';
import { checkSheet, compareWithNeighbours, loadSheetOf, loadSheets, saveSheet, type Sheet } from '../src/style-sheet.js';
import { drums, rhythms, sheet } from './fixture.js';

const BASE = sheet();
const STRAIGHT_DRUMS = [...BASE.drums.slice(0, 2), drums('x. .. .x ..', '.. x. .. x.')];
const TRIPLET_DRUMS = [
  BASE.drums[2]!,
  drums('x.. ... x.. ..x', '... x.. ... x..'),
  drums('x..... ...... x..... ......', '...... x..... ...... x.....'),
];
const DENSE = ['X.xx x.x. X.xx x.x.', '.xx. x.xx .xx. x.xx', 'xx x. xx xx | xx xx x. xx', 'x.xx xxx. x.xx xx.x', 'Xxx x.x xxx x.x', 'x..x ..x. x.x. xx..'];
const STRAIGHT = ['X.x. ..x. X... ...x', '.x x. .x x.', 'x..x ..x. x.x. xx..', 'x.xx xxx. x.xx xx.x', 'xx x. xx x'];
const LONG = 'X... x... .... ..x. | x... .... x... ..x.';
const EVEN = ['xxxx xxxx xxxx xxxx', 'x. x. x. x.', 'xxx xxx xxx xxx'];
const EXCEPTIONS = ['This style really is like that, see the sources'];

const repeated = (entries: readonly string[]) => [...entries, entries[0]!];

type Case = [string, Partial<Sheet>, RegExp];

describe('a sheet without problems', () => {
  test.each<[string, Partial<Sheet>]>([
    ['as it is', {}],
    ['with the same hits under clearly different accents', { rhythms: [...BASE.rhythms, ...rhythms('x.X. ..X. x... ...X')] }],
    ['with even rows as a third of its rhythms', { rhythms: rhythms(...EVEN.slice(0, 2), LONG, ...STRAIGHT.slice(0, 3)) }],
    ['with a steady row that starts off the beat', { rhythms: rhythms(...EVEN.slice(0, 2), '.x .x .x .x', LONG, ...STRAIGHT.slice(0, 2)) }],
    ['with one rhythm that holds', { rhythms: rhythms(...DENSE.slice(0, 5), 'x..x ..x. .... .x.x') }],
    ['with one rhythm that rests at the start', { rhythms: rhythms(...DENSE.slice(0, 5), '.... .x.x x.xx x.x.') }],
    ['without any triplets', { rhythms: rhythms(LONG, ...STRAIGHT), drums: STRAIGHT_DRUMS }],
    ['with triplet drums it does not need', { rhythms: rhythms(LONG, ...STRAIGHT) }],
    ['with the same kick under another snare', { drums: [...BASE.drums, drums(BASE.drums[0]!.kick, '.... .... X... ....')] }],
    ['with the same drums once straight and once in triplets', { drums: [...BASE.drums.slice(0, 2), drums('X.. ... X.. ...', '... X.. ... X..')] }],
    ['with exceptions it does not need', { exceptions: EXCEPTIONS }],
  ])('is accepted %s', (_, changes) => {
    expect(checkSheet(sheet(changes))).toEqual([]);
  });
});

describe('a problem', () => {
  const EXCUSABLE: Case[] = [
    ['even rows as half of the rhythms', { rhythms: rhythms(...EVEN, LONG, ...STRAIGHT.slice(0, 2)) }, /even|row/i],
    ['every rhythm on beat 1', { rhythms: BASE.rhythms.filter(({ grid }) => !grid.startsWith('.')) }, /beat 1/i],
    ['nothing longer than one beat', { rhythms: rhythms(...DENSE) }, /beat/i],
    ['nothing longer than exactly one beat', { rhythms: rhythms(...DENSE.slice(0, 5), 'X... x.x. x... x.xx') }, /beat/i],
    ['only rhythms of one bar', { rhythms: rhythms(...STRAIGHT, 'x. x. x. x.') }, /one bar/i],
    ['only rhythms of one bar, one of them repeated', { rhythms: rhythms(...STRAIGHT, 'x. x. x. x. | x. x. x. x.') }, /one bar/i],
  ];

  const FIRM: Case[] = [
    ['a tempo range upside down', { tempo: [140, 100] }, /tempo/i],
    ['a tempo range without width', { tempo: [120, 120] }, /tempo/i],
    ['the same rhythm twice', { rhythms: [...BASE.rhythms, BASE.rhythms[0]!] }, /same/i],
    ['a rhythm written out over two bars', { rhythms: [...BASE.rhythms, ...rhythms('X.x. ..x. X... ...x | X.x. ..x. X... ...x')] }, /same/i],
    ['a rhythm in finer steps', { rhythms: [...BASE.rhythms, ...rhythms('..x. x... ..x. x...')] }, /same/i],
    ['a triplet rhythm in finer steps', { rhythms: [...BASE.rhythms, ...rhythms('X.x.x. x...x. ...... ....x.')] }, /same/i],
    ['a rhythm without hits', { rhythms: [...BASE.rhythms, ...rhythms('.... .... .... ....')] }, /hit/i],
    ['the same form twice', { forms: repeated(BASE.forms) }, /forms?/i],
    ['the same pitches twice', { pitches: repeated(BASE.pitches) }, /pitch/i],
    ['the same texture twice', { textures: repeated(BASE.textures) }, /textures?/i],
    ['the same form in other capitals, spaces and punctuation', { forms: [...BASE.forms, `  ${BASE.forms[0]!.toUpperCase().replace(' ', ' - ')}!`] }, /forms?/i],
    ['the same groove twice', { drums: [...BASE.drums, BASE.drums[0]!] }, /same/i],
    ['the same groove in finer steps', { drums: [...BASE.drums, drums('X... ..x. ..x. ....', '.... X... .... X...')] }, /same/i],
    ['the same turn twice', { turns: repeated(BASE.turns) }, /turns?/i],
    ['a snare shorter than the kick', { drums: [...BASE.drums, drums('x. .. x. ..', '.. x. ..')] }, /snare/i],
    ['a snare with fewer bars than the kick', { drums: [...BASE.drums, drums('x. .. x. .. | x. .. x. ..', '.. x. .. x.')] }, /snare/i],
    ['triplet rhythms without triplet drums', { drums: STRAIGHT_DRUMS }, /triplet/i],
    ['straight rhythms without straight drums', { drums: TRIPLET_DRUMS }, /straight/i],
  ];

  test.each(EXCUSABLE)('is %s, unless the sheet has exceptions', (_, changes, words) => {
    const problems = checkSheet(sheet(changes));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(words);
    expect(problems[0]).toMatch(/exceptions/i);
    expect(checkSheet(sheet({ ...changes, exceptions: EXCEPTIONS }))).toEqual([]);
  });

  test.each(FIRM)('is %s, also with exceptions', (_, changes, words) => {
    const problems = checkSheet(sheet(changes));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(words);
    expect(checkSheet(sheet({ ...changes, exceptions: EXCEPTIONS }))).toEqual(problems);
  });

  const UNKNOWN_CHARACTER = 'X.o. ..x. X... ...x';

  test.each([
    ['other characters', UNKNOWN_CHARACTER],
    ['one step per beat', 'x x . x'],
    ['five steps per beat', 'x.... ..x.. x.... ...x.'],
    ['beats of different sizes', 'x. x.x .x x.'],
    ['a last beat that is longer', 'x. .x .x xxx'],
  ])('is a grid with %s', (_, grid) => {
    for (const changes of [
      { rhythms: [...BASE.rhythms, ...rhythms(grid)] },
      { drums: [...BASE.drums, drums(grid, 'x. x. x. x.')] },
      { drums: [...BASE.drums, drums('x. x. x. x.', grid)] },
    ]) {
      const problems = checkSheet(sheet(changes));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(grid);
    }
  });

  test('beside a malformed grid is only reported for the tempo', () => {
    const changes = { rhythms: [...BASE.rhythms, ...rhythms(UNKNOWN_CHARACTER)], forms: repeated(BASE.forms) };
    expect(checkSheet(sheet(changes))).toHaveLength(1);
    expect(checkSheet(sheet({ ...changes, tempo: [140, 100] }))).toHaveLength(2);
  });
});

describe('neighbours', () => {
  const neighbour = (id: string, ...grids: string[]) => ({ id, path: `/styles/${id}.style.json`, ...sheet({ name: `Name ${id}`, rhythms: rhythms(...grids) }) });
  const FOREIGN = '.X.. X..x ..X. .x..';

  test('are named with the rhythm they share', () => {
    const found = compareWithNeighbours(sheet(), [neighbour('near', FOREIGN, FOREIGN, 'xx x. xx x'), neighbour('far', FOREIGN)]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/near/);
    expect(found[0]).toMatch(/\b3\b/);
  });

  test.each([
    ['other hits', FOREIGN],
    ['the same hits with clearly different accents', 'x.X. ..X. x... ...X'],
  ])('with %s share nothing', (_, grid) => {
    expect(compareWithNeighbours(sheet(), [neighbour('far', grid)])).toEqual([]);
  });
});

describe('files', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'guitarpro-sheet-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true });
  });

  const put = async (name: string, content: unknown) => {
    const file = join(folder, name);
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };

  async function refusal(attempt: () => Promise<unknown>): Promise<string> {
    const error = await attempt().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EditError);
    return (error as EditError).message;
  }

  describe('are written', () => {
    test.each([
      ['Own Style', 'own-style'],
      ['D-Beat / Crust!', 'd-beat-crust'],
      ['한국 하드코어 90s', '한국-하드코어-90s'],
    ])('for %s as %s', async (name, id) => {
      const file = await saveSheet(folder, sheet({ name }), false);
      expect(file).toBe(join(folder, `${id}.style.json`));
      expect(await loadSheets([file])).toEqual([{ id, path: file, ...sheet({ name }) }]);
    });

    test.each<[string, Partial<Sheet>]>([
      ['problems', { tempo: [140, 100] }],
      ['a name of punctuation only', { name: '?!' }],
    ])('never with %s', async (_, changes) => {
      await refusal(() => saveSheet(folder, sheet(changes), false));
      expect(await readdir(folder)).toEqual([]);
    });

    test('over an existing file only when asked to', async () => {
      const file = await saveSheet(folder, sheet(), false);
      const before = await readFile(file, 'utf8');
      const changed = sheet({ tempo: [90, 130] });
      const message = await refusal(() => saveSheet(folder, changed, false));
      for (const text of [...BASE.forms, BASE.reflex]) expect(message).toContain(text);
      expect(await readFile(file, 'utf8')).toBe(before);
      await saveSheet(folder, changed, true);
      expect((await loadSheets([file]))[0]!.tempo).toEqual([90, 130]);
    });

    test('into a folder, not into a song', async () => {
      const song = await put('song.gp', 'notes');
      const error = await saveSheet(song, sheet(), false).catch((thrown: unknown) => thrown);
      expect(explain(error)).toMatch(/is not in a folder|There is no file or folder/);
      expect(await readFile(song, 'utf8')).toBe('notes');
    });

    test('into the home folder for ~', async () => {
      vi.stubEnv('HOME', folder);
      vi.stubEnv('USERPROFILE', folder);
      expect(homedir()).toBe(folder);
      await saveSheet('~', sheet(), false);
      expect(await readdir(folder)).toEqual(['own-style.style.json']);
      expect(await loadSheets(['~/own-style.style.json'])).toHaveLength(1);
    });
  });

  describe('are read', () => {
    test('from a folder without its subfolders and other files', async () => {
      await mkdir(join(folder, 'deeper'));
      await put('b.style.json', sheet());
      await put('a.style.json', sheet());
      await put('package.json', {});
      await put(join('deeper', 'c.style.json'), sheet());
      expect((await loadSheets([folder])).map(({ id }) => id).sort()).toEqual(['a', 'b']);
    });

    test('once even if named twice', async () => {
      const file = await put('a.style.json', sheet());
      expect(await loadSheets([file, folder, file])).toHaveLength(1);
    });

    test('with a byte order mark', async () => {
      expect(await loadSheets([await put('a.style.json', `\uFEFF${JSON.stringify(BASE)}`)])).toHaveLength(1);
    });

    test('with an error that lists the sheets next to a missing one', async () => {
      await put('good.style.json', BASE);
      const message = await refusal(() => loadSheets([join(folder, 'missing.style.json')]));
      for (const name of ['missing.style.json', 'good.style.json']) expect(message).toContain(name);
    });

    const { forms: _, ...incomplete } = BASE;

    test.each<[string, unknown]>([
      ['broken JSON', '{ "name": '],
      ['a missing field', incomplete],
      ['an unknown field', { ...BASE, genre: 'none' }],
      ['problems', sheet({ tempo: [140, 100] })],
    ])('with an error that names a file with %s', async (_, content) => {
      await put('good.style.json', sheet());
      const file = await put('bad.style.json', content);
      expect(await refusal(() => loadSheets([folder]))).toContain(file);
    });

    test.each(['empty', 'missing.style.json'])('with an error that names %s', async (name) => {
      await mkdir(join(folder, 'empty'));
      await expect(loadSheets([join(folder, name)])).rejects.toThrow(name);
    });
  });

  describe('are found by a code', () => {
    const code = (id: string) => `${id}:1.1.1.1.1.1`;

    test.each([
      ['a folder', ''],
      ['the file', 'own-style.style.json'],
    ])('in %s', async (_, place) => {
      const file = await put('own-style.style.json', BASE);
      await put('broken.style.json', '{ "name": ');
      expect(await loadSheetOf(code('own-style'), join(folder, place))).toEqual({ id: 'own-style', path: file, ...BASE });
    });

    test.each([
      ['file', 'NFD', 'NFC'],
      ['code', 'NFC', 'NFD'],
    ])('with a decomposed name of the %s', async (_, ofFile, ofCode) => {
      await put(`${'한국-펑크'.normalize(ofFile)}.style.json`, BASE);
      expect((await loadSheetOf(code('한국-펑크'.normalize(ofCode)), folder)).name).toBe(BASE.name);
    });

    test.each(['', 'own-style.style.json'])('or the place "%s" is named', async (place) => {
      await put('own-style.style.json', BASE);
      const message = await refusal(() => loadSheetOf(code('other'), join(folder, place)));
      for (const part of [join(folder, place), 'intent.direction.sheet']) expect(message).toContain(part);
    });
  });

  describe('come from save_style_sheet', () => {
    const operation = OPERATIONS.find(({ name }) => name === 'save_style_sheet')!;
    const save = async (input: object) =>
      String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse({ folder, ...BASE, ...input })));

    test.each<[string, object]>([
      ['as given', {}],
      ['with exceptions', { exceptions: EXCEPTIONS }],
      ['with the shortest text', { sound: 'x'.repeat(15) }],
      ['with the longest text', { sound: 'x'.repeat(300) }],
    ])('%s and are named in the answer', async (_, input) => {
      const file = join(folder, 'own-style.style.json');
      expect(await save(input)).toContain(file);
      expect(await loadSheets([folder])).toEqual([{ id: 'own-style', path: file, ...BASE, ...input }]);
    });

    test('and are replaced only when asked to', async () => {
      await save({});
      await refusal(() => save({ tempo: [90, 130] }));
      await save({ tempo: [90, 130], replacesExisting: true });
      expect((await loadSheets([folder]))[0]!.tempo).toEqual([90, 130]);
    });

    test('although another sheet has the same rhythm, which is named', async () => {
      await save({});
      const shared = rhythms(LONG, 'X..x ..X. .x.x xx..', ...DENSE.slice(0, 2), '.x xx .. x.', 'X... .xx. ..x. x..x');
      expect(await save({ name: 'Second', rhythms: shared })).toMatch(/own[ -]style/i);
      expect(await loadSheets([folder])).toHaveLength(2);
    });

    test.each<[string, string, object]>([
      ['next to a broken sheet', 'broken.style.json', {}],
      ['in place of a broken sheet', 'own-style.style.json', { replacesExisting: true }],
    ])('%s', async (_, broken, input) => {
      await put(broken, '{ "name": ');
      await save(input);
      const file = join(folder, 'own-style.style.json');
      expect(await loadSheets([file])).toEqual([{ id: 'own-style', path: file, ...BASE }]);
    });

    test('without a comparison with themselves or the version they replace', async () => {
      const file = join(folder, 'own-style.style.json');
      for (const input of [{}, { replacesExisting: true }]) {
        expect((await save(input)).replaceAll(file, '')).not.toMatch(/own[ -]style/i);
      }
    });

    test.each<[string, object]>([
      ['a text that is too short', { sound: 'x'.repeat(14) }],
      ['a text that is too long', { reflex: 'x'.repeat(301) }],
      ['a short note of a rhythm', { rhythms: [...BASE.rhythms, { grid: 'x. .. .x x.', note: 'short' }] }],
      ['three forms', { forms: BASE.forms.slice(0, 3) }],
      ['five rhythms', { rhythms: rhythms(LONG, ...STRAIGHT.slice(0, 4)) }],
      ['three pitches', { pitches: BASE.pitches.slice(0, 3) }],
      ['three textures', { textures: BASE.textures.slice(0, 3) }],
      ['two drum entries', { drums: BASE.drums.slice(1) }],
      ['three turns', { turns: BASE.turns.slice(0, 3) }],
      ['one record', { listen: BASE.listen.slice(0, 1) }],
      ['no source', { sources: [] }],
      ['an empty list of exceptions', { exceptions: [] }],
      ['a missing field', { tempo: undefined }],
      ['an unknown field', { genre: 'none' }],
      ['a problem in the music', { tempo: [140, 100] }],
    ])('but not with %s', async (_, input) => {
      await expect(save(input)).rejects.toThrow();
      expect(await readdir(folder)).toEqual([]);
    });
  });
});
