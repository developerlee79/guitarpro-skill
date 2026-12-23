import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { readCode, rhythmOfDirection, writeCode } from '../src/directions.js';
import { OPERATIONS } from '../src/operations.js';
import type { Style } from '../src/style-sheet.js';
import { exportNotation, sheet } from './fixture.js';

const OWN: Style = { id: 'own-style', path: 'own-style.style.json', ...sheet() };
const BARS = 8;
const GUITAR = 1;
const BASS = 2;
const DRUMS = 3;
const WHOLE = ['5.6.1', '7.6.1'];
const RIFF = [':8 5.6 5.6 8.6 5.6 10.6 r 8.6 5.6', ':4 (5.6 7.5) 8.6 10.6 r', ':8 5.6 r 5.6 11.6 10.6 8.6 5.6 5.6'];
const TEXT = 'A sufficiently long description of the song for the brief.';
const DURATIONS: Record<number, string> = { 1: '4', 2: '8', 3: '8{tu 3}', 4: '16', 6: '16{tu 6}', 8: '32' };
const PITCH_UP = { measure: 'pitch', track: GUITAR, change: 'up' };

function written(grid: string, notes: readonly string[] = ['5.6']): string {
  const beats = grid.split(' ');
  const duration = DURATIONS[beats[0]!.length]!;
  return [...beats.join('')].map((step, i) => `${step === '.' ? 'r' : notes[i % notes.length]}.${duration}`).join(' ');
}

const own = (rhythm: number, track = GUITAR) => ({
  code: writeCode({ style: OWN, choice: { forms: 0, rhythms: rhythm, pitches: 0, textures: 0, drums: 0, turns: 0 } }),
  track,
});
const [SYNCOPATED, LONG, SEVEN, MIXED] = [own(0), own(1), own(2), own(3)];
const [STROKES, QUARTERS, TRIPLETS] = [own(4), own(5), own(7)];

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-candidate-'));
  path = join(folder, 'song.gp');
  await writeSong('4 4');
  await writeFile(join(folder, 'own-style.style.json'), JSON.stringify(sheet()));
});

afterEach(() => rm(folder, { recursive: true }));

async function writeSong(signature: string, tempo = 120, later?: { bar: number; tempo: number }) {
  const [beats, unit] = signature.split(' ').map(Number) as [number, number];
  const bars = (note: string) => Array<string>(BARS).fill([`${note}.${unit}`, ...Array(beats - 1).fill(`r.${unit}`)].join(' '));
  const guitar = bars('0.6').map((bar, i) => (i + 1 === later?.bar ? `\\tempo ${later.tempo} ${bar}` : bar));
  const notation = `\\tempo ${tempo}
    \\track "Guitar" \\staff {tabs} \\ts (${signature}) ${guitar.join(' | ')}
    \\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick ${bars('0.4').join(' | ')}
    \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults ${bars('"Kick (hit)"').join(' | ')}`;
  await writeFile(path, exportNotation(notation));
}

async function run(name: string, input: Record<string, unknown>) {
  const operation = OPERATIONS.find((o) => o.name === name)!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse(input)));
}

async function edit(edits: object[], intent: Record<string, unknown> = {}) {
  await run('save_song_brief', { path, form: TEXT, feel: TEXT, roles: TEXT, harmony: TEXT, style: TEXT, replacesExisting: true });
  return run('replace_bars', {
    path,
    edits,
    intent: { request: 'write a new part', basis: 'request_is_concrete', plan: TEXT, expect: [PITCH_UP], ...intent },
  });
}

const saved = async () => (await readdir(folder)).filter((file) => file.endsWith('.gp')).sort();

async function refusal(attempt: () => Promise<string>): Promise<string> {
  const before = await saved();
  const message = await attempt().then(
    (text) => Promise.reject(new Error(`Expected a refusal, but got: ${text}`)),
    (error: Error) => error.message,
  );
  expect(await saved()).toEqual(before);
  return message;
}

