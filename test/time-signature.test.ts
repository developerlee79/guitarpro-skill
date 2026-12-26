import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { EditError } from '../src/errors.js';
import { OPERATIONS } from '../src/operations.js';
import { setTimeSignatures } from '../src/time-signature.js';
import { buildSong, cells, changedCells, exportNotation } from './fixture.js';

type Change = { from: number; to?: number; numerator: number; denominator: number };

const SONG = buildSong();
const GPIF = 'Content/score.gpif';
const TAB = '\\tempo 120 \\track "Guitar" \\staff {tabs} \\ts (4 4)';
const PLACEHOLDER =
  'A rest added at the end of a bar is only a placeholder. Rewrite those bars with replace_bars so that the phrase fits the new meter.';
const TIE_LOST = 'Track 1, bar 5, beat 1, string 5: loses its tie from the previous note';
const SYNC_POINT =
  '<Automation><Type>SyncPoint</Type><Linear>false</Linear><Bar>0</Bar><Position>0</Position><Visible>true</Visible><Value><BarIndex>0</BarIndex><BarOccurrence>0</BarOccurrence><ModifiedTempo>120</ModifiedTempo><OriginalTempo>120</OriginalTempo><FrameOffset>0</FrameOffset></Value></Automation>';

const to = (numerator: number, denominator: number, from: number, last?: number): Change => ({
  from,
  ...(last === undefined ? {} : { to: last }),
  numerator,
  denominator,
});
const CUT = { cutNotes: true };

const gpifOf = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)[GPIF]!);
const withGpif = (bytes: Uint8Array, change: (gpif: string) => string) => {
  const files = unzipSync(bytes);
  const gpif = strFromU8(files[GPIF]!);
  const changed = change(gpif);
  expect(changed).not.toEqual(gpif);
  return zipSync({ ...files, [GPIF]: strToU8(changed) });
};

const cell = (bytes: Uint8Array, track: number, bar: number) =>
  (cells(bytes).get(`track ${track} staff 1 bar ${bar}`) ?? 'missing').replace(/\{dy \w+\}/g, '');
const keys = (tracks: number[], bars: number[]) => tracks.flatMap((track) => bars.map((bar) => `track ${track} staff 1 bar ${bar}`));
const masterBars = (bytes: Uint8Array) => gpifOf(bytes).match(/<MasterBar>[\s\S]*?<\/MasterBar>/g) ?? [];
const withoutMeter = (masterBar: string) =>
  masterBar.replace(/<Time>[^<]*<\/Time>/, '').replace(/<XProperties>[\s\S]*?<\/XProperties>/, '').replace(/<Bars>[^<]*<\/Bars>/, '');
const after = (lines: readonly string[], heading: string) => lines.slice(lines.indexOf(heading) + 1);

function failure(attempt: () => unknown): EditError {
  try {
    attempt();
  } catch (error) {
    expect(error).toBeInstanceOf(EditError);
    return error as EditError;
  }
  throw new Error('Expected a refusal');
}

let folder: string;
let path: string;
const version = () => join(folder, 'song-v2.gp');

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-time-signature-'));
  path = join(folder, 'song.gp');
  await writeFile(path, SONG);
});

afterEach(() => rm(folder, { recursive: true }));

async function run(name: string, input: Record<string, unknown>) {
  const operation = OPERATIONS.find((o) => o.name === name)!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse(input)));
}

async function signatures(bytes: Uint8Array): Promise<string> {
  const file = join(folder, 'loaded.gp');
  await writeFile(file, bytes);
  const answer = await run('inspect_score', { path: file });
  await rm(file);
  return answer.split('\n').find((line) => line.startsWith('Time signature by bar:')) ?? '';
}

