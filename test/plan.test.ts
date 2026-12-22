import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { EditError } from '../src/errors.js';
import { OPERATIONS } from '../src/operations.js';
import { exportNotation } from './fixture.js';

const GUITAR = 1;
const BASS = 2;
const DRUMS = 3;
const TEXT = 'A sufficiently long description of the song for the brief.';
const PLAIN = '0.6.4 r.4 r.4 r.4';
const CHANGE = 'Doubles the rhythm of the guitar';

type Parts = { guitar?: string[]; bass?: string[]; drums?: string[] };
type Section = Record<string, unknown>;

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

const PLAN = [
  section('Verse', 2, 'Riff', 'new', 2),
  section('Chorus', 2, 'Hook', 'new', 4),
  section('Verse again', 2, 'Riff', 'repeat', 3),
  section('Last chorus', 2, 'Hook', 'variation', 5, CHANGE),
];

const LONGER_VARIATION = [
  section('Verse', 2, 'Riff', 'new', 2),
  section('Chorus', 2, 'Hook', 'new', 4),
  section('Verse again', 3, 'Riff', 'variation', 3, CHANGE),
  section('Last chorus', 2, 'Hook', 'repeat', 5),
];

const replaced = (index: number, changes: Section) => PLAN.map((s, i) => (i === index ? { ...s, ...changes } : s));
const without = (index: number, field: string) =>
  PLAN.map((s, i) => (i === index ? Object.fromEntries(Object.entries(s).filter(([key]) => key !== field)) : s));

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-plan-'));
  path = join(folder, 'song.gp');
});

afterEach(() => rm(folder, { recursive: true }));

function song(count: number, parts: Parts = {}): Uint8Array {
  const fill = (given: string[] | undefined) => [...(given ?? []), ...Array<string>(count).fill('r.1')].slice(0, count).join(' | ');
  return exportNotation(`\\tempo 120
    \\track "Guitar" \\staff {tabs} \\ts (4 4) ${fill(parts.guitar)}
    \\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick ${fill(parts.bass)}
    \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults ${fill(parts.drums)}`);
}

const writeSong = (count: number, parts: Parts = {}, file = path) => writeFile(file, song(count, parts));

async function run(name: string, input: Record<string, unknown>) {
  const operation = OPERATIONS.find((o) => o.name === name)!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse(input)));
}

const savePlan = (sections: Section[], extra: Record<string, unknown> = {}) => run('save_song_plan', { path, sections, ...extra });

const listing = async () => (await readdir(folder)).sort();

async function refusal(attempt: () => Promise<string>): Promise<string> {
  const before = await listing();
  const error = await attempt().then(
    (text) => Promise.reject(new Error(`Expected a refusal, but got: ${text}`)),
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(EditError);
  expect(await listing()).toEqual(before);
  return (error as EditError).message;
}

async function barOf(file: string, track: number, bar: number): Promise<string> {
  const text = await run('read_bars', { path: file, tracks: [track], from: bar, to: bar });
  return text.split('\n')[1]!.replace(/^\d+( \([^)]*\))?: /, '');
}

const planFile = () => join(folder, 'song.plan.json');

async function editSections(changes: Record<string, Section>) {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (value === null || typeof value !== 'object') return value;
    const entries = Object.entries(value).map(([key, inner]) => [key, visit(inner)] as const);
    const object = Object.fromEntries(entries) as Section;
    return typeof object.name === 'string' && changes[object.name] ? { ...object, ...changes[object.name] } : object;
  };
  const stored = JSON.parse(await readFile(planFile(), 'utf8'));
  await writeFile(planFile(), JSON.stringify(visit(stored)));
}

