import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { OPERATIONS } from '../src/operations.js';
import { exportNotation } from './fixture.js';

const GUITAR = 1;
const TEXT = 'A sufficiently long description of the song for the brief.';
const HEADER = 'The plan against the notes, as advice:';

type Parts = { guitar?: string[]; bass?: string[]; drums?: string[] };
type Section = Record<string, unknown>;

const section = (name: string, bars: number, energy: number, kind = 'new', material = name): Section => ({
  name,
  bars,
  material,
  kind,
  energy,
  plays: `The ${name} plays its part as planned`,
  transition: `The ${name} leads on into what follows`,
});

const TWO = [section('Verse', 2, 2), section('Chorus', 2, 4)];
const PLANNED = '. Planned: "The Verse leads on into what follows"';
const UNCHANGED =
  /^Into Chorus at bar 3: no measured change: .*Planned: "The Verse leads on into what follows"\. If the notes do not show that yet, write it, or update the plan\.$/;

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-plan-notes-'));
  path = join(folder, 'song.gp');
});

afterEach(() => rm(folder, { recursive: true }));

function song(count: number, parts: Parts, tempo: number): Uint8Array {
  const fill = (given: string[] | undefined) => [...(given ?? []), ...Array<string>(count).fill('r.1')].slice(0, count).join(' | ');
  return exportNotation(`\\tempo ${tempo}
    \\track "Guitar" \\staff {tabs} \\ts (4 4) ${fill(parts.guitar)}
    \\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick ${fill(parts.bass)}
    \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults ${fill(parts.drums)}`);
}

const writeSong = (count: number, parts: Parts = {}, tempo = 120) => writeFile(path, song(count, parts, tempo));

async function run(name: string, input: Record<string, unknown>) {
  const operation = OPERATIONS.find((o) => o.name === name)!;
  return String(await (operation.run as (args: unknown) => unknown)(operation.schema.parse(input)));
}

const savePlan = (sections: Section[]) =>
  run('save_song_plan', { path, sections, exceptions: ['This song really is built like that on purpose'] });
const inspect = () => run('inspect_score', { path });

function block(answer: string): string[] {
  const lines = answer.split('\n');
  const start = lines.indexOf(HEADER);
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.indexOf('');
  return end < 0 ? rest : rest.slice(0, end);
}

async function advice(parts: Parts, sections: Section[] = TWO, tempo = 120): Promise<string[]> {
  await writeSong(sections.reduce((sum, s) => sum + (s.bars as number), 0), parts, tempo);
  await savePlan(sections);
  return block(await inspect());
}

const startOf = (lines: string[], name: string) => lines.find((line) => line.startsWith(`Into ${name} at bar`)) ?? '';
const energyLines = (lines: string[]) => lines.filter((line) => line.startsWith('The plan '));

const notes = (duration: number, count: number, note: string) => (count > 0 ? [`:${duration} ${Array<string>(count).fill(note).join(' ')}`] : []);

const strum = (hits: number, note = '0.6') =>
  (hits >= 8 ? [...notes(8, 16 - hits, note), ...notes(16, 2 * hits - 16, note)] : [...notes(4, 8 - hits, note), ...notes(8, 2 * hits - 8, note)]).join(' ');

const KICK = '"Kick (hit)"';
const SNARE = '"Snare (hit)"';
const MUTED = ':8 0.6{pm} 0.6 0.6{pm} 0.6 0.6{pm} 0.6 0.6{pm} 0.6';
const BEAT = `:4 ${KICK} ${SNARE} ${KICK} ${SNARE}`;
const BACKBEAT = `:8 ${KICK} ${KICK} ${KICK} ${SNARE} ${KICK} ${KICK} ${KICK} ${SNARE}`;
const DOUBLE = `:8 ${KICK} ${SNARE} ${KICK} ${SNARE} ${KICK} ${SNARE} ${KICK} ${SNARE}`;
const KICKS = `:8 ${Array<string>(8).fill(KICK).join(' ')}`;
const QUIET_END = ':16 0.6 0.6 0.6 0.6 :8 0.6 0.6 0.6 0.6 :4 r';
const RINGING_END = ':16 0.6 0.6 0.6 0.6 :8 0.6 0.6 0.6 0.6.4{d}';
const BASE = { guitar: [MUTED, MUTED, MUTED, MUTED], drums: [BEAT, BEAT, BEAT, BEAT] };
const BASE_LINE = ': 6.0 hits per second over all parts, snare every 1.00 s, palm mute 50%, around E2, playing 1. Guitar, 3. Drums';

