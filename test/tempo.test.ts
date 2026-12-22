import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { EditError } from '../src/errors.js';
import { OPERATIONS } from '../src/operations.js';
import { cells, exportNotation } from './fixture.js';

const BARS = 8;
const START = 120;
const LATER = { bar: 5, bpm: 97 };
const SYNC_POINT =
  '<Automation><Type>SyncPoint</Type><Linear>false</Linear><Bar>0</Bar><Position>0</Position><Visible>true</Visible><Value><BarIndex>0</BarIndex><BarOccurrence>0</BarOccurrence><ModifiedTempo>120</ModifiedTempo><OriginalTempo>120</OriginalTempo><FrameOffset>0</FrameOffset></Value></Automation>';

let folder: string;
let path: string;
const version = () => join(folder, 'song-v2.gp');

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-tempo-'));
  path = join(folder, 'song.gp');
  const bars = (note: string) => Array.from({ length: BARS }, (_, i) => `${note}.4 r.4 ${i % 2 === 0 ? 'r.2' : 'r.4 r.4'}`);
  const guitar = bars('0.6').map((bar, i) => (i + 1 === LATER.bar ? `\\tempo ${LATER.bpm} ${bar}` : bar));
  await writeFile(
    path,
    exportNotation(`\\tempo ${START}
    \\track "Guitar" \\staff {tabs} \\ts (4 4) ${guitar.join(' | ')}
    \\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick ${bars('3.4').join(' | ')}
    \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults ${bars('"Kick (hit)"').join(' | ')}`),
  );
});

afterEach(() => rm(folder, { recursive: true }));

async function run(name: string, input: Record<string, unknown>) {
  const operation = OPERATIONS.find((o) => o.name === name)!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse(input)));
}

const tempoAutomation = (bar: number, position: number, bpm: number) =>
  `<Automation><Type>Tempo</Type><Linear>false</Linear><Bar>${bar}</Bar><Position>${position}</Position><Visible>true</Visible><Value>${bpm} 2</Value></Automation>`;

const tempoValue = (bar: number, position: number) =>
  new RegExp(`(?<=<Type>Tempo</Type>\\s*<Linear>false</Linear>\\s*<Bar>${bar}</Bar>\\s*<Position>${position}</Position>[\\s\\S]*?)<Value>[^<]*</Value>`);

async function editGpif(change: (gpif: string) => string) {
  const files = unzipSync(await readFile(path));
  const gpif = strFromU8(files['Content/score.gpif']!);
  const changed = change(gpif);
  expect(changed).not.toEqual(gpif);
  await writeFile(path, zipSync({ ...files, 'Content/score.gpif': strToU8(changed) }));
}

const tempoLine = (answer: string) => answer.split('\n').find((line) => line.startsWith('Tempo by bar:')) ?? '';

const setTempo = (tempos: { bar: number; bpm: number }[]) => run('set_tempo', { path, tempos });
const inspect = (file: string) => run('inspect_score', { path: file });

const tempoAt = (answer: string, bar: number, bpm: number) =>
  answer
    .split(/[\n;,]/)
    .some((part) => new RegExp(`^\\D*\\b${bar}\\b\\D+\\b${bpm}\\b\\D*$`).test(part));