const RIFF_GUITAR = [':8 5.6 5.6 8.6 5.6 10.6 r 8.6 5.6', ':4 (5.6 7.5) 8.6 10.6 r', ':8 7.6 r 7.6 13.6 12.6 10.6 7.6 7.6', ':2 3.6 5.5'];
const RIFF_BASS = [':4 5.4 5.4 8.4 r', ':8 5.4 r 5.4 7.4 r 8.4 r 5.4', ':4 7.4 7.4 10.4 r', ':2 3.4 5.3'];
const RIFF_DRUMS = [
  ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"',
  ':8 "Kick (hit)" r "Kick (hit)" "Kick (hit)" "Snare (hit)" r "Kick (hit)" r',
  ':4 "Kick (hit)" "Kick (hit)" "Snare (hit)" r',
  ':2 "Kick (hit)" "Snare (hit)"',
];
const WRITTEN = { guitar: RIFF_GUITAR, bass: RIFF_BASS, drums: RIFF_DRUMS };

describe('save_song_plan', () => {
  beforeEach(() => writeSong(8));

  test('saves the plan next to the song and lists every section', async () => {
    const answer = await savePlan(PLAN);
    expect(await listing()).toEqual(['song.gp', 'song.plan.json']);
    expect(answer).toContain(join(folder, 'song.plan.json'));
    for (const s of PLAN) {
      for (const field of ['name', 'material', 'kind', 'plays', 'transition'] as const) expect(answer).toContain(String(s[field]));
      expect(answer).toMatch(new RegExp(`\\b${s.energy}\\b`));
    }
    for (const range of ['1-2', '3-4', '5-6', '7-8']) expect(answer).toContain(range);
  });

  test.each([
    ['Verse again', '5-6', '1-2'],
    ['Last chorus', '7-8', '3-4'],
  ])('names the bars of the original for %s', async (name, own, original) => {
    const line = (await savePlan(PLAN)).split('\n').find((text) => text.includes(name)) ?? '';
    expect(line).toContain(own);
    expect(line).toContain(original);
  });

  test('a version of the song uses the plan of the song', async () => {
    await writeSong(8, {}, join(folder, 'song-v3.gp'));
    await run('save_song_plan', { path: join(folder, 'song-v3.gp'), sections: PLAN });
    expect(await listing()).toEqual(['song-v3.gp', 'song.gp', 'song.plan.json']);
  });

  test.each<[string, Section[]]>([
    ['with half of the bars in new sections', PLAN],
    [
      'with a material that returns after another material repeated',
      [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Chorus', 2, 'Hook', 'new', 4),
        section('Chorus again', 2, 'Hook', 'repeat', 3),
        section('Verse again', 2, 'Riff', 'repeat', 5),
      ],
    ],
    [
      'with mostly new sections and one return',
      [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Chorus', 2, 'Hook', 'new', 4),
        section('Bridge', 2, 'Solo', 'new', 1),
        section('Verse again', 2, 'Riff', 'repeat', 3),
      ],
    ],
    [
      'with a material that returns only as a variation',
      [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Verse again', 2, 'Riff', 'repeat', 3),
        section('Chorus', 2, 'Hook', 'new', 4),
        section('Last verse', 2, 'Riff', 'variation', 5, CHANGE),
      ],
    ],
  ])('is saved %s', async (_, sections) => {
    await savePlan(sections);
    expect(await listing()).toContain('song.plan.json');
  });

  test('a variation may be longer than its original', async () => {
    await writeSong(9);
    await savePlan(LONGER_VARIATION);
    expect(await listing()).toContain('song.plan.json');
  });

  test('is refused with both bar counts when the sections do not add up to the song', async () => {
    const message = await refusal(() => savePlan(replaced(3, { bars: 3 })));
    expect(message).toMatch(/\b9\b/);
    expect(message).toMatch(/\b8\b/);
  });

  test.each<[string, Section[], string]>([
    ['a repeat of a material that has not appeared', replaced(2, { material: 'Ghost' }), 'Ghost'],
    ['a variation of a material that has not appeared', replaced(3, { material: 'Ghost' }), 'Ghost'],
    ['a new section with a material that appeared before', replaced(2, { kind: 'new' }), 'Verse again'],
    ['a repeat with another length than its original', replaced(2, { bars: 3 }).map((s, i) => (i === 3 ? { ...s, bars: 1 } : s)), 'Verse again'],
    ['a variation without a change', without(3, 'change'), 'Last chorus'],
  ])('is refused for %s and names it', async (_, sections, named) => {
    expect(await refusal(() => savePlan(sections))).toContain(named);
  });

  test('lists every problem at once', async () => {
    const sections = without(3, 'change').map((s, i) => (i === 2 ? { ...s, material: 'Ghost' } : s));
    const message = await refusal(() => savePlan(sections));
    expect(message).toContain('Ghost');
    expect(message).toContain('Last chorus');
  });

  const HABITS: [string, Section[]][] = [
    [
      'no material returns after another',
      [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Verse again', 2, 'Riff', 'repeat', 3),
        section('Chorus', 2, 'Hook', 'new', 4),
        section('Chorus again', 2, 'Hook', 'repeat', 5),
      ],
    ],
    [
      'only runs of the same material follow each other',
      [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Verse again', 2, 'Riff', 'repeat', 3),
        section('Verse once more', 2, 'Riff', 'repeat', 4),
        section('Chorus', 1, 'Hook', 'new', 5),
        section('Chorus again', 1, 'Hook', 'repeat', 1),
      ],
    ],
    [
      'a run of one material is followed by new materials only',
      [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Verse again', 2, 'Riff', 'repeat', 3),
        section('Verse once more', 2, 'Riff', 'repeat', 4),
        section('Chorus', 1, 'Hook', 'new', 5),
        section('Bridge', 1, 'Solo', 'new', 1),
      ],
    ],
    ['every section has the same energy', PLAN.map((s) => ({ ...s, energy: 3 }))],
  ];

  test.each(HABITS)('is refused when %s', async (_, sections) => {
    await refusal(() => savePlan(sections));
  });

  test.each(HABITS)('is saved with exceptions when %s', async (_, sections) => {
    await savePlan(sections, { exceptions: ['This song really is built like that on purpose'] });
    expect(await listing()).toContain('song.plan.json');
  });

  describe('when a plan exists', () => {
    const OTHER = replaced(0, { transition: 'Stops dead before the chorus comes in' });
    const plan = () => readFile(join(folder, 'song.plan.json'), 'utf8');

    beforeEach(() => savePlan(PLAN));

    test('the same plan may be saved again', async () => {
      const before = await plan();
      await savePlan(PLAN);
      expect(await plan()).toEqual(before);
    });

    test('another plan is refused and the existing plan is shown', async () => {
      const before = await plan();
      expect(await refusal(() => savePlan(OTHER))).toContain(String(PLAN[0]!.transition));
      expect(await plan()).toEqual(before);
    });

    test('another plan replaces it when asked to', async () => {
      await savePlan(OTHER, { replacesExisting: true });
      expect(await plan()).toContain('Stops dead before the chorus comes in');
    });
  });

  const operation = OPERATIONS.find((o) => o.name === 'save_song_plan')!;
  const many = Array.from({ length: 41 }, (_, i) => section(`Part ${i + 1}`, 1, `M${i}`, 'new', (i % 5) + 1));

  test.each<[string, Record<string, unknown>]>([
    ['one section', { sections: PLAN.slice(0, 1) }],
    ['41 sections', { sections: many }],
    ['an unknown field in a section', { sections: replaced(0, { mood: 'dark and heavy' }) }],
    ['an empty name', { sections: replaced(0, { name: '' }) }],
    ['a name of 41 characters', { sections: replaced(0, { name: 'x'.repeat(41) }) }],
    ['a section of 0 bars', { sections: replaced(0, { bars: 0 }) }],
    ['a section of 1.5 bars', { sections: replaced(0, { bars: 1.5 }) }],
    ['a material that starts with a digit', { sections: replaced(0, { material: '1Riff' }) }],
    ['a material with a dash', { sections: replaced(0, { material: 'Riff-1' }) }],
    ['a material of 13 characters', { sections: replaced(0, { material: 'R'.repeat(13) }) }],
    ['an unknown kind', { sections: replaced(0, { kind: 'chorus' }) }],
    ['energy 0', { sections: replaced(0, { energy: 0 }) }],
    ['energy 6', { sections: replaced(0, { energy: 6 }) }],
    ['a change of 9 characters', { sections: replaced(3, { change: 'x'.repeat(9) }) }],
    ['plays of 301 characters', { sections: replaced(0, { plays: 'x'.repeat(301) }) }],
    ['a transition of 9 characters', { sections: replaced(0, { transition: 'x'.repeat(9) }) }],
    ['an exception of 9 characters', { sections: PLAN, exceptions: ['x'.repeat(9)] }],
  ])('the input is rejected with %s', (_, input) => {
    expect(() => operation.schema.parse({ path, ...input })).toThrow();
  });
});