const muted = (bar: string, count: number) => Array.from({ length: count }).reduce<string>((text) => text.replace(/0\.6(?!\{)/, '0.6{pm}'), bar);

const metered = (restsOfSecondBar: string, drumsOfSecondBar: string) =>
  exportNotation(`\\tempo 120
    \\track "Guitar" \\staff {tabs} \\ts (4 4) r.1 | ${restsOfSecondBar} | \\ts (4 4) r.1 | r.1
    \\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick r.1 | r.1 | r.1 | r.1
    \\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults ${BEAT} | ${drumsOfSecondBar} | ${BEAT} | ${BEAT}`);

function drumBars(snares: number[], kicks: number[] = []): string[] {
  const slots = Array.from({ length: 32 }, (_, i) => (snares.includes(i) ? SNARE : kicks.includes(i) ? KICK : 'r'));
  return [slots.slice(0, 16), slots.slice(16)].map((bar) => `:16 ${bar.join(' ')}`);
}

describe('the block', () => {
  test('is absent for a song without a plan', async () => {
    await writeSong(4, BASE);

    const answer = await inspect();

    expect(answer).not.toContain(HEADER);
  });

  test('is absent when no planned section is written', async () => {
    await writeSong(4);
    await savePlan(TWO);

    const answer = await inspect();

    expect(answer).not.toContain(HEADER);
  });

  test('is absent when the plan no longer adds up to the song', async () => {
    await writeSong(4, BASE);
    await savePlan(TWO);
    await writeSong(6, BASE);

    const answer = await inspect();

    expect(answer).not.toContain(HEADER);
  });

  test('starts with the header and lists start and section lines in song order', async () => {
    await writeSong(4, BASE);
    await savePlan(TWO);

    const lines = block(await inspect());

    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(`Verse, planned energy 2${BASE_LINE}`);
    expect(lines[1]).toMatch(UNCHANGED);
    expect(lines[2]).toBe(`Chorus, planned energy 4${BASE_LINE}`);
  });
});

describe('the line of a written section', () => {
  test('divides the hits by the seconds at the tempo of the song', async () => {
    const lines = await advice(BASE, TWO, 60);

    expect(lines[0]).toBe('Verse, planned energy 2: 3.0 hits per second over all parts, snare every 2.00 s, palm mute 50%, around E2, playing 1. Guitar, 3. Drums');
  });

  test('leaves out palm mute and pitch when only drums play', async () => {
    const lines = await advice({ drums: [BEAT, BEAT] });

    expect(lines).toEqual(['Verse, planned energy 2: 2.0 hits per second over all parts, snare every 1.00 s, playing 3. Drums']);
  });

  test('says no snare when no snare is hit', async () => {
    const lines = await advice({ drums: [`:4 ${KICK} ${KICK} ${KICK} ${KICK}`, `:4 ${KICK} ${KICK} ${KICK} ${KICK}`] });

    expect(lines).toEqual(['Verse, planned energy 2: 2.0 hits per second over all parts, no snare, playing 3. Drums']);
  });

  test('counts a chord as one hit', async () => {
    const chords = ':4 (5.6 0.5) (5.6 0.5) (5.6 0.5) (5.6 0.5)';

    const lines = await advice({ guitar: [chords, chords] });

    expect(lines).toEqual(['Verse, planned energy 2: 2.0 hits per second over all parts, no snare, palm mute 0%, around A2, playing 1. Guitar']);
  });

  test('takes palm mute and pitch over all pitched tracks together', async () => {
    const guitar = ':2 2.6{pm} 2.6{pm}';
    const bass = ':2 0.4 0.4';

    const lines = await advice({ guitar: [guitar, guitar], bass: [bass, bass] });

    expect(lines).toEqual(['Verse, planned energy 2: 2.0 hits per second over all parts, no snare, palm mute 50%, around B1, playing 1. Guitar, 2. Bass']);
  });

  test('counts the bars without any sound as empty', async () => {
    const lines = await advice({ guitar: [strum(8)] });

    expect(lines).toEqual([
      'Verse, planned energy 2: 2.0 hits per second over all parts, no snare, palm mute 0%, around E2, playing 1. Guitar, 1 of 2 bars empty',
    ]);
  });

  test('does not count a bar as empty in which a tied note sounds', async () => {
    const lines = await advice({ guitar: [':2 0.6 0.6', ':1 0.6{t}'] });

    expect(lines).toEqual(['Verse, planned energy 2: 0.5 hits per second over all parts, no snare, palm mute 0%, around E2, playing 1. Guitar']);
  });

  test('does not count a tied-over note as written', async () => {
    const lines = await advice({ guitar: [':1 0.6', ':1 0.6', ':1 0.6{t}'] });

    expect(lines).toEqual(['Verse, planned energy 2: 0.5 hits per second over all parts, no snare, palm mute 0%, around E2, playing 1. Guitar']);
  });
});

describe('the start of a section', () => {
  const withDrums = (drums: string[]) => ({ ...BASE, drums: BASE.drums.map((bar, i) => drums[i] ?? bar) });

  test('lists everything measured in the fixed order and quotes the planned transition', async () => {
    const guitar = [MUTED, ':16 0.6{pm} 0.6 0.6{pm} 0.6 :8 0.6{pm} 0.6 0.6{pm} 0.6 :4 r'];
    const bass = ['r.1', 'r.1', strum(8, '0.4'), strum(8, '0.4')];
    const fill = `:8 ${KICK} "High Tom (hit)" ${SNARE} "High Tom (hit)" ${KICK} "Mid Tom (hit)" :4 r`;
    const crash = `:8 (${KICK} "Crash high (hit)") ${SNARE} ${KICK} ${SNARE} ${KICK} ${SNARE} ${KICK} ${SNARE}`;

    const lines = await advice({ guitar, bass, drums: [BEAT, fill, crash, DOUBLE] });

    expect(startOf(lines, 'Chorus')).toBe(
      'Into Chorus at bar 3: a crash on beat 1, toms in bar 2, busier drums in bar 2, nothing sounds in the last quarter note of bar 2, ' +
        'joining: 2. Bass, leaving: 1. Guitar, hits per second go from 6.5 to 8.0, the snare goes from every 1.00 s to every 0.50 s, ' +
        `palm mute goes from 50% to 0%, the average pitch goes from E2 to E1${PLANNED}`,
    );
  });

  test.each(['Crash high (hit)', 'China (hit)', 'Splash (hit)'])('names a %s struck at the start of its first bar', async (cymbal) => {
    const first = `:4 (${KICK} "${cymbal}") ${SNARE} ${KICK} ${SNARE}`;

    const lines = await advice(withDrums([BEAT, BEAT, first]));

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: a crash on beat 1${PLANNED}`);
  });

  test('names no crash that is struck after beat 1', async () => {
    const late = `:4 ${KICK} (${SNARE} "Crash high (hit)") ${KICK} ${SNARE}`;

    const lines = await advice(withDrums([BEAT, BEAT, late]));

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names toms in the last bar before it', async () => {
    const toms = `:4 ${KICK} ${SNARE} ${KICK} (${SNARE} "High Tom (hit)")`;

    const lines = await advice(withDrums([BEAT, toms]));

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: toms in bar 2${PLANNED}`);
  });

  test('names no toms that are struck in an earlier bar', async () => {
    const toms = `:4 ${KICK} ${SNARE} ${KICK} (${SNARE} "High Tom (hit)")`;

    const lines = await advice(withDrums([toms, BEAT]));

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names busier drums when the last bar has more than 1.25 times the hits', async () => {
    const six = `:4 ${KICK} ${SNARE} :8 ${KICK} ${KICK} ${SNARE} ${KICK}`;

    const lines = await advice(withDrums([BEAT, six]));

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: busier drums in bar 2${PLANNED}`);
  });

  test('names no busier drums at exactly 1.25 times the hits', async () => {
    const five = `:4 ${KICK} ${SNARE} ${KICK} :8 ${SNARE} ${KICK}`;

    const lines = await advice(withDrums([BEAT, five]));

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('compares the last bar with the average of all other bars', async () => {
    const two = `:2 ${KICK} ${SNARE}`;
    const six = `:4 ${KICK} ${SNARE} :8 ${KICK} ${KICK} ${SNARE} ${KICK}`;

    const lines = await advice({ drums: [two, six, six, BEAT, BEAT] }, [section('Verse', 3, 2), section('Chorus', 2, 4)]);

    expect(startOf(lines, 'Chorus')).toContain('busier drums in bar 3');
  });

  test('names no busier drums after a section of one bar', async () => {
    const lines = await advice({ drums: [DOUBLE, BEAT, BEAT] }, [section('Verse', 1, 2), section('Chorus', 2, 4)]);

    expect(startOf(lines, 'Chorus')).toContain('Into Chorus at bar 2:');
    expect(startOf(lines, 'Chorus')).not.toContain('busier drums');
  });

  test('names silence in the last quarter note before it', async () => {
    const lines = await advice({ guitar: [strum(8), QUIET_END, strum(8), strum(8)] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: nothing sounds in the last quarter note of bar 2${PLANNED}`);
  });

  test('names no silence when a note rings into the last quarter note', async () => {
    const lines = await advice({ guitar: [strum(8), RINGING_END, strum(8), strum(8)] });

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names no silence when another track sounds in the last quarter note', async () => {
    const lines = await advice({ guitar: [strum(8), QUIET_END, strum(8), strum(8)], bass: ['r.1', '0.4.1'] });

    expect(startOf(lines, 'Chorus')).toContain('Into Chorus at bar 3:');
    expect(startOf(lines, 'Chorus')).not.toContain('nothing sounds');
  });

  test('names a track that joins', async () => {
    const lines = await advice({ ...BASE, bass: ['r.1', 'r.1', '0.4.1', '0.4.1'] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: joining: 2. Bass${PLANNED}`);
  });

  test('names a track that leaves', async () => {
    const lines = await advice({ ...BASE, bass: ['0.4.1', '0.4.1'] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: leaving: 2. Bass${PLANNED}`);
  });

  test('names hits per second that differ by more than 10%', async () => {
    const lines = await advice({ guitar: [strum(10), strum(10), strum(12), strum(12)] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: hits per second go from 5.0 to 6.0${PLANNED}`);
  });

  test('names no hits per second that differ by exactly 10%', async () => {
    const lines = await advice({ guitar: [strum(10), strum(10), strum(11), strum(11)] });

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names a snare spacing that differs by more than 10%', async () => {
    const drums = [...drumBars([0, 10, 20, 30]), ...drumBars([0, 12, 24], [5])];

    const lines = await advice({ drums });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: the snare goes from every 1.25 s to every 1.50 s${PLANNED}`);
  });

  test('names no snare spacing that differs by exactly 10%', async () => {
    const drums = [...drumBars([0, 10, 20, 30]), ...drumBars([0, 11, 22], [5])];

    const lines = await advice({ drums });

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names a snare that drops out', async () => {
    const lines = await advice({ drums: [BACKBEAT, BACKBEAT, KICKS, KICKS] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: the snare drops out${PLANNED}`);
  });

  test('names a snare that comes in', async () => {
    const lines = await advice({ drums: [KICKS, KICKS, BACKBEAT, BACKBEAT] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: the snare comes in${PLANNED}`);
  });

  test('names a palm mute share that differs by more than 10 points', async () => {
    const lines = await advice({ guitar: [strum(10), strum(10), muted(strum(10), 3), strum(10)] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: palm mute goes from 0% to 15%${PLANNED}`);
  });

  test('names no palm mute share that differs by exactly 10 points', async () => {
    const lines = await advice({ guitar: [strum(10), strum(10), muted(strum(10), 2), strum(10)] });

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names an average pitch that differs by more than 2 semitones', async () => {
    const lines = await advice({ guitar: [strum(8), strum(8), strum(8, '3.6'), strum(8, '3.6')] });

    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: the average pitch goes from E2 to G2${PLANNED}`);
  });

  test('names no average pitch that differs by exactly 2 semitones', async () => {
    const lines = await advice({ guitar: [strum(8), strum(8), strum(8, '2.6'), strum(8, '2.6')] });

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names no busier drums for the same steady beat in a longer last bar', async () => {
    await writeFile(path, metered('\\ts (6 4) r.1 r.2', `:4 ${KICK} ${SNARE} ${KICK} ${SNARE} ${KICK} ${SNARE}`));
    await savePlan(TWO);

    const lines = block(await inspect());

    expect(startOf(lines, 'Chorus')).toMatch(UNCHANGED);
  });

  test('names busier drums for the same number of hits in a shorter last bar', async () => {
    await writeFile(path, metered('\\ts (2 4) r.2', `:8 ${KICK} ${SNARE} ${KICK} ${SNARE}`));
    await savePlan(TWO);

    const lines = block(await inspect());

    expect(startOf(lines, 'Chorus')).toContain('busier drums in bar 2');
  });

  test('does not name a track as leaving that holds a note tied over', async () => {
    const guitar = [strum(8), ':2 0.6 0.6', ':1 0.6{t}', ':1 0.6{t}'];
    const bass = Array<string>(4).fill(strum(8, '0.4'));

    const lines = await advice({ guitar, bass });

    expect(lines.find((line) => line.startsWith('Chorus, planned energy 4:'))).toMatch(/, playing 1\. Guitar, 2\. Bass$/);
    expect(startOf(lines, 'Chorus')).toContain('Into Chorus at bar 3:');
    expect(startOf(lines, 'Chorus')).not.toContain('leaving');
  });

  test('is not reported next to an unwritten section, nor across it', async () => {
    const sections = [section('Verse', 2, 2), section('Bridge', 2, 3), section('Chorus', 2, 4)];

    const lines = await advice({ guitar: [strum(10), strum(10), 'r.1', 'r.1', strum(8), strum(8)] }, sections);

    expect(lines).toEqual([
      'Verse, planned energy 2: 5.0 hits per second over all parts, no snare, palm mute 0%, around E2, playing 1. Guitar',
      'Chorus, planned energy 4: 4.0 hits per second over all parts, no snare, palm mute 0%, around E2, playing 1. Guitar',
    ]);
  });
});

describe('energy against density', () => {
  const between = async (from: number, to: number, before: number, after: number) =>
    energyLines(
      await advice({ guitar: [strum(before), strum(before), strum(after), strum(after)] }, [section('Verse', 2, from), section('Chorus', 2, to)]),
    );

  test('reports a raised energy with fewer hits per second', async () => {
    const lines = await between(2, 4, 10, 8);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^The plan raises the energy from Verse \(2\) to Chorus \(4\), but the hits per second over all parts go from 5\.0 to 4\.0\./);
  });

  test('reports a lowered energy with more hits per second', async () => {
    const lines = await between(4, 2, 8, 10);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^The plan lowers the energy from Verse \(4\) to Chorus \(2\), but the hits per second over all parts go from 4\.0 to 5\.0\./);
  });

  test.each([
    ['the energies are equal and the hits per second fall', 3, 3, 10, 8],
    ['the energies are equal and the hits per second rise', 3, 3, 8, 10],
    ['the hits per second rise with the energy', 2, 4, 8, 10],
    ['the hits per second fall with the energy', 4, 2, 10, 8],
    ['a raised energy loses exactly 10% of the hits per second', 2, 4, 10, 9],
    ['a lowered energy gains exactly 10% of the hits per second', 4, 2, 10, 11],
  ])('says nothing when %s', async (_, from, to, before, after) => {
    const lines = await between(from, to, before, after);

    expect(lines).toEqual([]);
  });

  test.each([
    ['fall', 12, 8, '6.0 to 4.0'],
    ['rise', 8, 12, '4.0 to 6.0'],
  ])('leaves equal energies to the section start when the hits per second %s', async (_, before, after, change) => {
    const sections = [section('Verse', 2, 3), section('Chorus', 2, 3)];

    const lines = await advice({ guitar: [strum(before), strum(before), strum(after), strum(after)] }, sections);

    expect(lines.filter((line) => /^The plan (raises|lowers)/.test(line))).toEqual([]);
    expect(startOf(lines, 'Chorus')).toBe(`Into Chorus at bar 3: hits per second go from ${change}${PLANNED}`);
  });

  test('compares direct neighbours only', async () => {
    const sections = [section('Verse', 2, 2), section('Bridge', 2, 3), section('Chorus', 2, 4)];

    const lines = energyLines(await advice({ guitar: [strum(10), strum(10), strum(10), strum(10), strum(8), strum(8)] }, sections));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^The plan raises the energy from Bridge \(3\) to Chorus \(4\), but the hits per second over all parts go from 5\.0 to 4\.0\./);
  });
});