describe('setTimeSignatures', () => {
  describe('signatures', () => {
    test('gives the requested bars their signature and keeps the others', async () => {
      const { bytes } = setTimeSignatures(SONG, [to(7, 8, 1, 3)], CUT);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 7/8; 4 4/4; 6 3/4; 7 4/4');
    });

    test('takes a change without "to" as one bar', async () => {
      const { bytes } = setTimeSignatures(SONG, [to(4, 4, 6)]);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 4/4');
    });

    test('sets several ranges with different signatures in one call', async () => {
      const { bytes } = setTimeSignatures(SONG, [to(5, 4, 1, 2), to(4, 4, 6, 7), to(2, 2, 4)]);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 5/4; 3 4/4; 4 2/2; 5 4/4');
    });

    test('leaves a bar that already has the signature untouched and reports it', () => {
      const { bytes, summary } = setTimeSignatures(SONG, [to(5, 4, 1, 2), to(4, 4, 6, 7), to(2, 2, 4)]);
      expect(changedCells(SONG, bytes).sort()).toEqual(keys([1, 2, 3], [1, 2, 6]).sort());
      expect(summary).toContain('Bars 7 already had the requested time signature and were left as they are.');
    });

    test('counts 4/4 to 2/2 as a change without rewriting the bar', async () => {
      const { bytes, summary } = setTimeSignatures(SONG, [to(2, 2, 4)]);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 4/4; 4 2/2; 5 4/4; 6 3/4; 7 4/4');
      expect(changedCells(SONG, bytes)).toEqual([]);
      expect(summary).toEqual([]);
    });

    test('does not rewrite a bar that goes from 4/4 to 8/8', () => {
      const { bytes } = setTimeSignatures(SONG, [to(8, 8, 1, 3)]);
      expect(changedCells(SONG, bytes)).toEqual([]);
    });

    test('keeps every other zip entry byte-identical', () => {
      const [before, changed] = [unzipSync(SONG), unzipSync(setTimeSignatures(SONG, [to(7, 8, 1, 3), to(4, 4, 6)], CUT).bytes)];
      const others = Object.keys(before).filter((name) => name !== GPIF);
      expect(Object.keys(changed).sort()).toEqual(Object.keys(before).sort());
      expect(others.length).toBeGreaterThan(1);
      for (const name of others) expect(changed[name]).toEqual(before[name]);
      expect(changed[GPIF]).not.toEqual(before[GPIF]);
    });

    test('removes custom beaming from a changed bar only', () => {
      const song = exportNotation(`${TAB} \\beaming (8 3 3 2) :8 0.6 0.6 0.6 0.6 0.6 0.6 0.6 0.6 | 0.6.1 | 0.6.1`);
      const [before, changed] = [masterBars(song), masterBars(setTimeSignatures(song, [to(5, 4, 2)]).bytes)];
      expect(before.map((bar) => bar.includes('<XProperties>'))).toEqual([true, true, true]);
      expect(changed.map((bar) => bar.includes('<XProperties>'))).toEqual([true, false, true]);
      expect(changed[0]).toEqual(before[0]);
      expect(changed[2]).toEqual(before[2]);
    });

    test('leaves repeats, sections, double bars, alternate endings and tempo changes alone', async () => {
      const song = exportNotation(
        `${TAB} \\ro \\section "Verse" 0.6.1 | \\ae 1 \\rc 2 0.6.1 | \\ae 2 \\db 0.6.1 | \\tempo 90 \\section "End" 0.6.1`,
      );
      const { bytes } = setTimeSignatures(song, [to(5, 4, 1, 4)]);
      const tempos = (gpif: string) => gpif.match(/<Automation><Type>Tempo<\/Type>[\s\S]*?<\/Automation>/g);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 5/4');
      expect(masterBars(bytes).map(withoutMeter)).toEqual(masterBars(song).map(withoutMeter));
      expect(masterBars(song).join('')).toMatch(/<Repeat [\s\S]*<AlternateEndings>[\s\S]*<DoubleBar\/>[\s\S]*<Section>/);
      expect(tempos(gpifOf(bytes))).toEqual(tempos(gpifOf(song)));
    });
  });

  describe('a longer bar', () => {
    test('keeps the notes and appends a rest on every track', () => {
      const { bytes, summary } = setTimeSignatures(SONG, [to(4, 4, 6)]);
      expect(cell(bytes, 1, 6)).toBe('0.6.4 0.6.4 0.6.4 r.4');
      expect(cell(bytes, 2, 6)).toBe('0.4.4 0.4.4 0.4.4 r.4');
      expect(cell(bytes, 3, 6)).toBe('r.4 r.4 r.4 r.4');
      expect(changedCells(SONG, bytes).sort()).toEqual(keys([1, 2, 3], [6]).sort());
      expect(summary).toEqual([
        'Track 1 Guitar: rests added at the end of bars 6',
        'Track 2 Bass: rests added at the end of bars 6',
        'Track 3 Drums: rests added at the end of bars 6',
        PLACEHOLDER,
      ]);
    });

    test('appends a quarter rest to bars that go from 4/4 to 5/4', () => {
      const { bytes } = setTimeSignatures(SONG, [to(5, 4, 1, 2)]);
      for (const track of [1, 2, 3]) for (const bar of [1, 2]) expect(cell(bytes, track, bar)).toBe(`${cell(SONG, track, bar)} r.4`);
    });

    test('fills with the longest rests first', () => {
      const { bytes } = setTimeSignatures(SONG, [to(15, 8, 7)]);
      expect(cell(bytes, 1, 7)).toBe('(0.6 0.5 0.4).1 r.2 r.4 r.8');
      expect(cell(bytes, 2, 7)).toBe('0.4.1 r.2 r.4 r.8');
    });
  });

  describe('a shorter bar with only rests past the new end', () => {
    const song = exportNotation(`${TAB} :4 0.6 r r r | r.1 | 0.6.1`);

    test('drops the rests that start at or after the new end', () => {
      const { bytes } = setTimeSignatures(song, [to(3, 4, 1)]);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 r.4 r.4');
    });

    test.each([
      ['3/4', 3, 4, 'r.2 r.4'],
      ['7/8', 7, 8, 'r.2 r.4 r.8'],
    ])('replaces a whole rest by rests up to the new end of %s', (_, numerator, denominator, rests) => {
      const { bytes } = setTimeSignatures(song, [to(numerator, denominator, 2)]);
      expect(cell(bytes, 1, 2)).toBe(rests);
    });

    test('is reported as rests removed, and no note is listed as removed', () => {
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 1, 2)]);
      expect(summary[0]).toBe('Track 1 Guitar: rests past the new end removed in bars 1-2');
      expect(summary).not.toContain('Notes that were removed:');
      expect(changedCells(song, bytes).sort()).toEqual(keys([1], [1, 2]));
    });
  });

  describe('a shorter bar with notes past the new end', () => {
    test('is refused without cutNotes and lists every note', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(7, 8, 1, 3)]));
      expect(error.code).toBe('notes-past-bar-end');
      expect(error.message).toContain('do not fit into the shorter bars');
      expect(error.message).toContain('cutNotes');
      expect(error.problems).toHaveLength(9);
      expect(error.problems).toEqual(
        expect.arrayContaining([
          'Track 1, bar 1, beat 8: starts at or after the new end of the bar',
          'Track 1, bar 3, beat 4: rings past the new end of the bar',
          'Track 3, bar 1, beat 4: rings past the new end of the bar',
        ]),
      );
      expect(error.message.split('\n').slice(1)).toEqual(error.problems.map((problem) => `- ${problem}`));
    });

    test('refuses the whole call, also for a range that would fit', () => {
      expect(failure(() => setTimeSignatures(SONG, [to(4, 4, 6), to(7, 8, 1, 3)])).code).toBe('notes-past-bar-end');
    });

    test('loses those notes with cutNotes and is filled up with rests', () => {
      const { bytes } = setTimeSignatures(SONG, [to(7, 8, 1, 3)], CUT);
      expect(cell(bytes, 1, 1)).toBe(cell(SONG, 1, 1).replace(/ 3\.6\{pm\}\.8$/, ''));
      expect(cell(bytes, 1, 3)).toBe('0.6.4 0.6.4 0.6.4 r.8');
      expect(cell(bytes, 3, 1)).toBe('"Kick (hit)"@1.4 "Snare (hit) 2"@1.4 "Kick (hit)"@1.4 r.8');
    });

    test('changes only the cut bars with cutNotes and lists the removed notes', () => {
      const refused = failure(() => setTimeSignatures(SONG, [to(7, 8, 1, 3)]));
      const { bytes, summary } = setTimeSignatures(SONG, [to(7, 8, 1, 3)], CUT);
      expect(changedCells(SONG, bytes).sort()).toEqual(keys([1, 2, 3], [1, 2, 3]).sort());
      expect(summary.slice(0, 3)).toEqual([
        'Track 1 Guitar: notes removed in bars 1-3',
        'Track 2 Bass: notes removed in bars 1-3',
        'Track 3 Drums: notes removed in bars 1-3',
      ]);
      expect(summary[3]).toBe('Notes that were removed:');
      expect(summary.slice(4, 13)).toEqual(refused.problems);
    });

    test('names a tuplet group that the new end splits', () => {
      const song = exportNotation(`${TAB} 0.6.4 0.6.4 0.6.8{tu 3} 0.6.8{tu 3} 0.6.8{tu 3} 0.6.4 | 0.6.1`);
      const error = failure(() => setTimeSignatures(song, [to(5, 8, 1)]));
      expect(error.code).toBe('notes-past-bar-end');
      expect(error.problems).toContain('Track 1, bar 1, beat 3: belongs to a group of notes that the new end of the bar splits');
      expect(error.problems).toContain('Track 1, bar 1, beat 6: starts at or after the new end of the bar');
    });

    test('removes a split tuplet group as a whole with cutNotes', () => {
      const song = exportNotation(`${TAB} 0.6.4 0.6.4 0.6.8{tu 3} 0.6.8{tu 3} 0.6.8{tu 3} 0.6.4 | 0.6.1`);
      const { bytes } = setTimeSignatures(song, [to(5, 8, 1)], CUT);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 0.6.4 r.8');
    });

    test('removes a grace note directly before a removed beat', () => {
      const song = exportNotation(`${TAB} :4 0.6 0.6 0.6 3.6{gr} 0.6 | 0.6.1`);
      const { bytes } = setTimeSignatures(song, [to(3, 4, 1)], CUT);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 0.6.4 0.6.4');
    });
  });

  describe('an incomplete bar', () => {
    const song = exportNotation(`${TAB} 0.6.4 0.6.4 0.6.8{tu 3} | 0.6.1`);

    test.each<[string, Change, { cutNotes?: boolean }]>([
      ['gets longer', to(5, 4, 1), {}],
      ['gets longer with cutNotes', to(5, 4, 1), CUT],
      ['gets shorter', to(3, 4, 1), {}],
      ['gets shorter with cutNotes', to(3, 4, 1), CUT],
    ])('is refused when it %s', (_, change, options) => {
      const error = failure(() => setTimeSignatures(song, [change], options));
      expect(error.code).toBe('wrong-bar-length');
      expect(error.message).toContain('These bars are incomplete');
      expect(error.message).toContain('replace_bars');
      expect(error.problems).toEqual(['Track 1, bar 1: the notes last 2.333 quarter notes']);
    });

    test('is named with its voice in a second voice', () => {
      const voices = exportNotation(`${TAB} \\voice :4 0.6 0.6 0.6 0.6 \\voice 0.1.4 0.1.8{tu 3} | 0.6.1`);
      const error = failure(() => setTimeSignatures(voices, [to(5, 4, 1)]));
      expect(error.code).toBe('wrong-bar-length');
      expect(error.problems).toEqual(['Track 1, bar 1, voice 2: the notes last 1.333 quarter notes']);
    });

    test('is not a reason to refuse in a pickup bar', async () => {
      const pickup = exportNotation(`${TAB} \\ac 0.6.4 0.6.8{tu 3} | 0.6.1`);
      const { bytes } = setTimeSignatures(pickup, [to(5, 4, 1)]);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 5/4; 2 4/4');
      expect(changedCells(pickup, bytes)).toEqual([]);
    });

    test('that is only too short is padded', () => {
      const short = exportNotation(`${TAB} 0.6.4 0.6.4 | 0.6.1`);
      const { bytes } = setTimeSignatures(short, [to(5, 4, 1)]);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 0.6.4 r.2 r.4');
    });
  });

  describe('empty bars and voices', () => {
    test.each([
      ['longer', 5, 4],
      ['shorter', 3, 4],
    ])('an empty bar stays empty when it gets %s', (_, numerator, denominator) => {
      const song = exportNotation(`${TAB} 0.6.1 | | 0.6.1`);
      const { bytes } = setTimeSignatures(song, [to(numerator, denominator, 2)]);
      expect(cell(song, 1, 2)).toBe('');
      expect(cell(bytes, 1, 2)).toBe('');
      expect(changedCells(song, bytes)).toEqual([]);
    });

    const voices = exportNotation(`${TAB} \\voice :4 0.6 0.6 0.6 0.6 \\voice :2 0.1 0.1 | 0.6.1`);

    test('a second voice is padded like the first', () => {
      const { bytes } = setTimeSignatures(voices, [to(5, 4, 1)]);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 0.6.4 0.6.4 0.6.4 r.4 / 0.1.2 0.1.2 r.4');
    });

    test('a second voice is named in the refusal', () => {
      const error = failure(() => setTimeSignatures(voices, [to(3, 4, 1)]));
      expect(error.problems).toEqual(
        expect.arrayContaining([
          'Track 1, bar 1, beat 4: starts at or after the new end of the bar',
          'Track 1, bar 1, voice 2, beat 2: rings past the new end of the bar',
        ]),
      );
    });

    test('a second voice is cut like the first', () => {
      const { bytes } = setTimeSignatures(voices, [to(3, 4, 1)], CUT);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 0.6.4 0.6.4 / 0.1.2 r.4');
    });

    test('an empty voice stays empty', () => {
      const { bytes } = setTimeSignatures(voices, [to(5, 4, 2)]);
      expect(cell(voices, 1, 2)).toBe(' / 0.6.1');
      expect(cell(bytes, 1, 2)).toBe(' / 0.6.1 r.4');
    });
  });

  describe('special bars', () => {
    const PICKUP = 'Bars 1 are pickup bars, which may be shorter than their time signature, so no rests were added.';

    test('a pickup bar gets the signature without rests', async () => {
      const song = exportNotation(`${TAB} \\ac 0.6.4 | 0.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(5, 4, 1)]);
      expect(await signatures(bytes)).toBe('Time signature by bar: 1 5/4; 2 4/4');
      expect(changedCells(song, bytes)).toEqual([]);
      expect(summary).toEqual([PICKUP]);
    });

    test('a pickup bar that is too long is refused without cutNotes', () => {
      const song = exportNotation(`${TAB} \\ac :2 0.6 0.6 | 0.6.1`);
      expect(failure(() => setTimeSignatures(song, [to(3, 4, 1)])).code).toBe('notes-past-bar-end');
    });

    test('a pickup bar that is too long is cut without filling rests', () => {
      const song = exportNotation(`${TAB} \\ac :2 0.6 0.6 | 0.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 1)], CUT);
      expect(cell(bytes, 1, 1)).toBe('0.6.2');
      expect(summary).toContain(PICKUP);
      expect(summary).not.toContain(PLACEHOLDER);
    });

    test('an irregular pickup bar that is too long is refused without cutNotes', () => {
      const song = exportNotation(`${TAB} \\ac 0.6.4 0.6.4 0.6.8{tu 3} 0.6.4 | 0.6.1`);
      const error = failure(() => setTimeSignatures(song, [to(3, 4, 1)]));
      expect(error.code).toBe('notes-past-bar-end');
      expect(error.problems).toEqual(['Track 1, bar 1, beat 4: rings past the new end of the bar']);
    });

    test('an irregular pickup bar that is too long is cut without filling rests', () => {
      const song = exportNotation(`${TAB} \\ac 0.6.4 0.6.4 0.6.8{tu 3} 0.6.4 | 0.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 1)], CUT);
      expect(cell(bytes, 1, 1)).toBe(cell(song, 1, 1).replace(/ 0\.6\.4$/, ''));
      expect(cell(bytes, 1, 1)).toMatch(/^0\.6\.4 0\.6\.4 0\.6\.8\{tu[^}]*\}$/);
      expect(summary[0]).toBe('Track 1 Guitar: notes removed in bars 1');
      expect(summary).toContain(PICKUP);
      expect(summary).not.toContain(PLACEHOLDER);
    });

    test('a free-time bar gets the signature and keeps its notes', async () => {
      const song = exportNotation(`${TAB} \\ft :4 0.6 0.6 0.6 0.6 | 0.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 1)]);
      expect((await signatures(bytes)).startsWith('Time signature by bar: 1 3/4')).toBe(true);
      expect(changedCells(song, bytes)).toEqual([]);
      expect(summary).toEqual(['Bars 1 are in free time, so their notes were left as they are.']);
    });

    test('a tempo change inside a bar keeps its fraction of the bar and is reported', () => {
      const song = exportNotation(`${TAB} :2 0.6 0.6{tempo 90} | 0.6.1`);
      const positions = (bytes: Uint8Array) =>
        (gpifOf(bytes).match(/<Automation><Type>Tempo<\/Type>[\s\S]*?<\/Automation>/g) ?? []).map(
          (tempo) => tempo.match(/<Bar>\d+<\/Bar>\s*<Position>[^<]*<\/Position>/)?.[0],
        );
      const { bytes, summary } = setTimeSignatures(song, [to(6, 4, 1)]);
      expect(positions(song)).toHaveLength(2);
      expect(positions(bytes)).toEqual(positions(song));
      expect(cell(bytes, 1, 1)).toBe('0.6.2 0.6.2 r.2');
      expect(summary).toContain('Bars 1 have a tempo change inside the bar. It stays at the same fraction of the bar, so check where it falls now.');
    });

    describe('with a repeat sign', () => {
      const song = exportNotation(`${TAB} 0.6.1 | \\simile simple r.1 | \\simile none 0.6.1 | 0.6.1`);

      test.each([
        ['the changed bar is a repeat sign', 2],
        ['a repeat sign repeats the changed bar', 1],
      ])('is refused when %s', (_, bar) => {
        const error = failure(() => setTimeSignatures(song, [to(5, 4, bar)], CUT));
        expect(error.code).toBe('invalid-target');
        expect(error.message).toContain('repeat signs');
        expect(error.problems).toEqual(['Track 1 Guitar, bar 2']);
      });

      test('is saved when the changed bar has nothing to do with it', () => {
        const { bytes } = setTimeSignatures(song, [to(5, 4, 4)]);
        expect(cell(bytes, 1, 4)).toBe('0.6.1 r.4');
      });
    });

    describe('with a fermata', () => {
      const fermatas = (bytes: Uint8Array) => gpifOf(bytes).match(/<Fermata>[\s\S]*?<\/Fermata>/g) ?? [];
      const onTheLastQuarter = exportNotation(`${TAB} 0.6.4 0.6.4 0.6.4 0.6.4{fermata (medium 1)} | 0.6.1`);
      const onTheSecondQuarter = exportNotation(`${TAB} 0.6.4 0.6.4{fermata (medium 1)} 0.6.4 r.4 | 0.6.1`);

      test.each([
        ['without cutNotes', {}],
        ['with cutNotes', CUT],
      ])('at or past the new end is refused %s', (_, options) => {
        const error = failure(() => setTimeSignatures(onTheLastQuarter, [to(3, 4, 1)], options));
        expect(error.code).toBe('invalid-target');
        expect(error.message).toContain('fermata at or past their new end');
        expect(error.problems).toEqual(['bar 1']);
      });

      test('before the new end stays', () => {
        const { bytes } = setTimeSignatures(onTheSecondQuarter, [to(3, 4, 1)]);
        expect(fermatas(onTheSecondQuarter)).toHaveLength(1);
        expect(fermatas(bytes)).toEqual(fermatas(onTheSecondQuarter));
        expect(cell(bytes, 1, 1)).toBe(cell(onTheSecondQuarter, 1, 1).replace(/ r\.4$/, ''));
      });

      test('in a bar that gets longer stays', () => {
        const { bytes } = setTimeSignatures(onTheLastQuarter, [to(5, 4, 1)]);
        expect(fermatas(onTheLastQuarter)).toHaveLength(1);
        expect(fermatas(bytes)).toEqual(fermatas(onTheLastQuarter));
      });
    });

    describe('with a sound change of a track', () => {
      const AUTOMATIONS = /<Track id="0">[\s\S]*?<Automations>[\s\S]*?<\/Automations>/;
      const at = (position: string) =>
        withGpif(exportNotation(`${TAB} 0.6.1 | 0.6.1`), (gpif) =>
          gpif.replace(AUTOMATIONS, (track) =>
            track.replace(
              '</Automations>',
              `<Automation><Type>Sound</Type><Linear>false</Linear><Bar>0</Bar><Position>${position}</Position><Visible>true</Visible><Value><![CDATA[Midi/25;Later;Factory]]></Value></Automation></Automations>`,
            ),
          ),
        );
      const INSIDE =
        'Bars 1 have a volume, balance or sound change of a track inside the bar. It stays at the same fraction of the bar, so check where it falls now.';

      test('inside the bar keeps its fraction of the bar and is reported', () => {
        const song = at('0.5');
        const { bytes, summary } = setTimeSignatures(song, [to(5, 4, 1)]);
        expect(gpifOf(bytes).match(AUTOMATIONS)?.[0].match(/<Automations>[\s\S]*$/)?.[0]).toBe(
          gpifOf(song).match(AUTOMATIONS)?.[0].match(/<Automations>[\s\S]*$/)?.[0],
        );
        expect(summary).toEqual(['Track 1 Guitar: rests added at the end of bars 1', INSIDE, PLACEHOLDER]);
      });

      test('at the start of the bar is not reported', () => {
        const { summary } = setTimeSignatures(at('0'), [to(5, 4, 1)]);
        expect(summary).toEqual(['Track 1 Guitar: rests added at the end of bars 1', PLACEHOLDER]);
      });
    });

    test.each(['h', 'sl'])('a drum bar with {%s} that has to be rewritten is refused', (kind) => {
      const song = exportNotation(
        `\\tempo 120 \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults \\ts (4 4) :2 "Kick (hit)"{${kind}} "Kick (hit)" | "Kick (hit)".1`,
      );
      const error = failure(() => setTimeSignatures(song, [to(5, 4, 1)], CUT));
      expect(error.code).toBe('invalid-target');
      expect(error.message).toContain('drum bars contain a tie, hammer-on or slide');
      expect(error.problems).toEqual(['Track 1, bar 1']);
    });

    describe('with a tie in a drum bar', () => {
      const song = exportNotation(
        `\\tempo 120 \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults \\ts (4 4) :2 "Kick (hit)" "Kick (hit)"{t} | "Kick (hit)".1`,
      );

      test.each([
        ['without cutNotes', {}],
        ['with cutNotes', CUT],
      ])('is refused %s when the bar has to be rewritten', (_, options) => {
        const error = failure(() => setTimeSignatures(song, [to(5, 4, 1)], options));
        expect(error.code).toBe('invalid-target');
        expect(error.message).toContain('drum bars contain a tie, hammer-on or slide');
        expect(error.problems).toEqual(['Track 1, bar 1']);
      });

      test('is refused before the notes past the end are looked at', () => {
        expect(failure(() => setTimeSignatures(song, [to(3, 4, 1)])).code).toBe('invalid-target');
      });

      test('is saved when the bar already has the new length', () => {
        const { bytes } = setTimeSignatures(song, [to(2, 2, 1)]);
        expect(changedCells(song, bytes)).toEqual([]);
      });
    });

    test('a song synchronised with a recording is refused with cutNotes too', () => {
      const synced = withGpif(SONG, (gpif) => {
        const automations = gpif.indexOf('<Automations>', gpif.indexOf('<MasterTrack>')) + '<Automations>'.length;
        return `${gpif.slice(0, automations)}${SYNC_POINT}${gpif.slice(automations)}`;
      });
      expect(failure(() => setTimeSignatures(synced, [to(7, 8, 1, 3)], CUT)).code).toBe('unsupported-file');
    });

    test('a song synchronised with a recording is refused', () => {
      const synced = withGpif(SONG, (gpif) => {
        const automations = gpif.indexOf('<Automations>', gpif.indexOf('<MasterTrack>')) + '<Automations>'.length;
        return `${gpif.slice(0, automations)}${SYNC_POINT}${gpif.slice(automations)}`;
      });
      const error = failure(() => setTimeSignatures(synced, [to(4, 4, 6)]));
      expect(error.code).toBe('unsupported-file');
      expect(error.message).toContain('synchronised with an audio recording');
      expect(error.problems).toEqual([]);
    });
  });

  describe('a track without strings', () => {
    const song = withGpif(
      exportNotation(
        `\\tempo 120 \\track "Piano" \\staff {score} \\tuning piano \\ts (4 4) C4.1 | C4.2 r.2 | | C4.1
         \\track "Guitar" \\staff {tabs} 0.6.1 | 0.6.2 r.2 | 0.6.1 | 0.6.1`,
      ),
      (gpif) => gpif.replace(/<Property name="Tuning">[\s\S]*?<\/Property>/, ''),
    );
    const LEFT = (bars: string) =>
      `Track 1 Piano has no strings and was left as it is. Bars ${bars} do not have the length of their new time signature. Correct them in Guitar Pro.`;

    test.each([
      ['without cutNotes', {}],
      ['with cutNotes', CUT],
    ])('is a reason to refuse %s when a note lies past the new end', (_, options) => {
      const error = failure(() => setTimeSignatures(song, [to(3, 4, 1)], options));
      expect(error.code).toBe('invalid-target');
      expect(error.message).toContain('tracks without strings');
      expect(error.problems).toEqual(['Track 1, bar 1, beat 1: rings past the new end of the bar']);
    });

    test('is never rewritten and its bars that no longer fit are named', () => {
      const { bytes, summary } = setTimeSignatures(song, [to(5, 4, 1, 3)]);
      expect(changedCells(song, bytes).sort()).toEqual(keys([2], [1, 2, 3]));
      expect(summary).toEqual([LEFT('1-2'), 'Track 2 Guitar: rests added at the end of bars 1-3', PLACEHOLDER]);
    });

    test('is named for a bar whose rest crosses the new end', () => {
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 2, 3)], CUT);
      expect(changedCells(song, bytes).sort()).toEqual(keys([2], [2, 3]));
      expect(summary).toContain(LEFT('2'));
    });

    test('is left as it is with an incomplete bar that gets longer', () => {
      const incomplete = withGpif(
        exportNotation('\\tempo 120 \\track "Piano" \\staff {score} \\tuning piano \\ts (4 4) C4.4 C4.4 C4.8{tu 3} | C4.1'),
        (gpif) => gpif.replace(/<Property name="Tuning">[\s\S]*?<\/Property>/, ''),
      );
      const { bytes, summary } = setTimeSignatures(incomplete, [to(5, 4, 1)], CUT);
      expect(changedCells(incomplete, bytes)).toEqual([]);
      expect(summary).toEqual([LEFT('1')]);
    });

    test('is not named when its bars still fit', () => {
      const { summary } = setTimeSignatures(song, [to(2, 2, 1, 4)]);
      expect(summary).toEqual([]);
    });
  });

  describe('ties and slides', () => {
    test('a tie over the bar line that rests would break is refused without cutNotes', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(5, 4, 4)]));
      expect(error.code).toBe('broken-links');
      expect(error.message).toContain('would be cut');
      expect(error.message).toContain('cutNotes');
      expect(error.problems).toContain(TIE_LOST);
    });

    test('a broken tie is saved with cutNotes and listed', () => {
      const { bytes, summary } = setTimeSignatures(SONG, [to(5, 4, 4)], CUT);
      expect(cell(bytes, 1, 4)).toBe('7.6.4 0.6.4 0.6.4 3.5.4 r.4');
      expect(after(summary, 'Connections that changed:')[0]).toBe(TIE_LOST);
    });

    test('a note tied to a removed note becomes a struck note in a rewritten bar', () => {
      const { bytes } = setTimeSignatures(SONG, [to(3, 4, 4, 5)], CUT);
      expect(cell(bytes, 1, 4)).toBe('7.6.4 0.6.4 0.6.4');
      expect(cell(bytes, 1, 5)).toBe('3.5.4 0.6.4 0.6.4');
    });

    test('a tie from a removed note into a bar outside the range is refused with cutNotes', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(3, 4, 4)], CUT));
      expect(error.code).toBe('broken-links');
      expect(error.message).toContain('tied to a note that would be removed');
      expect(error.message).toContain('cutNotes does not allow this');
      expect(error.problems).toEqual(['Track 1, bar 5, beat 1, string 5']);
    });

    test('notes past the end are reported before the tie into the next bar', () => {
      expect(failure(() => setTimeSignatures(SONG, [to(3, 4, 4)])).code).toBe('notes-past-bar-end');
    });

    test('a slide whose target moves behind new rests is refused without cutNotes', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(5, 4, 3)]));
      expect(error.code).toBe('broken-links');
      expect(error.problems).toEqual(['Track 1, bar 3, beat 4, string 6: loses its slide to the next note']);
    });
  });

  describe('hammer-ons and slides', () => {
    const LOSES = { h: 'loses its hammer-on or pull-off to the next note', sl: 'loses its slide to the next note' };
    const KINDS = ['h', 'sl'] as const;

    test.each(KINDS)('a note with {%s} separated from the next note by new rests is refused without cutNotes', (kind) => {
      const song = exportNotation(`${TAB} 0.6.4 0.6.4 0.6.4 5.6{${kind}}.4 | 7.6.1`);
      const error = failure(() => setTimeSignatures(song, [to(5, 4, 1)]));
      expect(error.code).toBe('broken-links');
      expect(error.message).toContain('would be cut');
      expect(error.message).toContain('cutNotes');
      expect(error.problems).toEqual([`Track 1, bar 1, beat 4, string 6: ${LOSES[kind]}`]);
    });

    test.each(KINDS)('a note with {%s} separated from the next note by new rests is saved and listed with cutNotes', (kind) => {
      const song = exportNotation(`${TAB} 0.6.4 0.6.4 0.6.4 5.6{${kind}}.4 | 7.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(5, 4, 1)], CUT);
      expect(changedCells(song, bytes)).toEqual(keys([1], [1]));
      expect(cell(bytes, 1, 1).endsWith(' r.4')).toBe(true);
      expect(after(summary, 'Connections that changed:')[0]).toBe(`Track 1, bar 1, beat 4, string 6: ${LOSES[kind]}`);
    });

    test('the slide of the fixture is saved and listed with cutNotes', () => {
      const { summary } = setTimeSignatures(SONG, [to(5, 4, 3)], CUT);
      expect(after(summary, 'Connections that changed:')[0]).toBe('Track 1, bar 3, beat 4, string 6: loses its slide to the next note');
    });

    test.each(KINDS)('a kept note with {%s} into a removed note is released and listed with cutNotes', (kind) => {
      const song = exportNotation(`${TAB} 0.6.4 0.6.4 5.6{${kind}}.4 7.6.4 | 3.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 1)], CUT);
      expect(cell(bytes, 1, 1)).toBe('0.6.4 0.6.4 5.6.4');
      expect(cell(bytes, 1, 2)).toBe('3.6.1');
      expect(after(summary, 'Connections that changed:')[0]).toBe(`Track 1, bar 1, beat 3, string 6: ${LOSES[kind]}`);
    });

    test.each(KINDS)('a note with {%s} in a bar that is not rewritten into a removed note is refused with cutNotes', (kind) => {
      const song = exportNotation(`${TAB} 0.6.2 5.6{${kind}}.2 | 7.6.2 0.5.2`);
      const error = failure(() => setTimeSignatures(song, [to(1, 4, 2)], CUT));
      expect(error.code).toBe('broken-links');
      expect(error.message).toContain('tied to a note that would be removed');
      expect(error.message).toContain('cutNotes does not allow this');
      expect(error.problems).toEqual(['Track 1, bar 1, beat 2, string 6']);
    });

    test.each(['sl', 'h'])('a note with {%s} that only moves closer to the next note is no change', (kind) => {
      const song = exportNotation(`${TAB} 0.6.4 0.6.4 5.6{${kind}}.4 r.4 | 7.6.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(3, 4, 1)]);
      expect(cell(bytes, 1, 1)).toBe(cell(song, 1, 1).replace(/ r\.4$/, ''));
      expect(cell(bytes, 1, 2)).toBe(cell(song, 1, 2));
      expect(summary).toEqual(['Track 1 Guitar: rests past the new end removed in bars 1']);
    });

    test('a tied note that only moves closer to its origin is no change', () => {
      const song = exportNotation(`${TAB} 5.6.4 r.4 r.2 | 5.6{t}.1`);
      const { bytes, summary } = setTimeSignatures(song, [to(1, 4, 1)]);
      expect(cell(bytes, 1, 1)).toBe('5.6.4');
      expect(cell(bytes, 1, 2)).toBe(cell(song, 1, 2));
      expect(summary).not.toContain('Connections that changed:');
    });

    describe('in a second voice', () => {
      const hammer = exportNotation(`${TAB} \\voice :4 0.6 0.6 0.6 0.6 | 0.6.1 \\voice :4 0.5 0.5 0.5 3.5{h} | 5.5.1`);
      const tie = exportNotation(`${TAB} \\voice :4 0.6 0.6 0.6 r | 0.6.1 \\voice :4 0.5 0.5 0.5 3.5 | 3.5{t}.1`);
      const LINE = 'Track 1, bar 1, voice 2, beat 4, string 5: loses its hammer-on or pull-off to the next note';

      test('a changed connection is named with its voice in the refusal', () => {
        const error = failure(() => setTimeSignatures(hammer, [to(5, 4, 1)]));
        expect(error.code).toBe('broken-links');
        expect(error.problems).toEqual([LINE]);
      });

      test('a changed connection is named with its voice in the answer', () => {
        const { summary } = setTimeSignatures(hammer, [to(5, 4, 1)], CUT);
        expect(after(summary, 'Connections that changed:')[0]).toBe(LINE);
      });

      test('a tie from a removed note into a bar that is not rewritten is named with its voice', () => {
        const error = failure(() => setTimeSignatures(tie, [to(3, 4, 1)], CUT));
        expect(error.code).toBe('broken-links');
        expect(error.message).toContain('cutNotes does not allow this');
        expect(error.problems).toEqual(['Track 1, bar 2, voice 2, beat 1, string 5']);
      });
    });

    describe('on drums', () => {
      const song = exportNotation(
        `${TAB} 0.6.1 | 0.6.1 \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults :4 "Kick (hit)" "Kick (hit)" "Kick (hit)" "Kick (hit)" | "Kick (hit)"{t}.1`,
      );

      test('a changed connection is named without a string', () => {
        const error = failure(() => setTimeSignatures(song, [to(5, 4, 1)]));
        expect(error.code).toBe('broken-links');
        expect(error.problems).toEqual(['Track 2, bar 2, beat 1: loses its tie from the previous note']);
      });

      test('a tie from a removed note into a bar that is not rewritten is named without a string', () => {
        const short = exportNotation(
          `${TAB} 0.6.2 r.2 | 0.6.1 \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults :4 "Kick (hit)" "Kick (hit)" "Kick (hit)" "Kick (hit)" | "Kick (hit)"{t}.1`,
        );
        const error = failure(() => setTimeSignatures(short, [to(3, 4, 1)], CUT));
        expect(error.code).toBe('broken-links');
        expect(error.problems).toEqual(['Track 2, bar 2, beat 1']);
      });
    });

    test('a tied note released from a removed note is listed', () => {
      const { summary } = setTimeSignatures(SONG, [to(3, 4, 4, 5)], CUT);
      expect(after(summary, 'Connections that changed:')).toContain(TIE_LOST);
    });
  });

  describe('ranges', () => {
    test.each<[string, Change, string]>([
      ['starts below 1', to(3, 4, 0, 2), 'bars 0-2'],
      ['ends before it starts', to(3, 4, 3, 2), 'bars 3-2'],
      ['ends after the last bar', to(3, 4, 6, 9), 'bars 6-9'],
      ['ends one bar after the last bar', to(3, 4, 6, 8), 'bars 6-8'],
    ])('a range that %s is refused', (_, change, problem) => {
      const error = failure(() => setTimeSignatures(SONG, [change], CUT));
      expect(error.code).toBe('invalid-target');
      expect(error.message).toContain('The score has bars 1-7. Not valid:');
      expect(error.problems).toEqual([problem]);
    });

    test('a bar named twice is refused', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(7, 8, 1, 3), to(5, 4, 3)], CUT));
      expect(error.code).toBe('invalid-target');
      expect(error.message).toContain('Give each bar one time signature:');
      expect(error.problems).toEqual(['bar 3']);
    });

    test('bars that all have the signature already are refused', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(4, 4, 1, 5)]));
      expect(error.code).toBe('invalid-target');
      expect(error.message).toContain('already have the requested time signature');
      expect(error.problems).toEqual([]);
    });

    test('a range outside the song is reported before anything else', () => {
      const error = failure(() => setTimeSignatures(SONG, [to(4, 4, 1, 5), to(7, 8, 6, 9)]));
      expect(error.message).toContain('Not valid:');
      expect(error.problems).toEqual(['bars 6-9']);
    });
  });

  describe('the summary', () => {
    test('names rests removed, notes removed and changed connections in order', () => {
      const { bytes, summary } = setTimeSignatures(SONG, [to(6, 8, 4, 5)], CUT);
      expect(summary.slice(0, 3)).toEqual([
        'Track 1 Guitar: notes removed in bars 4-5',
        'Track 2 Bass: notes removed in bars 4-5',
        'Track 3 Drums: rests past the new end removed in bars 4-5',
      ]);
      expect(cell(bytes, 3, 4)).toBe('r.2 r.4');
      expect(summary[3]).toBe('Notes that were removed:');
      expect(summary.indexOf('Connections that changed:')).toBeGreaterThan(3);
      expect(after(summary, 'Connections that changed:')).toContain(TIE_LOST);
    });

    test('joins the parts of one track and lists a cut bar under notes removed only', () => {
      const { summary } = setTimeSignatures(SONG, [to(4, 4, 6), to(7, 8, 1)], CUT);
      expect(summary.slice(0, 3)).toEqual([
        'Track 1 Guitar: rests added at the end of bars 6; notes removed in bars 1',
        'Track 2 Bass: rests added at the end of bars 6; notes removed in bars 1',
        'Track 3 Drums: rests added at the end of bars 6; notes removed in bars 1',
      ]);
    });

    test('writes separate bars as a list and ends with the placeholder note', () => {
      const { summary } = setTimeSignatures(SONG, [to(5, 4, 1, 2), to(4, 4, 6, 7), to(2, 2, 4)]);
      expect(summary).toEqual([
        'Track 1 Guitar: rests added at the end of bars 1-2, 6',
        'Track 2 Bass: rests added at the end of bars 1-2, 6',
        'Track 3 Drums: rests added at the end of bars 1-2, 6',
        'Bars 7 already had the requested time signature and were left as they are.',
        PLACEHOLDER,
      ]);
    });
  });
});

describe('set_time_signature', () => {
  const operation = OPERATIONS.find((o) => o.name === 'set_time_signature')!;
  const set = (changes: Change[], extra: Record<string, unknown> = {}) => run('set_time_signature', { path, changes, ...extra });

  async function refusal(attempt: () => Promise<string>): Promise<EditError> {
    const before = (await readdir(folder)).sort();
    const error = await attempt().then(
      (text) => Promise.reject(new Error(`Expected a refusal, but got: ${text}`)),
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(EditError);
    expect((await readdir(folder)).sort()).toEqual(before);
    return error as EditError;
  }

  test('is described as a command that adds a version', () => {
    expect(operation).toMatchObject({ title: 'Set time signature', effect: 'adds a version' });
  });

  test('saves the next version and leaves the song alone', async () => {
    await set([to(4, 4, 6)]);
    expect((await readdir(folder)).sort()).toEqual(['song-v2.gp', 'song.gp']);
    expect(new Uint8Array(await readFile(path))).toEqual(SONG);
    expect(cells(await readFile(version()))).toEqual(cells(setTimeSignatures(SONG, [to(4, 4, 6)]).bytes));
  });

  test('answers with the saved path, the signatures by bar and the summary', async () => {
    const answer = await set([to(7, 8, 1, 3)], CUT);
    const inspected = (await run('inspect_score', { path: version() })).split('\n').find((line) => line.startsWith('Time signature by bar:'));
    expect(answer.split('\n')).toEqual([
      `Saved ${version()}`,
      'Time signature by bar: 1 7/8; 4 4/4; 6 3/4; 7 4/4',
      ...setTimeSignatures(SONG, [to(7, 8, 1, 3)], CUT).summary,
    ]);
    expect(answer.split('\n')[1]).toBe(inspected);
  });

  test('does not cut notes unless asked to', async () => {
    expect((await refusal(() => set([to(7, 8, 1, 3)]))).code).toBe('notes-past-bar-end');
  });

  test('saves nothing when one of several ranges is refused', async () => {
    expect((await refusal(() => set([to(4, 4, 6), to(7, 8, 1, 3)]))).code).toBe('notes-past-bar-end');
  });

  test('saves nothing for a range outside the song', async () => {
    expect((await refusal(() => set([to(3, 4, 6, 9)]))).problems).toEqual(['bars 6-9']);
  });

  test('says that a saved brief still describes the old meter', async () => {
    const text = 'A sufficiently long description of the song for the brief.';
    await run('save_song_brief', { path, form: text, feel: text, roles: text, harmony: text, style: text });
    const answer = await set([to(4, 4, 6)]);
    expect(answer.split('\n').at(-1)).toBe(
      'The brief still describes the old meter. Correct its groove part with save_song_brief and replacesExisting.',
    );
  });

  test('says nothing about a brief when there is none', async () => {
    expect(await set([to(4, 4, 6)])).not.toMatch(/brief/i);
  });

  test.each<[string, Record<string, unknown>]>([
    ['no changes', { changes: [] }],
    ['an empty path', { path: '' }],
    ['bar 0 as from', { changes: [to(3, 4, 0)] }],
    ['bar 0 as to', { changes: [to(3, 4, 1, 0)] }],
    ['a bar of 1.5', { changes: [to(3, 4, 1.5)] }],
    ['a numerator of 0', { changes: [to(0, 4, 1)] }],
    ['a numerator of 33', { changes: [to(33, 4, 1)] }],
    ['a numerator of 2.5', { changes: [to(2.5, 4, 1)] }],
    ['a denominator of 3', { changes: [to(3, 3, 1)] }],
    ['a denominator of 64', { changes: [to(3, 64, 1)] }],
    ['a denominator given as text', { changes: [{ from: 1, numerator: 3, denominator: '4' }] }],
    ['cutNotes given as text', { cutNotes: 'yes' }],
  ])('rejects the input with %s', (_, input) => {
    expect(() => operation.schema.parse({ path, changes: [to(3, 4, 6)], ...input })).toThrow();
  });

  test.each<[string, Record<string, unknown>]>([
    ['at the top', { extra: true }],
    ['in a change', { changes: [{ ...to(3, 4, 6), extra: true }] }],
  ])('rejects an unknown key %s and names it', (_, input) => {
    expect(() => operation.schema.parse({ path, changes: [to(4, 4, 6)], ...input })).toThrow(/extra/);
  });

  test.each([1, 2, 4, 8, 16, 32])('accepts a denominator of %i with a numerator of 32', (denominator) => {
    expect(operation.schema.parse({ path, changes: [to(32, denominator, 1)] })).toMatchObject({ changes: [to(32, denominator, 1)] });
  });
});