describe('inspect_score', () => {
  beforeEach(() => writeSong(8));

  test('shows the plan with the bars of each section', async () => {
    await savePlan(PLAN);
    const answer = await run('inspect_score', { path });
    for (const s of PLAN) expect(answer).toContain(String(s.name));
    for (const range of ['1-2', '3-4', '5-6', '7-8']) expect(answer).toContain(range);
  });

  test('shows the plan for a version of the song', async () => {
    await savePlan(PLAN);
    await writeSong(8, {}, join(folder, 'song-v2.gp'));
    expect(await run('inspect_score', { path: join(folder, 'song-v2.gp') })).toContain('Last chorus');
  });

  test('says that the plan does not fit a song with other bars', async () => {
    await savePlan(PLAN);
    await writeSong(6);
    expect(await run('inspect_score', { path })).toMatch(/(not|no longer) fit/i);
  });
});

describe('repeat_sections', () => {
  const repeat = (sections: number[]) => run('repeat_sections', { path, sections });

  test('is refused without a plan', async () => {
    await writeSong(8, WRITTEN);
    await refusal(() => repeat([3]));
  });

  test('is refused when the plan does not add up to the song', async () => {
    await writeSong(8, WRITTEN);
    await savePlan(PLAN);
    await writeSong(10, WRITTEN);
    await refusal(() => repeat([3]));
  });

  test.each([
    ['a section that does not exist', [5]],
    ['a new section', [1]],
  ])('is refused for %s', async (_, numbers) => {
    await writeSong(8, WRITTEN);
    await savePlan(PLAN);
    await refusal(() => repeat(numbers));
  });

  test('is refused for the same section given twice', async () => {
    await writeSong(8, WRITTEN);
    await savePlan(PLAN);
    expect(await refusal(() => repeat([3, 3]))).toMatch(/\b3\b/);
  });

  test('copies a repeat-sign bar of the original as the music it plays', async () => {
    const guitar = [RIFF_GUITAR[0]!, '\\simile simple r.1', `\\simile none ${RIFF_GUITAR[2]}`, RIFF_GUITAR[3]!];
    await writeSong(8, { ...WRITTEN, guitar });
    await savePlan(PLAN);
    await repeat([3]);
    expect(await barOf(join(folder, 'song-v2.gp'), GUITAR, 6)).toEqual(await barOf(path, GUITAR, 1));
  });

  describe('when the copy cuts a tie into a neighbouring bar', () => {
    beforeEach(async () => {
      const guitar = [...RIFF_GUITAR.slice(0, 3), ':4 7.6 0.6 0.6 3.5', ':4 3.5{t} 0.6 0.6 0.6'];
      await writeSong(8, { ...WRITTEN, guitar });
      await savePlan(PLAN);
    });

    test('is refused with the ways out', async () => {
      expect(await refusal(() => repeat([3]))).toContain('allowBrokenLinks');
    });

    test('is saved with allowBrokenLinks', async () => {
      await run('repeat_sections', { path, sections: [3], allowBrokenLinks: true });
      expect(await listing()).toContain('song-v2.gp');
    });
  });

  test('is refused when the original has no notes yet', async () => {
    await writeSong(8);
    await savePlan(PLAN);
    expect(await refusal(() => repeat([3]))).toMatch(/write it first/i);
  });

  const THREE = 'r.4 r.4 r.4';

  test.each<[string, Parts, string, string]>([
    [
      'of another length',
      { guitar: [...RIFF_GUITAR, '\\ts (3 4) 0.6.4 r.4 r.4', '\\ts (4 4) r.1'], bass: [...RIFF_BASS, THREE], drums: [...RIFF_DRUMS, THREE] },
      '4/4',
      '3/4',
    ],
    [
      'of the same length',
      {
        guitar: ['\\ts (3 4) 0.6.4 r.4 r.4', `\\ts (4 4) ${RIFF_GUITAR[1]}`, RIFF_GUITAR[2]!, RIFF_GUITAR[3]!, '\\ts (6 8) 0.6.4{d} r.4{d}', '\\ts (4 4) r.1'],
        bass: [THREE, ...RIFF_BASS.slice(1), THREE],
        drums: [THREE, ...RIFF_DRUMS.slice(1), THREE],
      },
      '3/4',
      '6/8',
    ],
  ])('is refused and names both time signatures when a copied bar has another one %s', async (_, parts, original, target) => {
    await writeSong(8, parts);
    await savePlan(PLAN);
    const message = await refusal(() => repeat([3]));
    expect(message).toContain(original);
    expect(message).toContain(target);
  });

  describe('when the original starts with a note tied from before it', () => {
    const tiedInto = (lastBeforeTarget: string) => [
      RIFF_GUITAR[0]!,
      ':4 r r r 5.3',
      ':4 5.3{t} 7.3 r r',
      RIFF_GUITAR[3]!,
      RIFF_GUITAR[0]!,
      `:4 r r r ${lastBeforeTarget}`,
    ];

    test('keeps the tie when the note before the target has the same fret', async () => {
      await writeSong(8, { guitar: tiedInto('5.3') });
      await savePlan(PLAN);
      await repeat([4]);
      expect(await barOf(join(folder, 'song-v2.gp'), GUITAR, 7)).toEqual(await barOf(path, GUITAR, 3));
    });

    test('strikes the note instead, saves the copy and names the bar, fret and string', async () => {
      await writeSong(8, { guitar: tiedInto('7.3') });
      await savePlan(PLAN);
      const answer = await repeat([4]);
      const copied = await barOf(join(folder, 'song-v2.gp'), GUITAR, 7);
      expect(copied).not.toMatch(/\{[^}]*\bt\b[^}]*\}/);
      expect(copied).toContain('5.3');
      const line = answer.split('\n').find((text) => /5\.3|fret 5\D+string 3|string 3\D+fret 5/i.test(text)) ?? answer;
      expect(line).toMatch(/\bbar 7\b|\b7\b/);
      expect(line).toMatch(/5\.3|fret 5\D+string 3|string 3\D+fret 5/i);
    });
  });

  describe('when an original that starts with a tie is copied more than once', () => {
    const TIED = /\{[^}]*\bt\b[^}]*\}/;
    const struckAt = (answer: string, bar: number) =>
      answer.split('\n').some((text) => new RegExp(`\\b${bar}\\b`).test(text) && /5\.3|fret 5\D+string 3|string 3\D+fret 5/i.test(text));

    test('decides the tie of a later target by the bar before it as already copied', async () => {
      await writeSong(8, { guitar: [RIFF_GUITAR[0]!, ':4 r r r 5.3', ':4 5.3{t} 7.3 r r', RIFF_GUITAR[3]!, RIFF_GUITAR[0]!, ':4 r r r 7.3'] });
      await savePlan(PLAN);
      const answer = await repeat([3, 4]);
      expect(await barOf(join(folder, 'song-v2.gp'), GUITAR, 7)).toEqual(await barOf(path, GUITAR, 3));
      expect(struckAt(answer, 7)).toBe(false);
    });

    test('decides the tie of each target of the same original on its own', async () => {
      const sections = [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Chorus', 2, 'Hook', 'new', 4),
        section('Verse again', 2, 'Riff', 'repeat', 3),
        section('Chorus again', 2, 'Hook', 'repeat', 5),
        section('Bridge', 2, 'Solo', 'new', 1),
        section('Last chorus', 2, 'Hook', 'repeat', 4),
      ];
      const guitar = [RIFF_GUITAR[0]!, ':4 r r r 5.3', ':4 5.3{t} 7.3 r r', RIFF_GUITAR[3]!, RIFF_GUITAR[0]!, ':4 r r r 5.3', 'r.1', 'r.1', RIFF_GUITAR[0]!, ':4 r r r 7.3'];
      await writeSong(12, { guitar });
      await savePlan(sections);
      const answer = await repeat([4, 6]);
      const copy = join(folder, 'song-v2.gp');
      expect(await barOf(copy, GUITAR, 7)).toEqual(await barOf(path, GUITAR, 3));
      expect(await barOf(copy, GUITAR, 11)).not.toMatch(TIED);
      expect(await barOf(copy, GUITAR, 11)).toContain('5.3');
      expect(struckAt(answer, 11)).toBe(true);
      expect(struckAt(answer, 7)).toBe(false);
    });
  });

  describe('when two adjacent targets are tied to each other', () => {
    const TIED = /\{[^}]*\bt\b[^}]*\}/;
    const sections = [
      section('Verse', 2, 'Riff', 'new', 2),
      section('Chorus', 2, 'Hook', 'new', 4),
      section('Verse 2', 2, 'Riff', 'repeat', 3),
      section('Chorus 2', 2, 'Hook', 'repeat', 5),
    ];

    beforeEach(async () => {
      const guitar = [RIFF_GUITAR[0]!, ':4 r r r 5.3', ':4 5.3{t} 7.3 r r', RIFF_GUITAR[3]!, RIFF_GUITAR[0]!, ':4 r r r 7.3', ':4 7.3{t} 7.3 r r', RIFF_GUITAR[3]!];
      await writeSong(8, { guitar });
      await savePlan(sections);
    });

    test('has the tie between them in the song before the copy', async () => {
      expect(await barOf(path, GUITAR, 7)).toMatch(TIED);
    });

    test('refuses to copy only the first, which would cut the tie', async () => {
      expect(await refusal(() => repeat([3]))).toContain('allowBrokenLinks');
    });

    test('copies both without allowBrokenLinks, since the border between them is not an edge', async () => {
      await repeat([3, 4]);
      const copy = join(folder, 'song-v2.gp');
      expect(await barOf(copy, GUITAR, 6)).toEqual(await barOf(path, GUITAR, 2));
      expect(await barOf(copy, GUITAR, 7)).toEqual(await barOf(path, GUITAR, 3));
    });
  });

  test('is refused for a pickup bar copied onto a bar that is not one and says to give the pickup its own section', async () => {
    await writeSong(8, { guitar: ['\\ac :4 0.6 0.6', ...RIFF_GUITAR.slice(1)], bass: ['r.2', ...RIFF_BASS.slice(1)], drums: ['r.2', ...RIFF_DRUMS.slice(1)] });
    await savePlan(PLAN);
    const message = await refusal(() => repeat([3]));
    expect(message).toMatch(/pickup/i);
    expect(message).toMatch(/own section|section of its own/i);
  });

  test('is refused for bars of another triplet feel and names it', async () => {
    await writeSong(8, { ...WRITTEN, guitar: [`\\tf triplet-8th ${RIFF_GUITAR[0]}`, `\\tf none ${RIFF_GUITAR[1]}`, ...RIFF_GUITAR.slice(2)] });
    await savePlan(PLAN);
    expect(await refusal(() => repeat([3]))).toMatch(/triplet feel/i);
  });

  describe('with the first sections written', () => {
    beforeEach(async () => {
      await writeSong(8, WRITTEN);
      await savePlan(PLAN);
    });

    test('saves a new version and leaves the song alone', async () => {
      const before = await readFile(path);
      await repeat([3, 4]);
      expect(await listing()).toEqual(['song-v2.gp', 'song.gp', 'song.plan.json']);
      expect(await readFile(path)).toEqual(before);
    });

    test('copies the bars of the original on every track', async () => {
      await repeat([3, 4]);
      const copy = join(folder, 'song-v2.gp');
      for (const track of [GUITAR, BASS, DRUMS]) {
        expect(await barOf(copy, track, 5)).not.toEqual(await barOf(path, track, 5));
        for (const [from, to] of [[1, 5], [2, 6], [3, 7], [4, 8]] as const) {
          expect(await barOf(copy, track, to)).toEqual(await barOf(path, track, from));
        }
      }
    });

    test('repeats the planned change of a variation', async () => {
      expect(await repeat([4])).toContain(CHANGE);
    });
  });

  test('copies as many bars as both sections have and names the bars still to write', async () => {
    await writeSong(9, WRITTEN);
    await savePlan(LONGER_VARIATION);
    const answer = await repeat([3]);
    const copy = join(folder, 'song-v2.gp');
    expect(answer).toMatch(/\b7\b/);
    for (const [from, to] of [[1, 5], [2, 6]] as const) expect(await barOf(copy, GUITAR, to)).toEqual(await barOf(path, GUITAR, from));
    expect(await barOf(copy, GUITAR, 7)).toEqual(await barOf(path, GUITAR, 7));
  });
});