describe('the lines shown', () => {
  const kinds = (lines: string[]) =>
    lines.map((line) => line.replace(/^(The plan \w+ the energy from \w+ \(\d\) to \w+ \(\d\)|Into \w+ at bar \d+|\w+, planned energy \d).*$/, '$1'));
  const busy = [strum(10), strum(10)];
  const calm = [strum(8), strum(8)];

  test('by inspect_score cover the whole song, each start before its section', async () => {
    const sections = [section('One', 2, 2), section('Two', 2, 4), section('Three', 2, 2), section('Four', 2, 4)];

    const lines = await advice({ guitar: [...busy, ...calm, ...busy, ...calm] }, sections);

    expect(kinds(lines)).toEqual([
      'One, planned energy 2',
      'The plan raises the energy from One (2) to Two (4)',
      'Into Two at bar 3',
      'Two, planned energy 4',
      'The plan lowers the energy from Two (4) to Three (2)',
      'Into Three at bar 5',
      'Three, planned energy 2',
      'The plan raises the energy from Three (2) to Four (4)',
      'Into Four at bar 7',
      'Four, planned energy 4',
    ]);
  });

  test('by replace_bars cover the touched section and the starts next to it', async () => {
    const sections = [section('One', 2, 2), section('Two', 2, 4), section('Three', 2, 2), section('Four', 2, 4)];
    await writeSong(8, { guitar: [...busy, ...calm, ...busy, ...calm] });
    await run('save_song_brief', { path, form: TEXT, feel: TEXT, roles: TEXT, harmony: TEXT, style: TEXT });
    await savePlan(sections);

    const answer = await run('replace_bars', {
      path,
      edits: [{ track: GUITAR, from: 3, bars: [strum(8, '2.6')] }],
      intent: { request: 'write a new part', basis: 'request_is_concrete', plan: TEXT, expect: [{ measure: 'pitch', track: GUITAR, change: 'up' }] },
    });

    const lines = block(answer);
    expect(kinds(lines)).toEqual([
      'The plan raises the energy from One (2) to Two (4)',
      'Into Two at bar 3',
      'Two, planned energy 4',
      'The plan lowers the energy from Two (4) to Three (2)',
      'Into Three at bar 5',
    ]);
    expect(lines[2]).toBe('Two, planned energy 4: 4.0 hits per second over all parts, no snare, palm mute 0%, around F2, playing 1. Guitar');
  });

  test('by repeat_sections cover the copied section and the starts next to it', async () => {
    const sections = [section('One', 2, 2), section('Two', 2, 4), section('Three', 2, 3, 'repeat', 'One'), section('Four', 2, 5)];
    await writeSong(8, { guitar: [...busy, ...calm, 'r.1', 'r.1', ...calm] });
    await savePlan(sections);

    const answer = await run('repeat_sections', { path, sections: [3] });

    expect(kinds(block(answer))).toEqual([
      'The plan lowers the energy from Two (4) to Three (3)',
      'Into Three at bar 5',
      'Three, planned energy 3',
      'The plan raises the energy from Three (3) to Four (5)',
      'Into Four at bar 7',
    ]);
  });
});