describe('following a direction', () => {
  const HEADER = 'Direction, a rough count that does not stop the save:';
  const count = (answer: string) => {
    const lines = answer.split('\n');
    const header = lines.indexOf(HEADER);
    return header < 0 ? '' : (lines[header + 1] ?? '');
  };
  const leftOut = (bars: number) => (bars > 0 ? `, ${bars} left out for having no new hit or another length than the rhythm` : '');

  describe('in a 4/4 song', () => {
    const { code } = SYNCOPATED;
    const { grid } = OWN.rhythms[0]!;
    const right = written(grid);

    test.each([
      ['all bars follow it', [right, right, right]],
      ['half of the bars follow it', [WHOLE[0], right, WHOLE[1], right]],
      ['silent bars are left out of the count', ['r.1', right, 'r.1', WHOLE[0], 'r.1']],
      ['some of its hits are dead notes', [written(grid, ['5.6', 'x.6'])]],
    ])('a part is saved when %s', async (_, part) => {
      await edit([{ track: GUITAR, from: 1, bars: part }], { direction: { code, track: GUITAR } });
      expect(await saved()).toEqual(['song-v2.gp', 'song.gp']);
    });

    test.each([
      ['no bar follows it', [WHOLE[0]], 0, 1, 0],
      ['less than half of the bars follow it', [right, WHOLE[0], WHOLE[1]], 1, 3, 0],
      ['silent bars hide that most others do not', [right, 'r.1', WHOLE[0], 'r.1', WHOLE[1]], 1, 3, 2],
      ['every bar follows it', [right, right, right], 3, 3, 0],
      ['one bar among played ones is silent', [right, WHOLE[0], WHOLE[1], 'r.1'], 1, 3, 1],
      ['one bar is played next to three silent ones', [right, 'r.1', 'r.1', 'r.1'], 1, 1, 3],
    ])('a part is saved and reported with the grid when %s', async (_, part, followed, compared, silent) => {
      const answer = await edit([{ track: GUITAR, from: 1, bars: part }], { direction: { code, track: GUITAR } });
      expect(await saved()).toEqual(['song-v2.gp', 'song.gp']);
      expect(count(answer)).toBe(`${code}: ${followed} of the ${compared} compared bars of 1. Guitar follow the rhythm ${grid}${leftOut(silent)}`);
    });

    test('bars sent along unchanged are not counted', async () => {
      const original = '0.6.4 r.4 r.4 r.4';
      await edit([{ track: GUITAR, from: 1, bars: [original, original, right] }], { direction: { code, track: GUITAR } });
      expect(await saved()).toHaveLength(2);
    });

    test('only the named track has to follow it', async () => {
      const edits = [
        { track: GUITAR, from: 1, bars: [WHOLE[0]] },
        { track: BASS, from: 1, bars: [written(grid, ['5.4'])] },
      ];
      await edit(edits, { direction: { code, track: BASS } });
      expect(await saved()).toHaveLength(2);
    });

    test('a track that the edit does not change is refused', async () => {
      const attempt = () => edit([{ track: GUITAR, from: 1, bars: [right] }], { direction: { code, track: BASS } });
      expect(await refusal(attempt)).toMatch(/track 2|Bass/);
    });

    test('bars of another length than the rhythm are left out of the count', async () => {
      await writeSong('3 4');
      const answer = await edit([{ track: GUITAR, from: 1, bars: ['5.6.2 5.6.4'] }], { direction: { code, track: GUITAR } });
      const line = count(answer);
      expect(await saved()).toHaveLength(2);
      expect(line.startsWith(`${code}: 0 of the 0 compared bars of 1. Guitar follow the rhythm `)).toBe(true);
      expect(line.endsWith(leftOut(1))).toBe(true);
      expect(answer).not.toMatch(/not (\w+ )?compared/i);
    });
  });

  test.each([
    ['triplets', '4 4', TRIPLETS, 'Xxx x.x ... ..x', WHOLE[0]],
    ['a 7/8 bar', '7 8', SEVEN, 'xx x. xx x', '5.6.2{d} r.8'],
  ])('%s are saved and reported as such', async (_, signature, direction, grid, wrong) => {
    await writeSong(signature);
    const missed = await edit([{ track: GUITAR, from: 1, bars: [wrong] }], { direction });
    expect(await saved()).toHaveLength(2);
    expect(count(missed)).toBe(`${direction.code}: 0 of the 1 compared bars of 1. Guitar follow the rhythm ${grid}`);
    const followed = await edit([{ track: GUITAR, from: 1, bars: [written(grid)] }], { direction });
    expect(count(followed)).toBe(`${direction.code}: 1 of the 1 compared bars of 1. Guitar follow the rhythm ${grid}`);
  });

  test('any bar of a longer rhythm counts', async () => {
    const second = written('x... .... x... ..x.');
    await edit([{ track: GUITAR, from: 1, bars: [second, second] }], { direction: LONG });
    expect(await saved()).toHaveLength(2);
  });

  describe('from a sheet in another place', () => {
    beforeEach(async () => {
      await rm(join(folder, 'own-style.style.json'));
      await mkdir(join(folder, 'styles'));
      await writeFile(join(folder, 'styles', 'own-style.style.json'), JSON.stringify(sheet()));
    });

    test.each([
      ['file', ['styles', 'own-style.style.json']],
      ['folder', ['styles']],
    ])('a direction is found by the %s', async (_, place) => {
      const direction = { ...SYNCOPATED, sheet: join(folder, ...place) };
      await edit([{ track: GUITAR, from: 1, bars: [written('X.x. ..x. X... ...x')] }], { direction });
      expect(await saved()).toHaveLength(2);
    });

    test('a direction without a place is looked for next to the song only', async () => {
      const bars = [written('X.x. ..x. X... ...x')];
      const message = await refusal(() => edit([{ track: GUITAR, from: 1, bars }], { direction: SYNCOPATED }));
      for (const part of [folder, 'intent.direction.sheet']) expect(message).toContain(part);
    });
  });

  test('another sheet that is broken does not matter', async () => {
    await writeFile(join(folder, 'broken.style.json'), '{ "name": ');
    await edit([{ track: GUITAR, from: 1, bars: [written('X.x. ..x. X... ...x')] }], { direction: SYNCOPATED });
    expect(await saved()).toHaveLength(2);
  });

  test('a code that does not exist is refused', async () => {
    const direction = { code: 'nobody:1.1.1.1.1.1', track: GUITAR };
    expect(await refusal(() => edit([{ track: GUITAR, from: 1, bars: RIFF }], { direction }))).toContain('nobody');
  });

  const HALF = [written('x x . x'), written('x. .. .. .x')];

  describe('at another speed than its style', () => {
    test.each([
      ['half speed in both bars', '4 4', 240, SYNCOPATED, HALF],
      ['half speed in 7/8', '7 8', 240, SEVEN, [written('x. x. x. .'), written('.x .x .x .')]],
      ['half speed for straight bars of a mixed rhythm', '4 4', 240, MIXED, [written('x. .x x. ..'), written('x. .x .. ..')]],
      ['half speed for triplet bars of a mixed rhythm', '4 4', 240, MIXED, [written('x.x .x. x.. .x.'), written('x.. .x. x.x .x.')]],
      ['double speed for two bars in one', '4 4', 60, LONG, [written('X.x. ...x x... x..x')]],
      ['double speed for one bar twice', '4 4', 60, SYNCOPATED, [written('x.x...x. x......x x.x...x. x......x')]],
      ['double speed for a mixed rhythm', '4 4', 60, MIXED, [`${written('x..xx... x..x....')} ${written('xxxx.x x.xxxx')}`]],
      ['double speed in 7/8', '7 8', 60, SEVEN, [written('xxx. xxx. xxx. xx')]],
    ])('a part is saved when it follows it at %s', async (_, signature, tempo, direction, bars) => {
      await writeSong(signature, tempo);
      await edit([{ track: GUITAR, from: 1, bars }], { direction });
      expect(await saved()).toHaveLength(2);
    });

    test.each([
      ['half', 240, SYNCOPATED, 'X.x. ..x. X... ...x'],
      ['double', 60, LONG, 'X... x... .... ..x.'],
    ])('a part as written is saved and reported with the grid at %s speed', async (_, tempo, direction, bar) => {
      await writeSong('4 4', tempo);
      const converted = rhythmOfDirection(readCode([OWN], direction.code), { tempo, barLength: 3840 });
      const answer = await edit([{ track: GUITAR, from: 1, bars: [written(bar)] }], { direction });
      expect(await saved()).toHaveLength(2);
      expect(count(answer)).toBe(`${direction.code}: 0 of the 1 compared bars of 1. Guitar follow the rhythm ${converted}`);
    });

    test('a part as written is saved when no speed fits', async () => {
      await writeSong('4 4', 170);
      await edit([{ track: GUITAR, from: 1, bars: [written('X.x. ..x. X... ...x')] }], { direction: SYNCOPATED });
      expect(await saved()).toHaveLength(2);
    });

    test.each([
      ['before the tempo change', 3, [written('X.x. ..x. X... ...x'), written('X.x. ..x. X... ...x')]],
      ['at the tempo change', 5, HALF],
      ['at the tempo change after an unchanged bar', 4, ['0.6.4 r.4 r.4 r.4', ...HALF]],
      ['on both sides of the tempo change', 4, [written('X.x. ..x. X... ...x'), ...HALF]],
    ])('a part is compared at the tempo of its bars %s', async (_, from, bars) => {
      await writeSong('4 4', 120, { bar: 5, tempo: 240 });
      await edit([{ track: GUITAR, from, bars }], { direction: SYNCOPATED });
      expect(await saved()).toHaveLength(2);
    });

    test('a part may cross into double speed', async () => {
      await writeSong('4 4', 120, { bar: 5, tempo: 60 });
      const double = written('X.x. ...x x... x..x');
      await edit([{ track: GUITAR, from: 4, bars: [written('X... x... .... ..x.'), double, double] }], { direction: LONG });
      expect(await saved()).toHaveLength(2);
    });

    test('a part that keeps its speed across the tempo change is saved and reported', async () => {
      await writeSong('4 4', 120, { bar: 5, tempo: 240 });
      const bars = Array(3).fill(written('X.x. ..x. X... ...x'));
      const answer = await edit([{ track: GUITAR, from: 4, bars }], { direction: SYNCOPATED });
      expect(await saved()).toHaveLength(2);
      expect(count(answer)).toContain(`${SYNCOPATED.code}: 1 of the 3 compared bars of 1. Guitar follow the rhythm `);
    });

    test('a report across a tempo change shows every grid with its bars', async () => {
      await writeSong('4 4', 120, { bar: 5, tempo: 240 });
      const bars = Array(4).fill(WHOLE[0]);
      const answer = await edit([{ track: GUITAR, from: 3, bars }], { direction: SYNCOPATED });
      const line = count(answer);
      const direction = readCode([OWN], SYNCOPATED.code);
      expect(await saved()).toHaveLength(2);
      expect(line).toContain(`${SYNCOPATED.code}: 0 of the 4 compared bars of 1. Guitar follow the rhythm `);
      for (const [tempo, range] of [[120, '3-4'], [240, '5-6']] as const) {
        expect(line).toContain(rhythmOfDirection(direction, { tempo, barLength: 3840 }));
        expect(line).toContain(range);
      }
    });
  });

  describe('with tremolo picking', () => {
    const picked = ':4 5.6{tp 2} 5.6{tp 2} 5.6{tp 2} 5.6{tp 2}';

    test.each([
      ['as single hits', QUARTERS],
      ['as strokes', STROKES],
    ])('held notes are counted %s', async (_, direction) => {
      await edit([{ track: GUITAR, from: 1, bars: [picked] }], { direction });
      expect(await saved()).toHaveLength(2);
    });

    test('held notes that fit neither way are saved and reported', async () => {
      const answer = await edit([{ track: GUITAR, from: 1, bars: ['5.6.1{tp 3}'] }], { direction: QUARTERS });
      expect(await saved()).toHaveLength(2);
      expect(count(answer)).toBe(`${QUARTERS.code}: 0 of the 1 compared bars of 1. Guitar follow the rhythm ${OWN.rhythms[5]!.grid}`);
    });
  });

  test('new bars without any note are refused', async () => {
    const attempt = () => edit([{ track: GUITAR, from: 1, bars: ['r.1', 'r.1'] }], { direction: SYNCOPATED, expect: [] });
    expect(await refusal(attempt)).toMatch(/silent/i);
  });

  test('a drum track is refused', async () => {
    const bars = [':4 "Kick (hit)" "Kick (hit)" "Kick (hit)" "Kick (hit)"'];
    const attempt = () => edit([{ track: DRUMS, from: 1, bars }], { direction: own(5, DRUMS), expect: [] });
    expect(await refusal(attempt)).toMatch(/track 3|drums/i);
  });

  test('expectations may be left out with a direction', async () => {
    await edit([{ track: GUITAR, from: 1, bars: [written('x x x x')] }], { direction: QUARTERS, expect: [] });
    expect(await saved()).toHaveLength(2);
  });

  test('expectations are needed without a direction', async () => {
    expect(await refusal(() => edit([{ track: GUITAR, from: 1, bars: RIFF }], { expect: [] }))).toMatch(/expect/i);
  });
});