async function refusal(attempt: () => Promise<string>): Promise<string> {
  const before = (await readdir(folder)).sort();
  const error = await attempt().then(
    (text) => Promise.reject(new Error(`Expected a refusal, but got: ${text}`)),
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(EditError);
  expect((await readdir(folder)).sort()).toEqual(before);
  return (error as EditError).message;
}

describe('set_tempo', () => {
  test('saves a new version and leaves the song alone', async () => {
    const before = await readFile(path);
    const answer = await setTempo([{ bar: 3, bpm: 133 }]);
    expect((await readdir(folder)).sort()).toEqual(['song-v2.gp', 'song.gp']);
    expect(await readFile(path)).toEqual(before);
    expect(answer).toContain(version());
  });

  test('lists the tempo changes by bar in the answer', async () => {
    const answer = await setTempo([{ bar: 1, bpm: 151 }, { bar: 3, bpm: 133 }]);
    const line = answer.split('\n').find((text) => text.includes('Tempo by bar:')) ?? '';
    expect(line).toMatch(/\b151\b/);
    expect(line).toMatch(/\b133\b/);
  });

  test('sets the tempo from the start at bar 1', async () => {
    await setTempo([{ bar: 1, bpm: 151 }]);
    const answer = await inspect(version());
    expect(tempoAt(answer, 1, 151)).toBe(true);
    expect(answer).not.toMatch(new RegExp(`\\b${START}\\b`));
  });

  test('shows each requested tempo at its bar', async () => {
    await setTempo([{ bar: 2, bpm: 133 }, { bar: 7, bpm: 171 }]);
    const answer = await inspect(version());
    expect(tempoAt(answer, 2, 133)).toBe(true);
    expect(tempoAt(answer, 7, 171)).toBe(true);
  });

  test('keeps the changes that were already in the song', async () => {
    await setTempo([{ bar: 3, bpm: 133 }]);
    const answer = await inspect(version());
    expect(tempoAt(answer, LATER.bar, LATER.bpm)).toBe(true);
    expect(tempoAt(answer, 1, START)).toBe(true);
  });

  test('replaces a change at a bar that already has one', async () => {
    await setTempo([{ bar: LATER.bar, bpm: 73 }]);
    const answer = await inspect(version());
    expect(tempoAt(answer, LATER.bar, 73)).toBe(true);
    expect(answer).not.toMatch(new RegExp(`\\b${LATER.bpm}\\b`));
  });

  test('changes no notes, tracks or bars', async () => {
    await setTempo([{ bar: 1, bpm: 151 }, { bar: 4, bpm: 133 }, { bar: LATER.bar, bpm: 73 }]);
    expect(cells(await readFile(version()))).toEqual(cells(await readFile(path)));
    const read = (file: string) => run('read_bars', { path: file, tracks: [1, 2, 3], from: 1, to: BARS });
    const notes = (text: string) => text.replace(/\\tempo \d+/g, '').replace(/\d+ ?bpm/gi, '');
    expect(notes(await read(version()))).toEqual(notes(await read(path)));
  });

  test('accepts a tempo of 1000 at the last bar', async () => {
    await setTempo([{ bar: BARS, bpm: 1000 }]);
    expect(tempoAt(await inspect(version()), BARS, 1000)).toBe(true);
  });

  test('is refused for a bar beyond the song and gives the bars', async () => {
    const message = await refusal(() => setTempo([{ bar: BARS + 1, bpm: 133 }]));
    expect(message).toMatch(new RegExp(`\\b1\\b[^\\n]*\\b${BARS}\\b`));
  });

  test('is refused for the same bar given twice and names the bar', async () => {
    const message = await refusal(() => setTempo([{ bar: 6, bpm: 133 }, { bar: 6, bpm: 140 }]));
    expect(message).toMatch(/\b6\b/);
    expect(message).toMatch(/one tempo|once/i);
    expect(message).not.toMatch(/does not have the requested tempo/i);
  });

  describe('in a song that stores its tempo in dotted quarters', () => {
    beforeEach(() => editGpif((gpif) => gpif.replace(tempoValue(0, 0), '<Value>80 3</Value>')));

    test('reads as quarter notes before the edit', async () => {
      expect(tempoAt(await inspect(path), 1, START)).toBe(true);
    });

    test.each([120, 150])('shows %i at bar 1 after setting it', async (bpm) => {
      await setTempo([{ bar: 1, bpm }]);
      const answer = await inspect(version());
      expect(tempoAt(answer, 1, bpm)).toBe(true);
      expect(tempoLine(answer)).toMatch(new RegExp(`^Tempo by bar: 1 ${bpm}; ${LATER.bar} ${LATER.bpm}$`));
    });
  });

  describe('with a change at another bar stored in dotted quarters', () => {
    beforeEach(() => editGpif((gpif) => gpif.replace(tempoValue(LATER.bar - 1, 0), '<Value>60 3</Value>')));

    test('reads it as quarter notes before the edit', async () => {
      expect(tempoAt(await inspect(path), LATER.bar, 90)).toBe(true);
    });

    test('replaces it with the tempo in quarter notes', async () => {
      await setTempo([{ bar: LATER.bar, bpm: 110 }]);
      const answer = await inspect(version());
      expect(tempoAt(answer, LATER.bar, 110)).toBe(true);
      expect(tempoAt(answer, LATER.bar, 90)).toBe(false);
    });
  });

  describe('with a change in the middle of a bar', () => {
    const MIDDLE = { bar: 3, bpm: 88 };

    beforeEach(() =>
      editGpif((gpif) => {
        const master = gpif.indexOf('<MasterTrack>');
        const automations = gpif.indexOf('<Automations>', master) + '<Automations>'.length;
        return `${gpif.slice(0, automations)}${tempoAutomation(MIDDLE.bar - 1, 0.5, MIDDLE.bpm)}${gpif.slice(automations)}`;
      }),
    );

    test('shows it before the edit', async () => {
      expect(tempoAt(await inspect(path), MIDDLE.bar, MIDDLE.bpm)).toBe(true);
    });

    test('lists the new tempo of the bar first and keeps the change in the middle', async () => {
      await setTempo([{ bar: MIDDLE.bar, bpm: 133 }]);
      const parts = tempoLine(await inspect(version())).replace('Tempo by bar: ', '').split('; ');
      const start = parts.indexOf(`${MIDDLE.bar} 133`);
      const middle = parts.indexOf(`${MIDDLE.bar} ${MIDDLE.bpm}`);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(middle).toBe(start + 1);
    });
  });

  test('is refused for a song synchronised with a recording and says to change the tempo in Guitar Pro', async () => {
    const files = unzipSync(await readFile(path));
    const gpif = strFromU8(files['Content/score.gpif']!);
    const master = gpif.indexOf('<MasterTrack>');
    const automations = gpif.indexOf('<Automations>', master) + '<Automations>'.length;
    const synced = `${gpif.slice(0, automations)}${SYNC_POINT}${gpif.slice(automations)}`;
    expect(master).toBeGreaterThanOrEqual(0);
    expect(synced.slice(master, synced.indexOf('</MasterTrack>'))).toContain('<Type>SyncPoint</Type>');
    await writeFile(path, zipSync({ ...files, 'Content/score.gpif': strToU8(synced) }));
    expect(await refusal(() => setTempo([{ bar: 3, bpm: 133 }]))).toMatch(/Guitar Pro/);
  });

  test('says that a saved brief still describes the old tempo', async () => {
    const text = 'A sufficiently long description of the song for the brief.';
    await run('save_song_brief', { path, form: text, feel: text, roles: text, harmony: text, style: text });
    const answer = await setTempo([{ bar: 1, bpm: 151 }]);
    expect(answer).toContain('save_song_brief');
    expect(answer).toMatch(/brief/i);
  });

  test('says nothing about a brief when there is none', async () => {
    expect(await setTempo([{ bar: 1, bpm: 151 }])).not.toMatch(/brief/i);
  });

  const operation = OPERATIONS.find((o) => o.name === 'set_tempo')!;

  test.each<[string, unknown]>([
    ['no tempos', []],
    ['bar 0', [{ bar: 0, bpm: 120 }]],
    ['a bar of 1.5', [{ bar: 1.5, bpm: 120 }]],
    ['a tempo of 0', [{ bar: 1, bpm: 0 }]],
    ['a negative tempo', [{ bar: 1, bpm: -10 }]],
    ['a tempo of 1001', [{ bar: 1, bpm: 1001 }]],
    ['a tempo of 1.5', [{ bar: 1, bpm: 1.5 }]],
    ['a tempo of 97.5', [{ bar: 1, bpm: 97.5 }]],
  ])('rejects the input with %s', (_, tempos) => {
    expect(() => operation.schema.parse({ path, tempos })).toThrow();
  });
});