const PITCH_UP = { measure: 'pitch', track: GUITAR, change: 'up' };
const saveBrief = () =>
  run('save_song_brief', { path, form: TEXT, feel: TEXT, roles: TEXT, harmony: TEXT, style: TEXT, replacesExisting: true });
const edit = (from: number, bars: string[]) =>
  run('replace_bars', {
    path,
    edits: [{ track: GUITAR, from, bars }],
    intent: { request: 'write a new part', basis: 'request_is_concrete', plan: TEXT, expect: [PITCH_UP] },
  });

describe('a stored plan', () => {
  beforeEach(async () => {
    await writeSong(8, { ...WRITTEN, guitar: [...RIFF_GUITAR, ...Array<string>(4).fill(PLAIN)] });
    await saveBrief();
    await savePlan(PLAN);
  });

  const WAY_OUT = (text: string) => {
    expect(text).toContain('song.plan.json');
    expect(text).toContain('save_song_plan');
    expect(text).toContain('replacesExisting');
    expect(text).not.toMatch(/unexpected error/i);
  };

  describe.each([
    ['is not JSON', '{ "sections": '],
    ['is not JSON after a byte-order mark', '\uFEFF{ "sections": '],
    ['is not a plan', '{ "hello": 1 }'],
  ])('that %s', (_, content) => {
    beforeEach(() => writeFile(planFile(), content));

    test('still lets inspect_score show the song and names the plan file', async () => {
      const answer = await run('inspect_score', { path });
      expect(answer).toContain('Guitar');
      expect(answer).toContain('Bass');
      WAY_OUT(answer);
    });

    test('still lets replace_bars save the edit and names the plan file', async () => {
      const answer = await edit(7, ['5.6.1']);
      expect(await listing()).toContain('song-v2.gp');
      WAY_OUT(answer);
    });

    test('makes repeat_sections refuse and name the plan file', async () => {
      WAY_OUT(await refusal(() => run('repeat_sections', { path, sections: [3] })));
    });

    test('is not replaced by save_song_plan unless asked to', async () => {
      await refusal(() => savePlan(PLAN));
      expect(await readFile(planFile(), 'utf8')).toBe(content);
      await savePlan(PLAN, { replacesExisting: true });
      expect(await run('inspect_score', { path })).toContain('Last chorus');
    });
  });

  test('is read after a byte-order mark', async () => {
    await writeFile(planFile(), `\uFEFF${await readFile(planFile(), 'utf8')}`);
    expect(await run('inspect_score', { path })).toContain('Last chorus');
  });

  describe.each<[string, Record<string, Section>]>([
    ['a repeat of another length than its original', { 'Verse again': { bars: 3 }, 'Last chorus': { bars: 1 } }],
    ['a repeat of a material without an earlier new section', { 'Verse again': { material: 'Ghost' } }],
  ])('edited by hand into %s', (_, changes) => {
    beforeEach(() => editSections(changes));

    test('is reported by inspect_score as not fitting', async () => {
      const answer = await run('inspect_score', { path });
      expect(answer).toMatch(/(not|no longer) fit/i);
      expect(answer).toContain('Verse again');
    });

    test('does not block replace_bars and is reported', async () => {
      const answer = await edit(7, ['5.6.1']);
      expect(await listing()).toContain('song-v2.gp');
      expect(answer).toMatch(/(not|no longer) fit/i);
    });

    test('is refused by repeat_sections with the problem named', async () => {
      expect(await refusal(() => run('repeat_sections', { path, sections: [3] }))).toContain('Verse again');
    });
  });
});