describe('being different from other versions', () => {
  beforeEach(() => edit([{ track: GUITAR, from: 1, bars: RIFF }]));

  test.each([
    ['the same part', RIFF],
    ['the same part on another root', [':8 7.6 7.6 10.6 7.6 12.6 r 10.6 7.6', ':4 (7.6 9.5) 10.6 12.6 r', ':8 7.6 r 7.6 13.6 12.6 10.6 7.6 7.6']],
    ['the same part with one other note', [RIFF[0], RIFF[1], RIFF[2]!.replace('11.6', '12.6')]],
  ])('%s is refused with the name of the file', async (_, bars) => {
    const differentFrom = [join(folder, 'song-v2.gp')];
    expect(await refusal(() => edit([{ track: GUITAR, from: 1, bars }], { differentFrom }))).toContain('song-v2.gp');
  });

  const OTHER = [':16 5.6 r r 5.6 r r 12.6 r r 5.6 r r r 6.6 r r', ':2 r 17.5', ':16 r 5.6 r 5.6 r 5.6 r 5.6 r 12.6 r 12.6 r 12.6 r 12.6'];

  test('a clearly different part is saved and its likeness reported', async () => {
    const answer = await edit([{ track: GUITAR, from: 1, bars: OTHER }], { differentFrom: [join(folder, 'song-v2.gp')] });
    expect(answer).toMatch(/song-v2\.gp.*\d+ ?%/);
    expect(await saved()).toEqual(['song-v2.gp', 'song-v3.gp', 'song.gp']);
  });

  test('only the same bars are compared', async () => {
    await edit([{ track: GUITAR, from: 4, bars: RIFF }], { differentFrom: [join(folder, 'song-v2.gp')] });
    expect(await saved()).toHaveLength(3);
  });

  test('every named version is compared', async () => {
    await edit([{ track: GUITAR, from: 1, bars: OTHER }]);
    const differentFrom = ['song-v2.gp', 'song-v3.gp'].map((name) => join(folder, name));
    expect(await refusal(() => edit([{ track: GUITAR, from: 1, bars: OTHER }], { differentFrom }))).toContain('song-v3.gp');
  });

  test.each([
    ['bars', GUITAR, '0.6.1 | 0.6.1'],
    ['track', BASS, Array(BARS).fill('0.6.1').join(' | ')],
  ])('a version without the %s is named', async (_, track, notes) => {
    const other = join(folder, 'other.gp');
    await writeFile(other, exportNotation(`\\track "Guitar" \\staff {tabs} \\ts (4 4) ${notes}`));
    const bars = ['5.4.1', '7.4.1', '8.4.1'];
    const attempt = () => edit([{ track, from: 1, bars }], { differentFrom: [other], expect: [{ ...PITCH_UP, track }] });
    expect(await refusal(attempt)).toContain('other.gp');
  });

  describe('with guitar and bass changed', () => {
    const onBass = (bars: string[]) => bars.map((bar) => bar.replaceAll('.5', '.3').replaceAll('.6', '.4'));
    const both = (guitar: string[], bass: string[]) => [
      { track: GUITAR, from: 1, bars: guitar },
      { track: BASS, from: 1, bars: onBass(bass) },
    ];
    const kicks = { track: DRUMS, from: 1, bars: [':8 "Kick (hit)" r "Kick (hit)" "Kick (hit)" r r "Kick (hit)" r'] };

    beforeEach(() => edit(both(RIFF, RIFF)));

    test.each([
      ['both are alike', both(RIFF, RIFF)],
      ['both are alike and only the drums differ', [...both(RIFF, RIFF), kicks]],
    ])('the edit is refused when %s', async (_, edits) => {
      const differentFrom = [join(folder, 'song-v3.gp')];
      expect(await refusal(() => edit(edits, { differentFrom }))).toContain('song-v3.gp');
    });

    test.each([
      ['guitar', both(OTHER, RIFF)],
      ['bass', both(RIFF, OTHER)],
    ])('the edit is saved when the %s is clearly different', async (_, edits) => {
      await edit(edits, { differentFrom: [join(folder, 'song-v3.gp')] });
      expect(await saved()).toContain('song-v4.gp');
    });
  });
});

describe('a sketch to choose from', () => {
  const basis = 'sketch_to_choose_from';

  test('is refused without a direction', async () => {
    expect(await refusal(() => edit([{ track: GUITAR, from: 1, bars: RIFF }], { basis }))).toMatch(/direction/i);
  });

  describe('with a direction', () => {
    const direction = SYNCOPATED;
    const right = written('X.x. ..x. X... ...x');

    test('may change two tracks over the same four bars', async () => {
      const edits = [
        { track: GUITAR, from: 1, bars: Array(4).fill(right) },
        { track: BASS, from: 1, bars: Array(4).fill('5.4.1') },
      ];
      await edit(edits, { basis, direction });
      expect(await saved()).toHaveLength(2);
    });

    test.each([
      ['on one track', [{ track: GUITAR, from: 1, bars: Array(5).fill(right) }]],
      [
        'on two tracks together',
        [
          { track: GUITAR, from: 1, bars: [right, right, right] },
          { track: BASS, from: 3, bars: ['5.4.1', '5.4.1', '5.4.1'] },
        ],
      ],
    ])('is refused with five bars %s', async (_, edits) => {
      expect(await refusal(() => edit(edits, { basis, direction }))).toMatch(/(4|four) bars/i);
    });
  });
});

describe('the shape of a new part', () => {
  const [A, C] = [':4 5.6 5.6 5.6 5.6', ':4 5.6 7.6 5.6 7.6'];
  const [B, D] = [':8 5.6 5.6 5.6 5.6 8.6 8.6 8.6 8.6', ':8 5.6 5.6 8.6 8.6 5.6 5.6 8.6 8.6'];
  const REPEATED = /over and over/i;
  const NEVER_RETURNS = /no bar .*(return|comes back|repeat)/i;

  const shape = (answer: string) => answer.split('\n').filter((line) => /rhythms?\b/i.test(line) && /different/i.test(line));
  const numbers = (text: string) => text.match(/\d+/g) ?? [];

  test('counts the bars, the different ones and their rhythms', async () => {
    const lines = shape(await edit([{ track: GUITAR, from: 1, bars: [A, B, C, A, D, B] }]));
    expect(lines).toHaveLength(1);
    expect(numbers(lines[0]!)).toEqual(expect.arrayContaining(['6', '4', '2']));
    expect(lines[0]).not.toMatch(REPEATED);
    expect(lines[0]).not.toMatch(NEVER_RETURNS);
  });

  test('is about the changed bars only', async () => {
    const original = '0.6.4 r.4 r.4 r.4';
    const edits = [
      { track: GUITAR, from: 1, bars: [original, original, A, B] },
      { track: GUITAR, from: 7, bars: [A, A] },
    ];
    const [line] = shape(await edit(edits));
    expect(numbers(line!)).toEqual(expect.arrayContaining(['4', '2']));
    expect(numbers(line!)).not.toContain('6');
  });

  test('bars with other chords over the same bass note are different', async () => {
    const [X, Y, Z] = [':2 (5.6 7.5) (5.6 7.5)', ':2 (5.6 8.5) (5.6 10.5)', ':2 (5.6 7.5 9.4) (5.6 12.5)'];
    const [line] = shape(await edit([{ track: GUITAR, from: 1, bars: [X, Y, Z, X, Y] }]));
    expect(numbers(line!)).toEqual(expect.arrayContaining(['5', '3']));
    expect(line).not.toMatch(REPEATED);
  });

  test('points out a bar that is repeated over and over', async () => {
    expect(await edit([{ track: GUITAR, from: 1, bars: [B, B, B, B] }])).toMatch(REPEATED);
  });

  const THEME = ':8 5.6 5.6 8.6 5.6 10.6 8.6 5.6 5.6';
  const OTHERS = [':4 r 7.6 9.6 11.6', ':2 r 17.5'];

  test('points out that no bar ever returns when bars share only their first note', async () => {
    const sameStart = ':8 5.6 6.6 9.6 12.6 13.6 10.6 7.6 8.6';
    expect(await edit([{ track: GUITAR, from: 1, bars: [THEME, OTHERS[0], sameStart, OTHERS[1]] }])).toMatch(NEVER_RETURNS);
  });

  test('a bar that comes back with another ending has returned', async () => {
    const otherEnding = ':8 5.6 5.6 8.6 5.6 10.6 8.6 12.6 13.6';
    const lines = shape(await edit([{ track: GUITAR, from: 1, bars: [THEME, OTHERS[0], otherEnding, OTHERS[1]] }]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(NEVER_RETURNS);
  });

  test('a bar that comes back in another key has returned and still counts as different', async () => {
    const fiveFretsUp = ':8 10.6 10.6 13.6 10.6 15.6 13.6 10.6 10.6';
    const lines = shape(await edit([{ track: GUITAR, from: 1, bars: [THEME, OTHERS[0], fiveFretsUp, OTHERS[1]] }]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(NEVER_RETURNS);
    expect(lines[0]).toContain('4 bars played, 4 of them different');
  });

  test('a bar that comes back in another key with another ending has returned', async () => {
    const fiveFretsUpOtherEnding = ':8 10.6 10.6 13.6 10.6 15.6 13.6 10.6 17.6';
    const lines = shape(await edit([{ track: GUITAR, from: 1, bars: [THEME, OTHERS[0], fiveFretsUpOtherEnding, OTHERS[1]] }]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(NEVER_RETURNS);
  });

  test('a bar whose notes each move by another interval has not returned', async () => {
    const unevenlyMoved = ':8 6.6 7.6 11.6 9.6 16.6 15.6 13.6 14.6';
    expect(await edit([{ track: GUITAR, from: 1, bars: [THEME, OTHERS[0], unevenlyMoved, OTHERS[1]] }])).toMatch(NEVER_RETURNS);
  });

  test('the same pitches in another rhythm have not returned', async () => {
    const oneEighthLater = ':8 r 5.6 5.6 8.6 5.6 10.6 8.6 5.6';
    expect(await edit([{ track: GUITAR, from: 1, bars: [THEME, OTHERS[0], oneEighthLater, OTHERS[1]] }])).toMatch(NEVER_RETURNS);
  });

  const SPARSE = [':4 5.6 7.6 9.6 r', ':4 8.6 10.6 3.6 r', ':4 1.6 11.6 13.6 r'];

  test('whole notes on other frets have not returned', async () => {
    expect(await edit([{ track: GUITAR, from: 1, bars: ['5.6.1', '8.6.1', '3.6.1', '10.6.1'] }])).toMatch(NEVER_RETURNS);
  });

  test('bars of three hits on other pitches have not returned', async () => {
    expect(await edit([{ track: GUITAR, from: 1, bars: SPARSE }])).toMatch(NEVER_RETURNS);
  });

  test('a bar of three hits that comes back at the same pitches has returned', async () => {
    const lines = shape(await edit([{ track: GUITAR, from: 1, bars: [SPARSE[0], SPARSE[1], SPARSE[0], SPARSE[2]] }]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(NEVER_RETURNS);
  });

  test('a bar of four hits that comes back in another key has returned', async () => {
    const [fourHits, twoFretsUp] = [':4 5.6 6.6 8.6 12.6', ':4 7.6 8.6 10.6 14.6'];
    const lines = shape(await edit([{ track: GUITAR, from: 1, bars: [fourHits, OTHERS[0], twoFretsUp, OTHERS[1]] }]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(NEVER_RETURNS);
  });

  test('is described for guitar and bass, not for drums', async () => {
    const [kicks, kick] = [':4 "Kick (hit)" "Kick (hit)" "Kick (hit)" r', '"Kick (hit)".2 r.2'];
    const edits = [
      { track: GUITAR, from: 1, bars: [A, B, A, B] },
      { track: BASS, from: 1, bars: ['5.4.1', '7.4.1', '5.4.1', '8.4.1'] },
      { track: DRUMS, from: 1, bars: [kicks, kick, kicks, kick] },
    ];
    const lines = shape(await edit(edits));
    expect(lines.map((line) => line.match(/Guitar|Bass|Drums/)?.[0])).toEqual(['Guitar', 'Bass']);
  });

  test.each([
    ['two bars', [A, B]],
    ['two played bars and silence', [A, 'r.1', B, 'r.1']],
  ])('is left out for %s', async (_, bars) => {
    expect(shape(await edit([{ track: GUITAR, from: 1, bars }]))).toEqual([]);
  });
});

describe('suggest_directions', () => {
  function codes(answer: string, styles = [OWN]): string[] {
    const words = new Set(answer.split(/[\s`"'(),;]+/).map((word) => word.replace(/[.:]+$/, '')));
    return [...words].filter((word) => {
      try {
        return readCode(styles, word);
      } catch {
        return false;
      }
    });
  }

  test('asks for a sheet when there is none', async () => {
    await rm(join(folder, 'own-style.style.json'));
    expect(await refusal(() => run('suggest_directions', { path }))).toContain('save_style_sheet');
  });

  describe('with three sources in the sheet', () => {
    const sources = ['https://example.org/lesson for rhythm 1', 'general knowledge for the turns', 'reference.gp, bars 1-8 for the forms'];

    beforeEach(() => writeFile(join(folder, 'own-style.style.json'), JSON.stringify(sheet({ sources }))));

    test('prints only those from general knowledge', async () => {
      const answer = await run('suggest_directions', { path });
      expect(sources.filter((source) => answer.includes(source))).toEqual([sources[1]]);
    });

    test('counts the others', async () => {
      expect(await run('suggest_directions', { path })).toMatch(/\b2 sources/i);
    });
  });

  test('deals from every named file and folder', async () => {
    await mkdir(join(folder, 'styles'));
    const [other, third] = [sheet({ name: 'Other' }), sheet({ name: 'Third' })];
    const file = join(folder, 'third.style.json');
    await writeFile(join(folder, 'styles', 'other.style.json'), JSON.stringify(other));
    await writeFile(file, JSON.stringify(third));
    const answer = await run('suggest_directions', { path, sheets: [join(folder, 'styles'), file], count: 2 });
    const styles = [OWN, { ...OWN, ...other, id: 'other' }, { ...OWN, ...third, id: 'third' }];
    const dealt = codes(answer, styles).map((code) => readCode(styles, code).style.id);
    expect(dealt.sort()).toEqual(['other', 'third']);
    for (const place of [join(folder, 'styles', 'other.style.json'), file]) expect(answer).toContain(place);
  });

  test('lists all sheets when there are more than directions', async () => {
    const files = ['a', 'b', 'own-style'].map((id) => `${id}.style.json`);
    for (const file of files) await writeFile(join(folder, file), JSON.stringify(sheet()));
    const answer = await run('suggest_directions', { path, count: 2 });
    expect(files.filter((file) => !answer.includes(file))).toEqual([]);
  });

  describe('with the sheet next to the song', () => {
    test.each([
      ['three by default', undefined, 3],
      ['two', 2, 2],
      ['four', 4, 4],
    ])('deals %s directions and saves nothing', async (_, count, expected) => {
      const before = await readdir(folder);
      const found = codes(await run('suggest_directions', { path, count }));
      expect(found).toHaveLength(expected);
      expect(await readdir(folder)).toEqual(before);
    });

    test.each([1, 5])('refuses to deal %i', async (count) => {
      await refusal(() => run('suggest_directions', { path, count }));
    });

    test.each([0, BARS + 1])('refuses bar %i, which is outside the song', async (bar) => {
      await refusal(() => run('suggest_directions', { path, bar }));
    });

    test.each([
      ['before', 2, '123', '4/4'],
      ['at', 3, '187', '7/8'],
      ['after', 4, '187', '7/8'],
    ])('shows tempo and time signature %s a change', async (_, bar, tempo, signature) => {
      const seven = '0.6.8 r.4 r.2';
      await writeFile(
        path,
        exportNotation(`\\tempo 123 \\track "G" \\staff {tabs} \\ts (4 4) 0.6.1 | 0.6.1 | \\tempo 187 \\ts (7 8) ${seven} | ${seven}`),
      );
      const answer = await run('suggest_directions', { path, bar });
      expect(answer).toMatch(new RegExp(`\\b${tempo}\\b`));
      expect(answer).toContain(signature);
    });

    test('every code can be used in replace_bars', async () => {
      const found = codes(await run('suggest_directions', { path, count: 4 }));
      expect(found).toHaveLength(4);
      for (const code of found) {
        const { style, choice } = readCode([OWN], code);
        const bar = style.rhythms[choice.rhythms]!.grid.split(' | ')[0]!;
        const part = choice.rhythms === 2 ? WHOLE[0] : written(bar);
        await edit([{ track: GUITAR, from: 1, bars: [part] }], { direction: { code, track: GUITAR } });
      }
      expect(await saved()).toHaveLength(5);
    });
  });
});