describe('replace_bars with a plan', () => {
  const PLAN_PART = 'In the song plan';

  beforeEach(async () => {
    await writeSong(8, { guitar: Array<string>(8).fill(PLAIN) });
    await saveBrief();
  });

  test('works as before without a plan', async () => {
    const answer = await edit(1, ['5.6.1']);
    expect(await listing()).toContain('song-v2.gp');
    expect(answer).not.toContain(PLAN_PART);
  });

  describe('that fits the song', () => {
    beforeEach(() => savePlan(PLAN));

    test('is refused inside a repeat and names the section', async () => {
      expect(await refusal(() => edit(5, ['5.6.1']))).toContain('Verse again');
    });

    test('shows the plan lines of every touched section', async () => {
      const answer = await edit(2, ['5.6.1', '7.6.1']);
      expect(answer).toContain(PLAN_PART);
      const part = answer.slice(answer.indexOf(PLAN_PART));
      expect(part).toContain('Verse');
      expect(part).toContain('Chorus');
      expect(await listing()).toContain('song-v2.gp');
    });

    test('names where a new material returns as a repeat and how to copy it', async () => {
      const line = (await edit(1, ['5.6.1'])).split('\n').find((text) => text.includes('Verse again')) ?? '';
      expect(line).toContain('repeat_sections');
    });

    test('names where a new material returns as a variation and warns that copying replaces its changes', async () => {
      const answer = await edit(3, ['5.6.1']);
      expect(answer).toContain('Last chorus');
      expect(answer).toMatch(/replac\w*.*chang/i);
    });

    test('lists repeats and variations of a returning material separately', async () => {
      const sections = [
        section('Verse', 2, 'Riff', 'new', 2),
        section('Chorus', 2, 'Hook', 'new', 4),
        section('Verse again', 2, 'Riff', 'repeat', 3),
        section('Last verse', 2, 'Riff', 'variation', 5, CHANGE),
      ];
      await savePlan(sections, { replacesExisting: true });
      const lines = (await edit(1, ['5.6.1'])).split('\n');
      const repeats = lines.find((text) => text.includes('Verse again') && text.includes('repeat_sections')) ?? '';
      const variations = lines.find((text) => text.includes('Last verse') && /replac\w*.*chang/i.test(text)) ?? '';
      expect(repeats).not.toBe('');
      expect(variations).not.toBe('');
      expect(repeats).not.toContain('Last verse');
      expect(variations).not.toContain('Verse again');
    });

    test('counts per track with notes how many bars of a variation still equal the original', async () => {
      const answer = await edit(7, ['5.6.1']);
      expect(answer).toMatch(/Guitar keeps 1 of 2/);
      expect(answer).not.toMatch(/(Bass|Drums) keeps/);
    });
  });

  test('counts a repeat-sign bar of the original by what it plays', async () => {
    const guitar = Array<string>(8).fill(PLAIN).map((bar, i) => (i === 3 ? '\\simile simple r.1' : i === 4 ? `\\simile none ${bar}` : bar));
    await writeSong(8, { guitar });
    await saveBrief();
    await savePlan(PLAN);
    expect(await edit(7, ['5.6.1'])).toMatch(/Guitar keeps 1 of 2/);
  });

  test('is not blocked when the plan no longer fits the song and says so', async () => {
    await savePlan(PLAN);
    await writeSong(6, { guitar: Array<string>(6).fill(PLAIN) });
    await saveBrief();
    const answer = await edit(5, ['5.6.1']);
    expect(await listing()).toContain('song-v2.gp');
    expect(answer).toMatch(/(not|no longer) fit/i);
  });
});
