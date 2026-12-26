import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { type NewTrack, addTracks } from '../src/add-track.js';
import { openArchive } from '../src/container.js';
import { describeDifferences, describeScore } from '../src/describe.js';
import { EditError } from '../src/errors.js';
import { OPERATIONS } from '../src/operations.js';
import { readBars } from '../src/read-bars.js';
import { replaceBars } from '../src/replace-bars.js';
import { loadScore } from '../src/score.js';
import { AUDIO, buildSong, cells, changedCells, exportNotation } from './fixture.js';

const song = buildSong();
const BARS = 7;
const EXISTING = 3;
const NEW = EXISTING + 1;
const SCORE = 'Content/score.gpif';
const PARTS = 'Content/PartConfiguration';
const LAYOUT = 'Content/LayoutConfiguration';
const FIXTURE_GUITAR = ['D4', 'A3', 'F3', 'C3', 'G2', 'C2'];
const STANDARD_GUITAR = ['E4', 'B3', 'G3', 'D3', 'A2', 'E2'];
const STANDARD_BASS = ['G2', 'D2', 'A1', 'E1'];
const GUITAR_ONLY = `\\track "Guitar" \\staff {tabs} \\tuning (D4 A3 F3 C3 G2 C2) \\instrument distortionguitar
\\ts (4 4) :4 0.6 0.6 0.6 0.6 | \\ts (3 4) :4 0.6 0.6 0.6 | \\ts (4 4) :1 0.6`;
const DRUMS_ONLY = `\\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults
\\ts (4 4) :4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)" | :1 r`;
const PIANO_WITH_STRINGS = `\\track "Keys" \\staff {tabs} \\tuning (D4 A3 F3 C3 G2 C2) \\instrument piano
\\ts (4 4) :4 0.6 0.6 0.6 0.6 | :1 0.6`;
const BASS_BEFORE_GUITAR = `\\track "Bass" \\staff {tabs} \\tuning (A2 E2 B1 F#1) \\instrument electricbasspick
\\ts (4 4) :1 0.4 | :1 0.4
\\track "Guitar" \\staff {tabs} \\tuning (D4 A3 F3 C3 G2 C2) \\instrument overdrivenguitar :1 0.6 | :1 0.6`;
const SEVEN_STRINGS = `\\track "Guitar" \\staff {tabs} \\tuning (E4 B3 G3 D3 A2 E2 B1) \\instrument distortionguitar
\\ts (4 4) :1 0.7 | :1 0.7`;

const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function pitch(note: string): number {
  const [, letter, accidental, octave] = /^([A-G])([#b]?)(\d)$/.exec(note)!;
  return 12 * (Number(octave) + 1) + STEPS[letter!]! + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0);
}

const pitches = (notes: readonly string[]) => notes.map(pitch);

function failure(run: () => unknown): EditError {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error;
    throw error;
  }
  throw new Error('Expected an EditError');
}

const trackOf = (bytes: Uint8Array, number: number) => loadScore(bytes).tracks[number - 1]!;
const staffOf = (bytes: Uint8Array, number: number) => trackOf(bytes, number).staves[0]!;
const tuningOf = (bytes: Uint8Array, number: number) => [...staffOf(bytes, number).tuning];
const programOf = (bytes: Uint8Array, number: number) => trackOf(bytes, number).playbackInfo.program;
const names = (bytes: Uint8Array) => loadScore(bytes).tracks.map((track) => track.name);
const trackLines = (bytes: Uint8Array) => describeScore(loadScore(bytes)).split('\nTracks:\n')[1]!.split('\n');
const trackLine = (bytes: Uint8Array, number: number) => trackLines(bytes)[number - 1]!;
const header = (bytes: Uint8Array) => describeScore(loadScore(bytes)).split('\nTracks:\n')[0]!;
const read = (bytes: Uint8Array, track: number, bar: number) => readBars(bytes, { track, from: bar, to: bar })[0]!.voices[0]!;

function channels(bytes: Uint8Array, number: number): [number, number] {
  const { primaryChannel, secondaryChannel } = trackOf(bytes, number).playbackInfo;
  return [primaryChannel, secondaryChannel];
}

interface Views {
  readonly views: { readonly kind: number; readonly flags: number[] }[];
  readonly last: number;
  readonly length: number;
}

function readViews(bytes: Uint8Array): Views {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 4;
  const views = Array.from({ length: data.getUint32(0) }, () => {
    const kind = data.getUint8(offset);
    const count = data.getUint32(offset + 1);
    const flags = [...bytes.subarray(offset + 5, offset + 5 + count)];
    offset += 5 + count;
    return { kind, flags };
  });
  return { views, last: data.getUint32(offset), length: offset + 4 };
}

function withEntries(bytes: Uint8Array, change: (entries: Record<string, Uint8Array>) => Record<string, Uint8Array>): Uint8Array {
  return zipSync(change({ ...unzipSync(bytes) }));
}

const elements = (gpif: string, name: string) => gpif.match(new RegExp(`<${name} id="[^"]*">[\\s\\S]*?</${name}>`, 'g')) ?? [];
const pool = (gpif: string, name: string) => new RegExp(`<${name}s>\\s*<${name} [\\s\\S]*?</${name}s>`).exec(gpif)?.[0];
const ids = (text: string) => text.trim().split(/\s+/);
const compact = (xml: string) => xml.replace(/>\s+</g, '><').trim();
const free = (taken: readonly number[]) => Array.from({ length: 16 }, (_, channel) => channel).filter((channel) => channel !== 9 && !taken.includes(channel));
const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from((text.replace(/[^0-9a-f]/g, '').match(/../g) ?? []).map((byte) => parseInt(byte, 16)));
const int32 = (n: number) => [0, 0, 0, n];
const partConfiguration = (sizes: number[]) =>
  Uint8Array.from([...int32(sizes.length), ...sizes.flatMap((n) => [0, ...int32(n), ...Array<number>(n).fill(2)]), ...int32(0)]);
const editGpif = (bytes: Uint8Array, change: (gpif: string) => string) =>
  withEntries(bytes, (entries) => ({ ...entries, [SCORE]: strToU8(change(openArchive(bytes).gpif)) }));
const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];
const section = (xml: string, open: string, close: string) => xml.slice(xml.indexOf(open), xml.indexOf(close, xml.indexOf(open)) + close.length);
const newTracks = (bytes: Uint8Array, count: number) => elements(openArchive(bytes).gpif, 'Track').slice(-count);
const connection = (track: string) => section(track, '<MidiConnection>', '</MidiConnection>');
const fileChannels = (track: string) => [Number(tag(connection(track), 'PrimaryChannel')), Number(tag(connection(track), 'SecondaryChannel'))];
const fileProgram = (track: string) => tag(section(section(track, '<Sounds>', '</Sounds>'), '<MIDI>', '</MIDI>'), 'Program');
const withScoreViews = (gpif: string, viewIds: number[]) =>
  gpif.replace('</GPIF>', `<ScoreViews>${viewIds.map((id) => `<ScoreView id="${id}"/>`).join('')}</ScoreViews></GPIF>`);
const scoreViews = (bytes: Uint8Array) => /<ScoreViews>[\s\S]*?<\/ScoreViews>/.exec(openArchive(bytes).gpif)?.[0];
const trackLinesOf = (text: string) => text.split('\n').filter((line) => line.startsWith('Track '));

function storeChannels(gpif: string, stored: readonly (readonly [number, number])[]): string {
  let index = -1;
  return gpif.replace(/<Track id="[^"]*">[\s\S]*?<\/Track>/g, (track) => {
    index += 1;
    const [primary, secondary] = stored[index]!;
    return track
      .replace(/<PrimaryChannel>[^<]*<\/PrimaryChannel>/, `<PrimaryChannel>${primary}</PrimaryChannel>`)
      .replace(/<SecondaryChannel>[^<]*<\/SecondaryChannel>/, `<SecondaryChannel>${secondary}</SecondaryChannel>`);
  });
}

const fileTuning = (track: string) => section(track, '<Property name="Tuning">', '</Property>');

function barsOfTrack(bytes: Uint8Array, number: number): string[] {
  const { gpif } = openArchive(bytes);
  return (gpif.match(/<MasterBar>[\s\S]*?<\/MasterBar>/g) ?? []).map((masterBar) => {
    const id = ids(/<Bars>([^<]*)<\/Bars>/.exec(masterBar)![1]!)[number - 1]!;
    return compact(new RegExp(`<Bar id="${id}">[\\s\\S]*?</Bar>`).exec(gpif)![0]);
  });
}

describe('the tracks of the result', () => {
  test('one new track follows the existing tracks', () => {
    const result = addTracks(song, [{ instrument: 'drums' }]);

    expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Drums']);
  });

  test('several new tracks follow in the order requested', () => {
    const result = addTracks(song, [
      { instrument: 'bass', name: 'Low' },
      { instrument: 'drums', name: 'Kit' },
      { instrument: 'guitar', name: 'Lead' },
      { instrument: 'guitar', name: 'Rhythm' },
    ]);

    expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Low', 'Kit', 'Lead', 'Rhythm']);
  });

  test.each<[NewTrack['instrument'], string]>([
    ['drums', 'Drums'],
    ['bass', 'Bass'],
    ['guitar', 'Guitar'],
  ])('a %s track without a name is called %s', (instrument, name) => {
    const result = addTracks(exportNotation(PIANO_WITH_STRINGS), [{ instrument }]);

    expect(names(result)).toEqual(['Keys', name]);
  });

  test('a given name is used as it is, also with characters that XML reserves', () => {
    const result = addTracks(song, [{ instrument: 'guitar', name: 'Rhythm & <Lead> "2"' }]);

    expect(names(result).at(-1)).toBe('Rhythm & <Lead> "2"');
  });

  test('names may repeat', () => {
    const result = addTracks(song, [{ instrument: 'guitar', name: 'Guitar' }, { instrument: 'guitar', name: 'Guitar' }]);

    expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Guitar', 'Guitar']);
  });

  test.each<[NewTrack['instrument']]>([['drums'], ['bass'], ['guitar']])('a new %s track has one staff with one empty bar per bar of the song', (instrument) => {
    const result = addTracks(song, [{ instrument }]);

    const track = trackOf(result, NEW);
    expect(track.staves).toHaveLength(1);
    expect(track.staves[0]!.bars).toHaveLength(BARS);
    expect(readBars(result, { track: NEW, from: 1, to: BARS }).map((bar) => bar.voices)).toEqual(Array(BARS).fill(['']));
    expect(trackLine(result, NEW)).toMatch(/\| notes in bars none$/);
  });

  test('the bars of a new track have the time signature of the song at that bar', () => {
    const result = addTracks(song, [{ instrument: 'bass' }]);

    expect(readBars(result, { track: NEW, from: 1, to: BARS }).map((bar) => bar.timeSignature)).toEqual([
      '4/4',
      '4/4',
      '4/4',
      '4/4',
      '4/4',
      '3/4',
      '4/4',
    ]);
  });

  test('bar 6 of a new track takes three quarter notes and refuses four', () => {
    const result = addTracks(song, [{ instrument: 'bass' }]);

    const written = replaceBars(result, [{ track: NEW, from: 6, bars: [':4 0.4 0.4 0.4'] }]).bytes;
    const error = failure(() => replaceBars(result, [{ track: NEW, from: 6, bars: [':4 0.4 0.4 0.4 0.4'] }]));

    expect(changedCells(result, written)).toEqual([`track ${NEW} staff 1 bar 6`]);
    expect(error.code).toBe('wrong-bar-length');
  });

  test('the bar count, tempo, time signatures and key of the song stay', () => {
    const result = addTracks(song, [{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar' }]);

    expect(header(result)).toBe(header(song));
    expect(loadScore(result).masterBars).toHaveLength(BARS);
  });

  test('the existing tracks are described as before', () => {
    const result = addTracks(song, [{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar' }]);

    expect(trackLines(result).slice(0, EXISTING)).toEqual(trackLines(song));
  });

  test('does not modify the input', () => {
    const input = buildSong();
    const copy = input.slice();

    addTracks(input, [{ instrument: 'drums' }, { instrument: 'guitar' }]);

    expect(input).toEqual(copy);
  });
});

describe('a new drum track', () => {
  let result: Uint8Array;

  beforeAll(() => {
    result = addTracks(song, [{ instrument: 'drums' }]);
  });

  test('is a percussion track', () => {
    expect(staffOf(result, NEW).isPercussion).toBe(true);
  });

  test('lists its sounds the way inspect_score shows them', () => {
    const line = trackLine(result, NEW);

    expect(line).toMatch(new RegExp(`^${NEW}\\. Drums \\| drums, sounds: ("[^"]+" )*"[^"]+" \\| notes in bars none$`));
    for (const sound of ['"Kick (hit)"', '"Hi-Hat (closed)"', '"Crash high (hit)"']) expect(line).toContain(sound);
  });

  test('uses MIDI channel 9 for both channels', () => {
    expect(channels(result, NEW)).toEqual([9, 9]);
  });

  test('gets its sounds in a song that has no drums', () => {
    const added = addTracks(exportNotation(GUITAR_ONLY), [{ instrument: 'drums' }]);

    expect(staffOf(added, 2).isPercussion).toBe(true);
    expect(trackLine(added, 2)).toContain('"Kick (hit)"');
  });
});

describe('a new bass or guitar track', () => {
  test.each<[NewTrack['instrument']]>([['bass'], ['guitar']])('a %s is a tab track and not percussion', (instrument) => {
    const result = addTracks(song, [{ instrument }]);

    expect(staffOf(result, NEW).isStringed).toBe(true);
    expect(staffOf(result, NEW).isPercussion).toBe(false);
  });

  test.each<[NewTrack['instrument'], string[]]>([
    ['bass', ['G2', 'D2', 'A1', 'E1', 'B0']],
    ['guitar', ['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'B1', 'F#1']],
    ['guitar', ['C4', 'E2', 'Bb0']],
    ['bass', ['E2']],
  ])('a %s gets the given tuning %j from the highest string to the lowest', (instrument, tuning) => {
    const result = addTracks(song, [{ instrument, tuning }]);

    expect(tuningOf(result, NEW)).toEqual(pitches(tuning));
  });

  test('takes the lowest note C0 and the highest note G9', () => {
    const result = addTracks(song, [{ instrument: 'guitar', tuning: ['G9', 'C4', 'C0'] }]);

    expect(tuningOf(result, NEW)).toEqual([127, 60, 12]);
  });

  test('reads E2 as MIDI pitch 40 and C4 as 60', () => {
    const result = addTracks(song, [{ instrument: 'guitar', tuning: ['C4', 'E2', 'E2'] }]);

    expect(tuningOf(result, NEW)).toEqual([60, 40, 40]);
  });

  test('a sharp is shown by inspect_score as the flat of the same pitch', () => {
    const result = addTracks(song, [{ instrument: 'bass', tuning: ['A2', 'E2', 'B1', 'F#1'] }]);

    expect(trackLine(result, NEW)).toContain('strings 1-4: A2 E2 B1 Gb1');
  });

  test('a guitar without a tuning takes every string of the first guitar of the song', () => {
    const result = addTracks(song, [{ instrument: 'guitar' }]);

    expect(tuningOf(result, NEW)).toEqual(pitches(FIXTURE_GUITAR));
  });

  test('a bass without a tuning takes the lowest four strings of the first guitar an octave lower', () => {
    const result = addTracks(song, [{ instrument: 'bass' }]);

    expect(tuningOf(result, NEW)).toEqual(pitches(['F2', 'C2', 'G1', 'C1']));
    expect(trackLine(result, NEW)).toBe(`${NEW}. Bass | electricbassfinger, strings 1-4: F2 C2 G1 C1 | notes in bars none`);
  });

  test('a bass without a tuning next to a seven-string guitar has four strings', () => {
    const result = addTracks(exportNotation(SEVEN_STRINGS), [{ instrument: 'bass' }]);

    expect(tuningOf(result, 2)).toEqual(pitches(['D2', 'A1', 'E1', 'B0']));
  });

  test('a guitar without a tuning next to a seven-string guitar has seven strings', () => {
    const result = addTracks(exportNotation(SEVEN_STRINGS), [{ instrument: 'guitar' }]);

    expect(tuningOf(result, 2)).toEqual(pitches(['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'B1']));
  });

  test('a bass without a tuning next to a three-string guitar takes all three strings an octave lower', () => {
    const three = exportNotation('\\track "Guitar" \\staff {tabs} \\tuning (D4 A3 F3) \\instrument distortionguitar \\ts (4 4) :1 0.3 | :1 0.3');

    const result = addTracks(three, [{ instrument: 'bass' }, { instrument: 'guitar' }]);

    expect(tuningOf(three, 1)).toEqual(pitches(['D4', 'A3', 'F3']));
    expect(tuningOf(result, 2)).toEqual(pitches(['D3', 'A2', 'F2']));
    expect(tuningOf(result, 3)).toEqual(pitches(['D4', 'A3', 'F3']));
  });

  test('a guitar requested earlier in the same call is not the first guitar of the song', () => {
    const result = addTracks(exportNotation(DRUMS_ONLY), [
      { instrument: 'guitar', tuning: FIXTURE_GUITAR },
      { instrument: 'guitar' },
      { instrument: 'bass' },
    ]);

    expect(tuningOf(result, 2)).toEqual(pitches(FIXTURE_GUITAR));
    expect(tuningOf(result, 3)).toEqual(pitches(STANDARD_GUITAR));
    expect(tuningOf(result, 4)).toEqual(pitches(STANDARD_BASS));
    expect(programOf(result, 3)).toBe(25);
  });

  test('a guitar added by an earlier call is the first guitar of the song for the next call', () => {
    const first = addTracks(exportNotation(DRUMS_ONLY), [{ instrument: 'guitar', tuning: FIXTURE_GUITAR }]);

    const result = addTracks(first, [{ instrument: 'guitar' }, { instrument: 'bass' }]);

    expect(tuningOf(result, 3)).toEqual(pitches(FIXTURE_GUITAR));
    expect(tuningOf(result, 4)).toEqual(pitches(['F2', 'C2', 'G1', 'C1']));
  });

  test('a bass that comes before the guitar is not taken for the first guitar', () => {
    const result = addTracks(exportNotation(BASS_BEFORE_GUITAR), [{ instrument: 'guitar' }, { instrument: 'bass' }]);

    expect(tuningOf(result, 3)).toEqual(pitches(FIXTURE_GUITAR));
    expect(tuningOf(result, 4)).toEqual(pitches(['F2', 'C2', 'G1', 'C1']));
    expect(programOf(result, 3)).toBe(programOf(result, 2));
  });

  test.each([
    ['only drums', DRUMS_ONLY],
    ['a piano with strings', PIANO_WITH_STRINGS],
  ])('in a song with %s the defaults are standard tuning', (_, notation) => {
    const source = exportNotation(notation);

    const result = addTracks(source, [{ instrument: 'guitar' }, { instrument: 'bass' }]);

    expect(tuningOf(result, 2)).toEqual(pitches(STANDARD_GUITAR));
    expect(tuningOf(result, 3)).toEqual(pitches(STANDARD_BASS));
  });

  test('a new guitar has the instrument of the first guitar of the song', () => {
    const result = addTracks(song, [{ instrument: 'guitar' }]);

    expect(programOf(result, NEW)).toBe(programOf(song, 1));
    expect(trackLine(result, NEW)).toBe(`${NEW}. Guitar | distortionguitar, strings 1-6: D4 A3 F3 C3 G2 C2 | notes in bars none`);
  });

  test('a new guitar in a song without a guitar is a steel string acoustic', () => {
    const result = addTracks(exportNotation(DRUMS_ONLY), [{ instrument: 'guitar' }]);

    expect(programOf(result, 2)).toBe(25);
    expect(trackLine(result, 2)).toBe('2. Guitar | acousticguitarsteel, strings 1-6: E4 B3 G3 D3 A2 E2 | notes in bars none');
  });

  test('a new bass is a fingered electric bass', () => {
    const result = addTracks(exportNotation(DRUMS_ONLY), [{ instrument: 'bass' }]);

    expect(programOf(result, 2)).toBe(33);
    expect(trackLine(result, 2)).toBe('2. Bass | electricbassfinger, strings 1-4: G2 D2 A1 E1 | notes in bars none');
  });
});

describe('MIDI channels', () => {
  test('new basses and guitars get channels that nothing else uses', () => {
    const result = addTracks(song, [
      { instrument: 'guitar' },
      { instrument: 'drums' },
      { instrument: 'bass' },
      { instrument: 'guitar' },
    ]);

    const taken = [1, 2, 3].flatMap((track) => channels(song, track));
    const added = [4, 6, 7].flatMap((track) => channels(result, track));
    expect(added).not.toContain(9);
    expect(new Set(added).size).toBe(6);
    expect(added).toEqual(free(taken).slice(0, 6));
    expect(added.filter((channel) => taken.includes(channel))).toEqual([]);
    for (const channel of added) expect(channel).toBeGreaterThanOrEqual(0);
    for (const channel of added) expect(channel).toBeLessThanOrEqual(15);
    expect([1, 2, 3].map((track) => channels(result, track))).toEqual([1, 2, 3].map((track) => channels(song, track)));
    expect(channels(result, 5)).toEqual([9, 9]);
  });

  test('a song of guitars takes six more, refuses the seventh and still takes drums', () => {
    const start = exportNotation(GUITAR_ONLY);
    const guitar = [{ instrument: 'guitar' as const }];

    const full = Array.from({ length: 6 }).reduce<Uint8Array>((bytes) => addTracks(bytes, guitar), start);
    const error = failure(() => addTracks(full, guitar));
    const bassError = failure(() => addTracks(full, [{ instrument: 'bass' }]));
    const withDrums = addTracks(full, [{ instrument: 'drums' }]);

    expect(channels(start, 1)).toEqual([0, 1]);
    const used = Array.from({ length: 7 }, (_, i) => channels(full, i + 1));
    expect(new Set(used.flat()).size).toBe(14);
    expect(Math.max(...used.flat())).toBeLessThanOrEqual(15);
    expect(used.flat()).not.toContain(9);
    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('fewer than two free MIDI channels');
    expect(bassError.code).toBe('unsupported-file');
    expect(names(withDrums)).toHaveLength(8);
    expect(channels(withDrums, 8)).toEqual([9, 9]);
  });

  test('the tracks of one call count towards the limit', () => {
    const start = exportNotation(GUITAR_ONLY);

    const error = failure(() => addTracks(addTracks(start, Array(4).fill({ instrument: 'guitar' })), Array(4).fill({ instrument: 'guitar' })));

    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('fewer than two free MIDI channels');
  });
});

describe('what is written to the score', () => {
  const requested: NewTrack[] = [{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar' }];
  let result: Uint8Array;
  let tracks: string[];

  beforeAll(() => {
    result = addTracks(song, requested);
    tracks = newTracks(result, 3);
  });

  test('the new track elements are the last children of the track list in the order requested', () => {
    const { gpif } = openArchive(result);
    const all = elements(gpif, 'Track');

    expect(all).toHaveLength(EXISTING + 3);
    expect(all.slice(0, EXISTING)).toEqual(elements(openArchive(song).gpif, 'Track'));
    expect(tracks.map((track) => /<Name>(?:<!\[CDATA\[)?([^\]<]*)/.exec(track)?.[1])).toEqual(['Drums', 'Bass', 'Guitar']);
    expect(compact(gpif)).toContain(`${compact(all.at(-1)!)}</Tracks>`);
  });

  test.each<[string, number, string]>([
    ['drums', 4, 'Neutral'],
    ['a bass', 5, 'F4'],
    ['a guitar', 6, 'G2'],
  ])('every bar of %s is an empty bar with its clef', (_, number, clef) => {
    const bars = barsOfTrack(result, number);

    expect(bars).toHaveLength(BARS);
    for (const bar of bars) expect(bar).toMatch(new RegExp(`^<Bar id="[^"]+"><Clef>${clef}</Clef><Voices>-1 -1 -1 -1</Voices></Bar>$`));
  });

  test('a new drum track is stored on channel 9 with program 0', () => {
    expect(fileChannels(tracks[0]!)).toEqual([9, 9]);
    expect(fileProgram(tracks[0]!)).toBe('0');
  });

  test('a new bass is stored with program 33 and a new guitar with the program of the first guitar', () => {
    expect(fileProgram(tracks[1]!)).toBe('33');
    expect(fileProgram(tracks[2]!)).toBe(String(programOf(song, 1)));
    expect(programOf(song, 1)).toBeGreaterThanOrEqual(24);
    expect(programOf(song, 1)).toBeLessThanOrEqual(31);
  });

  test('a new guitar in a song without a guitar is stored with program 25', () => {
    const [guitar] = newTracks(addTracks(exportNotation(DRUMS_ONLY), [{ instrument: 'guitar' }]), 1);

    expect(fileProgram(guitar!)).toBe('25');
  });

  test('every new track is on the port of the first track of the song', () => {
    const moved = editGpif(song, (gpif) => gpif.replace('<Port>1</Port>', '<Port>0</Port>'));

    const onMoved = newTracks(addTracks(moved, requested), 3);

    expect(loadScore(song).tracks[0]!.playbackInfo.port).toBe(1);
    expect(loadScore(moved).tracks[0]!.playbackInfo.port).toBe(0);
    expect(tracks.map((track) => tag(connection(track), 'Port'))).toEqual(['1', '1', '1']);
    expect(onMoved.map((track) => tag(connection(track), 'Port'))).toEqual(['0', '0', '0']);
  });

  test.each<[number, string, number[]]>([
    [0, 'Undefined', []],
    [1, 'Bass', pitches(['C1', 'G1', 'C2', 'F2'])],
    [2, 'Guitar', pitches([...FIXTURE_GUITAR].reverse())],
  ])('the tuning of new track %i names the instrument %s and lists the pitches from the lowest string', (index, instrument, expected) => {
    const tuning = fileTuning(tracks[index]!);

    expect(tag(tuning, 'Instrument')).toBe(instrument);
    if (expected.length > 0) expect(ids(tag(tuning, 'Pitches')!).map(Number)).toEqual(expected);
  });

  test.each<[NewTrack['instrument'], string, string[]]>([
    ['bass', 'Bass', ['G2', 'D2', 'A1', 'E1', 'B0', 'F#0']],
    ['guitar', 'Guitar', ['G2', 'D2', 'A1', 'E1']],
    ['guitar', 'Guitar', ['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'B1', 'F#1']],
  ])('a %s is stored as %s whatever its number of strings', (instrument, stored, tuning) => {
    const [track] = newTracks(addTracks(song, [{ instrument, tuning }]), 1);

    expect(tag(fileTuning(track!), 'Instrument')).toBe(stored);
    expect(ids(tag(fileTuning(track!), 'Pitches')!).map(Number)).toEqual(pitches([...tuning].reverse()));
  });

  test('a bass and a guitar get the lowest free channels, the lower one first, and the file agrees with the loaded score', () => {
    const lowest = free([1, 2, 3].flatMap((track) => channels(song, track)));

    expect(fileChannels(tracks[1]!)).toEqual(lowest.slice(0, 2));
    expect(fileChannels(tracks[2]!)).toEqual(lowest.slice(2, 4));
    expect(channels(result, 5)).toEqual(lowest.slice(0, 2));
    expect(channels(result, 6)).toEqual(lowest.slice(2, 4));
  });

  test('channel 15 is used and the guitar after it is refused', () => {
    const start = editGpif(exportNotation(GUITAR_ONLY), (gpif) =>
      gpif.replace('<SecondaryChannel>1</SecondaryChannel>', '<SecondaryChannel>9</SecondaryChannel>'),
    );
    const guitar = [{ instrument: 'guitar' as const }];

    const full = Array.from({ length: 7 }).reduce<Uint8Array>((bytes) => addTracks(bytes, guitar), start);
    const error = failure(() => addTracks(full, guitar));

    expect(channels(start, 1)).toEqual([0, 9]);
    const expected = [[1, 2], [3, 4], [5, 6], [7, 8], [10, 11], [12, 13], [14, 15]];
    expect(newTracks(full, 7).map(fileChannels)).toEqual(expected);
    expect(Array.from({ length: 7 }, (_, i) => channels(full, i + 2))).toEqual(expected);
    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('fewer than two free MIDI channels');
  });

  test('a song stored with one channel per track on 0 to 10 still takes a bass on 11 and 12', () => {
    const guitars = Array.from({ length: 10 }, (_, i) => `\\track "Guitar ${i + 1}" \\staff {tabs} ${i === 0 ? '\\ts (4 4) ' : ''}:1 0.6 | :1 0.6`);
    const drums = '\\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults :1 "Kick (hit)" | :1 "Kick (hit)"';
    const stored = Array.from({ length: 11 }, (_, i) => [i, i] as const);
    const crowded = editGpif(exportNotation([...guitars.slice(0, 9), drums, guitars[9]!].join('\n')), (gpif) => storeChannels(gpif, stored));

    const result = addTracks(crowded, [{ instrument: 'bass' }]);
    const second = addTracks(result, [{ instrument: 'guitar' }]);
    const error = failure(() => addTracks(second, [{ instrument: 'guitar' }]));

    expect(elements(openArchive(crowded).gpif, 'Track').map(fileChannels)).toEqual(stored);
    expect(staffOf(crowded, 10).isPercussion).toBe(true);
    expect(fileChannels(newTracks(result, 1)[0]!)).toEqual([11, 12]);
    expect(fileChannels(newTracks(second, 1)[0]!)).toEqual([13, 14]);
    expect(error.message).toContain('fewer than two free MIDI channels');
    expect(changedCells(crowded, result)).toEqual([]);
  });

  test('a drum track stored on channel 10 keeps channel 10 away from new tracks', () => {
    const notation = `${GUITAR_ONLY}\n\\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults :1 r | :4 r r r | :1 r`;
    const source = editGpif(exportNotation(notation), (gpif) => storeChannels(gpif, [[0, 1], [10, 10]]));

    const result = addTracks(source, Array<NewTrack>(4).fill({ instrument: 'guitar' }));

    expect(elements(openArchive(source).gpif, 'Track').map(fileChannels)).toEqual([[0, 1], [10, 10]]);
    expect(newTracks(result, 4).map(fileChannels)).toEqual([[2, 3], [4, 5], [6, 7], [8, 11]]);
  });

  test('an empty channel element uses no channel', () => {
    const source = editGpif(exportNotation(GUITAR_ONLY), (gpif) => gpif.replace('<PrimaryChannel>0</PrimaryChannel>', '<PrimaryChannel/>'));

    const result = addTracks(source, [{ instrument: 'guitar' }]);

    expect(openArchive(source).gpif).toContain('<PrimaryChannel/>');
    expect(fileChannels(newTracks(result, 1)[0]!)).toEqual([0, 2]);
  });

  test('a track without a MIDI connection uses no channel', () => {
    const source = editGpif(exportNotation(GUITAR_ONLY), (gpif) => gpif.replace(/<MidiConnection>[\s\S]*?<\/MidiConnection>/, ''));

    const result = addTracks(source, [{ instrument: 'guitar' }]);

    expect(openArchive(source).gpif).not.toContain('<MidiConnection>');
    expect(fileChannels(newTracks(result, 1)[0]!)).toEqual([0, 1]);
  });

  test('one free channel is not enough for a bass, and drums are still added', () => {
    const start = editGpif(exportNotation(GUITAR_ONLY), (gpif) =>
      gpif.replace('<SecondaryChannel>1</SecondaryChannel>', '<SecondaryChannel>9</SecondaryChannel>'),
    );
    const almost = addTracks(addTracks(start, Array<NewTrack>(4).fill({ instrument: 'guitar' })), Array<NewTrack>(3).fill({ instrument: 'bass' }));

    const error = failure(() => addTracks(almost, [{ instrument: 'drums' }, { instrument: 'bass' }]));
    const withDrums = addTracks(almost, [{ instrument: 'drums' }]);

    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('fewer than two free MIDI channels');
    expect(names(withDrums)).toHaveLength(9);
  });
});

describe('what stays as it was', () => {
  const requested: NewTrack[] = [{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar', name: 'Lead' }];
  const before = openArchive(song);
  let result: Uint8Array;
  let after: ReturnType<typeof openArchive>;

  beforeAll(() => {
    result = addTracks(song, requested);
    after = openArchive(result);
  });

  test('every bar of every existing track reads the same', () => {
    expect(changedCells(song, result)).toEqual([]);
    expect([...cells(result)].slice(0, cells(song).size)).toEqual([...cells(song)]);
  });

  test('every other archive entry is byte for byte the same and none is added or removed', () => {
    const others = (entries: Readonly<Record<string, Uint8Array>>) =>
      Object.fromEntries(Object.entries(entries).filter(([name]) => ![SCORE, PARTS, LAYOUT].includes(name)));

    expect(Object.keys(after.entries).sort()).toEqual(Object.keys(before.entries).sort());
    expect(others(after.entries)).toEqual(others(before.entries));
    expect(after.entries['Content/Assets/backing.mp3']).toEqual(AUDIO);
  });

  test('the existing track definitions keep their text and the effect chain', () => {
    const tracks = elements(before.gpif, 'Track');

    expect(tracks).toHaveLength(EXISTING);
    for (const track of tracks) expect(after.gpif).toContain(track);
    expect(after.gpif).toContain('<Effect id="A05_DistorsionFuzz"><Parameters>0.8 0.5</Parameters></Effect>');
  });

  test.each(['Voice', 'Beat', 'Note', 'Rhythm'])('the pool of %ss keeps its text', (name) => {
    expect(pool(before.gpif, name)).toBeDefined();
    expect(pool(after.gpif, name)).toBe(pool(before.gpif, name));
  });

  test('every existing bar element keeps its text', () => {
    const bars = elements(before.gpif, 'Bar');

    expect(bars).toHaveLength(EXISTING * BARS);
    for (const bar of bars) expect(after.gpif).toContain(bar);
  });

  test.each<[string, NewTrack[], number]>([
    ['after one call', [], EXISTING + requested.length],
    ['after a second call', [{ instrument: 'guitar' }, { instrument: 'drums' }], EXISTING + requested.length + 2],
  ])('the score lists every track and every bar once %s', (_, more, count) => {
    const { gpif } = openArchive(more.length > 0 ? addTracks(result, more) : result);

    const listed = ids(/<MasterTrack>[\s\S]*?<Tracks>([^<]*)<\/Tracks>/.exec(gpif)![1]!);
    const trackIds = [...gpif.matchAll(/<Track id="([^"]*)"/g)].map((match) => match[1]!);
    const pooled = [...gpif.matchAll(/<Bar id="([^"]*)"/g)].map((match) => match[1]!);
    const perMasterBar = (gpif.match(/<MasterBar>[\s\S]*?<\/MasterBar>/g) ?? []).map((masterBar) =>
      ids(/<Bars>([^<]*)<\/Bars>/.exec(masterBar)![1]!),
    );
    const listedBars = perMasterBar.flat();

    expect(listed).toHaveLength(count);
    expect(new Set(listed).size).toBe(count);
    expect([...trackIds].sort()).toEqual([...listed].sort());
    expect(perMasterBar).toHaveLength(BARS);
    for (const bars of perMasterBar) expect(bars).toHaveLength(count);
    expect(new Set(listedBars).size).toBe(listedBars.length);
    expect(new Set(pooled).size).toBe(pooled.length);
    expect([...pooled].sort()).toEqual([...listedBars].sort());
  });
});

describe('score views', () => {
  const requested: NewTrack[] = [{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar' }];
  const K = requested.length;
  const before = openArchive(song).entries;
  let after: Readonly<Record<string, Uint8Array>>;

  beforeAll(() => {
    after = openArchive(addTracks(song, requested)).entries;
  });

  test('the fixture has one view of all tracks and one view per track', () => {
    const { views, length } = readViews(before[PARTS]!);

    expect(views.map((view) => view.flags.length)).toEqual([EXISTING, 1, 1, 1]);
    expect(length).toBe(before[PARTS]!.length);
    expect(before[LAYOUT]!.length).toBeGreaterThanOrEqual(6 + 2 * EXISTING);
  });

  test('the first view gains the new tracks and each new track gets its own view', () => {
    const old = readViews(before[PARTS]!);

    const { views, last, length } = readViews(after[PARTS]!);

    expect(views).toHaveLength(EXISTING + 1 + K);
    expect(views[0]).toEqual({ kind: old.views[0]!.kind, flags: [...old.views[0]!.flags, 1, 3, 3] });
    expect(views.slice(1, EXISTING + 1)).toEqual(old.views.slice(1));
    expect(views.slice(EXISTING + 1)).toEqual([
      { kind: 0, flags: [1] },
      { kind: 0, flags: [3] },
      { kind: 0, flags: [3] },
    ]);
    expect(last).toBe(old.last);
    expect(length).toBe(after[PARTS]!.length);
  });

  test('the layout grows by one 0xff per new track after the first view and after the old one-track views', () => {
    const old = [...before[LAYOUT]!];
    const added = Array<number>(K).fill(0xff);

    expect([...after[LAYOUT]!]).toEqual([
      ...old.slice(0, 6 + EXISTING),
      ...added,
      ...old.slice(6 + EXISTING, 6 + 2 * EXISTING),
      ...added,
      ...old.slice(6 + 2 * EXISTING),
    ]);
  });

  test('a second call extends the views of the first', () => {
    const twice = openArchive(addTracks(addTracks(song, requested), [{ instrument: 'drums' }])).entries;

    const { views } = readViews(twice[PARTS]!);

    expect(views.map((view) => view.flags.length)).toEqual([EXISTING + K + 1, ...Array<number>(EXISTING + K + 1).fill(1)]);
    expect(views[0]!.flags.slice(EXISTING)).toEqual([1, 3, 3, 1]);
    expect(twice[LAYOUT]!.length).toBe(before[LAYOUT]!.length + 2 * (K + 1));
  });

  test.each([
    ['no PartConfiguration', PARTS, LAYOUT],
    ['no LayoutConfiguration', LAYOUT, PARTS],
  ])('a file with %s keeps both entries as they are', (_, missing, kept) => {
    const source = withEntries(song, (entries) => Object.fromEntries(Object.entries(entries).filter(([name]) => name !== missing)));

    const result = openArchive(addTracks(source, requested)).entries;

    expect(result[missing]).toBeUndefined();
    expect(result[kept]).toEqual(before[kept]);
    expect(names(addTracks(source, requested))).toHaveLength(EXISTING + K);
  });
});

describe('score views of a song with two tab tracks', () => {
  const TWO = `\\track "Guitar" \\staff {tabs} \\ts (4 4) :1 0.6 | :1 0.6
\\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick :1 0.4 | :1 0.4`;
  const two = exportNotation(TWO);
  const entry = (bytes: Uint8Array, name: string) => hex(openArchive(bytes).entries[name]!);
  const withViews = (parts: string, layout: string) => withEntries(two, (entries) => ({ ...entries, [PARTS]: unhex(parts), [LAYOUT]: unhex(layout) }));

  test('the song starts with the standard views', () => {
    expect(entry(two, PARTS)).toBe(hex(unhex('00000003 | 00 00000002 02 02 | 00 00000001 02 | 00 00000001 02 | 00000001')));
    expect(entry(two, LAYOUT)).toBe(hex(unhex('00000004 00 00 | ff ff | ff ff')));
  });

  test('one drum track gives exactly the bytes of the example', () => {
    const result = addTracks(two, [{ instrument: 'drums' }]);

    expect(entry(result, PARTS)).toBe(
      hex(unhex('00000004 | 00 00000003 02 02 01 | 00 00000001 02 | 00 00000001 02 | 00 00000001 01 | 00000001')),
    );
    expect(entry(result, LAYOUT)).toBe(hex(unhex('00000004 00 00 | ff ff ff | ff ff ff')));
  });

  test('drums, a bass and a guitar get the flags 01, 03 and 03 in the order requested', () => {
    const result = addTracks(two, [{ instrument: 'bass' }, { instrument: 'drums' }, { instrument: 'guitar' }]);

    expect(entry(result, PARTS)).toBe(
      hex(
        unhex(
          '00000006 | 00 00000005 02 02 03 01 03 | 00 00000001 02 | 00 00000001 02 | 00 00000001 03 | 00 00000001 01 | 00 00000001 03 | 00000001',
        ),
      ),
    );
    expect(entry(result, LAYOUT)).toBe(hex(unhex('00000004 00 00 | ff ff ff ff ff | ff ff ff ff ff')));
  });

  test('the new layout bytes follow the bytes of their view and stand before the tail', () => {
    const source = withViews('00000003 | 00 00000002 02 02 | 00 00000001 02 | 00 00000001 02 | 00000001', '00000004 00 00 | ff 00 | 00 7f | 00 00 00 02');

    const result = addTracks(source, [{ instrument: 'drums' }, { instrument: 'bass' }]);

    expect(entry(result, LAYOUT)).toBe(hex(unhex('00000004 00 00 | ff 00 ff ff | 00 7f ff ff | 00 00 00 02')));
    expect(entry(result, PARTS)).toBe(
      hex(unhex('00000005 | 00 00000004 02 02 01 03 | 00 00000001 02 | 00 00000001 02 | 00 00000001 01 | 00 00000001 03 | 00000001')),
    );
  });

  test('the first byte of the old views, their flags and the last number keep their values', () => {
    const source = withViews('00000003 | 01 00000002 02 01 | 00 00000001 02 | 01 00000001 01 | 00000007', '00000004 00 00 | ff ff | ff ff');

    const result = addTracks(source, [{ instrument: 'guitar' }]);

    expect(entry(result, PARTS)).toBe(
      hex(unhex('00000004 | 01 00000003 02 01 03 | 00 00000001 02 | 01 00000001 01 | 00 00000001 03 | 00000007')),
    );
  });

  test.each<[string, number[]]>([
    ['the first view does not list every track', [1, 1, 1]],
    ['a view is missing', [2, 1]],
    ['there is a view too many', [2, 1, 1, 1]],
    ['a later view lists two tracks', [2, 1, 2]],
  ])('both entries stay as they are when %s, and the track is still added', (_, sizes) => {
    const parts = partConfiguration(sizes);
    const source = withEntries(two, (entries) => ({ ...entries, [PARTS]: parts }));

    const result = addTracks(source, [{ instrument: 'drums' }, { instrument: 'bass' }]);

    expect(entry(result, PARTS)).toBe(hex(parts));
    expect(entry(result, LAYOUT)).toBe(entry(two, LAYOUT));
    expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Bass']);
    expect(elements(openArchive(result).gpif, 'Track')).toHaveLength(4);
  });

  test.each<[string, Uint8Array]>([
    ['is empty', new Uint8Array(0)],
    ['has fewer than 4 bytes', Uint8Array.from([0, 0, 3])],
    ['is cut off inside a view', partConfiguration([2, 1, 1]).slice(0, 7)],
    ['is cut off before its last number', partConfiguration([2, 1, 1]).slice(0, -4)],
    ['is cut off inside its last number', partConfiguration([2, 1, 1]).slice(0, -2)],
  ])('both entries stay as they are when PartConfiguration %s, and no error is thrown', (_, parts) => {
    const source = withEntries(two, (entries) => ({ ...entries, [PARTS]: parts }));

    const result = addTracks(source, [{ instrument: 'drums' }, { instrument: 'bass' }]);

    expect(entry(result, PARTS)).toBe(hex(parts));
    expect(entry(result, LAYOUT)).toBe(entry(two, LAYOUT));
    expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Bass']);
  });

  test.each<[string, string]>([
    ['3 bytes', '00 00 00'],
    ['one byte less than the header and two bytes per track', '00000004 00 00 | ff ff | ff'],
  ])('both entries stay as they are when LayoutConfiguration has %s', (_, layout) => {
    const source = withEntries(two, (entries) => ({ ...entries, [LAYOUT]: unhex(layout) }));

    const result = addTracks(source, [{ instrument: 'drums' }, { instrument: 'bass' }]);

    expect(entry(result, PARTS)).toBe(entry(two, PARTS));
    expect(entry(result, LAYOUT)).toBe(hex(unhex(layout)));
    expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Bass']);
  });

  describe('with the view list of Guitar Pro in the score', () => {
    const listed = (viewIds: number[]) => editGpif(two, (gpif) => withScoreViews(gpif, viewIds));
    const idsOf = (bytes: Uint8Array) => [...scoreViews(bytes)!.matchAll(/<ScoreView id="([^"]*)"\/>/g)].map((match) => match[1]!);

    test.each<[number[]]>([[[0, 1, 2]], [[1, 2, 3]], [[0, 1, 3]], [[7, 3, 12]]])('one view with an unused id is appended per new track to the ids %j', (viewIds) => {
      const source = listed(viewIds);

      const result = addTracks(source, [{ instrument: 'drums' }, { instrument: 'bass' }]);

      const after = idsOf(result);
      expect(after).toHaveLength(5);
      expect(after.slice(0, 3)).toEqual(viewIds.map(String));
      expect(new Set(after).size).toBe(5);
      for (const id of after.slice(3)) expect(id).toMatch(/^\d+$/);
      expect(scoreViews(result)!.startsWith(scoreViews(source)!.replace('</ScoreViews>', ''))).toBe(true);
      expect(compact(scoreViews(result)!)).toMatch(/^<ScoreViews>(<ScoreView id="\d+"\/>){5}<\/ScoreViews>$/);
      expect(readViews(openArchive(result).entries[PARTS]!).views).toHaveLength(5);
      expect(compact(openArchive(result).gpif)).toMatch(/<\/ScoreViews><\/GPIF>$/);
      expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Bass']);
    });

    test('a second call appends again', () => {
      const result = addTracks(addTracks(listed([0, 1, 3]), [{ instrument: 'drums' }]), [{ instrument: 'guitar' }]);

      expect(idsOf(result)).toHaveLength(5);
      expect(new Set(idsOf(result)).size).toBe(5);
      expect(idsOf(result).slice(0, 3)).toEqual(['0', '1', '3']);
      expect(readViews(openArchive(result).entries[PARTS]!).views).toHaveLength(5);
    });

    test.each<[string, number[]]>([
      ['2 ids', [0, 1]],
      ['4 ids', [0, 1, 2, 3]],
    ])('nothing about views is changed when the list has %s for three views', (_, viewIds) => {
      const source = listed(viewIds);

      const result = addTracks(source, [{ instrument: 'drums' }, { instrument: 'bass' }]);

      expect(scoreViews(result)).toBe(scoreViews(source));
      expect(entry(result, PARTS)).toBe(entry(two, PARTS));
      expect(entry(result, LAYOUT)).toBe(entry(two, LAYOUT));
      expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums', 'Bass']);
    });

    test.each<[string, (entries: Record<string, Uint8Array>) => Record<string, Uint8Array>]>([
      ['PartConfiguration is missing', ({ [PARTS]: _, ...rest }) => rest],
      ['LayoutConfiguration is missing', ({ [LAYOUT]: _, ...rest }) => rest],
      ['PartConfiguration is cut off', (entries) => ({ ...entries, [PARTS]: entries[PARTS]!.slice(0, 7) })],
      ['LayoutConfiguration is too short', (entries) => ({ ...entries, [LAYOUT]: entries[LAYOUT]!.slice(0, 3) })],
      ['the first view lists one track', (entries) => ({ ...entries, [PARTS]: partConfiguration([1, 1, 1]) })],
      ['a later view lists two tracks', (entries) => ({ ...entries, [PARTS]: partConfiguration([2, 1, 2]) })],
    ])('the list keeps its text when %s', (_, change) => {
      const source = withEntries(listed([0, 1, 3]), change);

      const result = addTracks(source, [{ instrument: 'drums' }]);

      expect(scoreViews(result)).toBe(scoreViews(source));
      expect(openArchive(result).entries[PARTS]).toEqual(openArchive(source).entries[PARTS]);
      expect(openArchive(result).entries[LAYOUT]).toEqual(openArchive(source).entries[LAYOUT]);
      expect(names(result)).toEqual(['Guitar', 'Bass', 'Drums']);
    });
  });

  test('a song without the view list gets none, and no entry for the new views', () => {
    const result = addTracks(two, [{ instrument: 'drums' }, { instrument: 'guitar' }]);

    expect(openArchive(two).gpif).not.toContain('ScoreView');
    expect(openArchive(result).gpif).not.toContain('ScoreView');
    expect(readViews(openArchive(result).entries[PARTS]!).views).toHaveLength(5);
    expect(Object.keys(openArchive(result).entries).sort()).toEqual(Object.keys(openArchive(two).entries).sort());
    expect(Object.keys(openArchive(result).entries).filter((name) => /\.gps[vs]$/.test(name))).toEqual([]);
  });

  test('the standard views written with the helper are extended', () => {
    const source = withEntries(two, (entries) => ({ ...entries, [PARTS]: partConfiguration([2, 1, 1]) }));

    const result = addTracks(source, [{ instrument: 'drums' }]);

    expect(readViews(openArchive(result).entries[PARTS]!).views.map((view) => view.flags)).toEqual([[2, 2, 1], [2], [2], [1]]);
  });
});

describe('the differences between the song and the version with new tracks', () => {
  const differences = (before: Uint8Array, after: Uint8Array) => trackLinesOf(describeDifferences(loadScore(before), loadScore(after)));

  test('a new track with the name of an existing track is reported as new', () => {
    const before = exportNotation(GUITAR_ONLY);

    const after = addTracks(before, [{ instrument: 'guitar' }]);

    expect(differences(before, after)).toEqual(['Track 2 Guitar: new']);
  });

  test('every new track is reported as new and the existing tracks are not listed', () => {
    const after = addTracks(song, [{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar', name: 'Lead' }, { instrument: 'guitar' }]);

    expect(differences(song, after)).toEqual(['Track 4 Drums: new', 'Track 5 Bass: new', 'Track 6 Lead: new', 'Track 7 Guitar: new']);
  });

  test('a changed bar of an existing track is still reported next to the new tracks', () => {
    const added = addTracks(song, [{ instrument: 'bass' }]);

    const after = replaceBars(added, [{ track: 2, from: 2, bars: [':1 3.4'] }]).bytes;

    expect(differences(song, after)).toEqual(['Track 2 Bass: bars 2', 'Track 4 Bass: new']);
  });
});

describe('writing into the new tracks', () => {
  let added: Uint8Array;
  let written: Uint8Array;
  const KIT = 4;
  const BASS = 5;
  const GUITAR = 6;
  const edits = [
    { track: KIT, from: 2, bars: [':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"'] },
    { track: BASS, from: 2, bars: [':4 3.1 5.2 0.3 7.4'] },
    { track: GUITAR, from: 3, bars: [':2 5.1 7.6'] },
  ];

  beforeAll(() => {
    added = addTracks(song, [{ instrument: 'drums', name: 'Kit' }, { instrument: 'bass' }, { instrument: 'guitar' }]);
    written = replaceBars(added, edits).bytes;
  });

  test('drums are written by sound name', () => {
    expect(read(written, KIT, 2)).toBe(read(song, 3, 1));
    expect(read(written, KIT, 2)).toMatch(/"Kick \(hit\).*"Snare \(hit\).*"Kick \(hit\).*"Snare \(hit\)/);
    expect(read(replaceBars(written, [{ track: KIT, from: 4, bars: [':1 "Crash high (hit)"'] }]).bytes, KIT, 4)).toBe(read(song, 3, 7));
    expect(staffOf(written, KIT).bars[1]!.voices[0]!.beats.map((beat) => beat.notes.length)).toEqual([1, 1, 1, 1]);
  });

  test('a bass is written as fret and string with string 1 the highest', () => {
    const notes = staffOf(written, BASS).bars[1]!.voices[0]!.beats.map((beat) => beat.notes[0]!.realValue);

    expect(notes).toEqual([pitch('F2') + 3, pitch('C2') + 5, pitch('G1'), pitch('C1') + 7]);
    expect(read(written, BASS, 2)).toMatch(/3\.1.*5\.2.*0\.3.*7\.4/);
  });

  test('a guitar is written as fret and string', () => {
    const notes = staffOf(written, GUITAR).bars[2]!.voices[0]!.beats.map((beat) => beat.notes[0]!.realValue);

    expect(notes).toEqual([pitch('D4') + 5, pitch('C2') + 7]);
  });

  test('a string the new bass does not have is refused', () => {
    const error = failure(() => replaceBars(added, [{ track: BASS, from: 2, bars: [':1 0.5'] }]));

    expect(error.problems[0]).toMatch(new RegExp(`^Track ${BASS}, bar 2, column \\d+: Note string is out of range`));
  });

  test('only the written bars change', () => {
    expect(changedCells(added, written)).toEqual([
      `track ${KIT} staff 1 bar 2`,
      `track ${BASS} staff 1 bar 2`,
      `track ${GUITAR} staff 1 bar 3`,
    ]);
    expect(changedCells(song, written)).toEqual([]);
    expect(read(written, KIT, 1)).toBe('');
    expect(read(written, GUITAR, BARS)).toBe('');
  });

  test('tracks can be added to the result and the earlier tracks keep their notes', () => {
    const again = addTracks(written, [{ instrument: 'guitar', name: 'Second' }, { instrument: 'drums' }]);

    expect(names(again)).toEqual(['Guitar', 'Bass', 'Drums', 'Kit', 'Bass', 'Guitar', 'Second', 'Drums']);
    expect(changedCells(written, again)).toEqual([]);
    expect(read(again, KIT, 2)).toBe(read(written, KIT, 2));
    expect(read(again, BASS, 2)).toBe(read(written, BASS, 2));
    expect(readBars(again, { track: 7, from: 1, to: BARS }).map((bar) => bar.voices)).toEqual(Array(BARS).fill(['']));
    expect(readBars(again, { track: 8, from: 1, to: BARS }).map((bar) => bar.voices)).toEqual(Array(BARS).fill(['']));
  });

  test('the tracks of a second call can be written too', () => {
    const again = addTracks(written, [{ instrument: 'bass', tuning: ['G2', 'D2', 'A1', 'E1', 'B0'] }]);

    const result = replaceBars(again, [{ track: 7, from: 6, bars: [':4 0.5 2.5 3.5'] }]).bytes;

    expect(changedCells(again, result)).toEqual(['track 7 staff 1 bar 6']);
    expect(staffOf(result, 7).bars[5]!.voices[0]!.beats.map((beat) => beat.notes[0]!.realValue)).toEqual([
      pitch('B0'),
      pitch('B0') + 2,
      pitch('B0') + 3,
    ]);
  });
});

describe('refusals of addTracks', () => {
  describe('next to a guitar whose lowest string is B0', () => {
    const LOW = ['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'B1', 'B0'];
    const low = exportNotation(
      `\\track "Guitar" \\staff {tabs} \\tuning (${LOW.join(' ')}) \\instrument distortionguitar \\ts (4 4) :1 0.8 | :1 0.8`,
    );

    test('the song has that guitar', () => {
      expect(tuningOf(low, 1)).toEqual(pitches(LOW));
    });

    test('a bass without a tuning is refused, because its strings would be too low', () => {
      const errors = [
        failure(() => addTracks(low, [{ instrument: 'bass' }])),
        failure(() => addTracks(low, [{ instrument: 'drums' }, { instrument: 'bass', name: 'Low' }])),
      ];

      for (const error of errors) {
        expect(error.code).toBe('invalid-target');
        expect(error.message).toContain('are too low for a bass. Give the tuning of the bass.');
      }
    });

    test('the same bass with a tuning is added', () => {
      const result = addTracks(low, [{ instrument: 'bass', tuning: STANDARD_BASS }]);

      expect(names(result)).toEqual(['Guitar', 'Bass']);
      expect(tuningOf(result, 2)).toEqual(pitches(STANDARD_BASS));
    });

    test('a guitar without a tuning still copies the guitar', () => {
      const result = addTracks(low, [{ instrument: 'guitar' }]);

      expect(tuningOf(result, 2)).toEqual(pitches(LOW));
    });
  });

  test('an empty request is refused', () => {
    const error = failure(() => addTracks(song, []));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('There is no track to add.');
  });

  test('a tuning for drums is refused', () => {
    const error = failure(() => addTracks(song, [{ instrument: 'bass' }, { instrument: 'drums', tuning: ['E2', 'A1', 'D1'] }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('These tracks cannot be added:');
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('tracks[1]: drums have no strings');
  });

  test.each(['A', 'H1', 'e2', 'E22', 'E-1', '', 'E#b2', 'E 2'])('the tuning entry "%s" is refused and named', (entry) => {
    const error = failure(() => addTracks(song, [{ instrument: 'guitar', tuning: ['E4', entry, 'E2'] }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('These tracks cannot be added:');
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('tracks[0]');
    expect(error.problems[0]).toContain('such as E2 or F#1');
    expect(error.problems[0]!.split('Not valid:')[1]).toContain(entry);
  });

  test.each(['Cb0', 'G#9', 'A9', 'B9'])('the tuning entry "%s" outside C0 to G9 is refused and named', (entry) => {
    const error = failure(() => addTracks(song, [{ instrument: 'bass', tuning: ['E2', entry] }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('These tracks cannot be added:');
    expect(error.problems[0]).toContain('tracks[0]');
    expect(error.problems[0]).toContain('such as E2 or F#1');
    expect(error.problems[0]!.split('Not valid:')[1]).toContain(entry);
    expect(error.problems[0]!.split('Not valid:')[1]).not.toContain('E2');
  });

  test.each<[string, string]>([
    ['a null character', 'Lead\u0000'],
    ['the control character U+0001', 'Le\u0001ad'],
    ['a tab', 'Lead\tGuitar'],
    ['a line break', 'Lead\nGuitar'],
    ['a carriage return', 'Lead\rGuitar'],
    ['U+FFFE', 'Lead\ufffe'],
    ['U+FFFF', '\uffffLead'],
    ['the first half of a surrogate pair', 'Lead\ud83c'],
    ['the second half of a surrogate pair', '\udfb8Lead'],
  ])('a name with %s is refused', (_, name) => {
    const error = failure(() => addTracks(song, [{ instrument: 'drums' }, { instrument: 'guitar', name }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('These tracks cannot be added:');
    expect(error.problems).toHaveLength(1);
    expect(error.problems[0]).toContain('tracks[1]: the name must not contain ]]> or control characters');
  });

  test('a name with a whole surrogate pair is used as it is', () => {
    const name = `Lead ${String.fromCodePoint(0x1f3b8)}`;

    const result = addTracks(song, [{ instrument: 'guitar', name }]);

    expect(names(result).at(-1)).toBe(name);
  });

  test('every invalid tuning entry of a track is named and the valid ones are not', () => {
    const error = failure(() => addTracks(song, [{ instrument: 'bass', tuning: ['H1', 'G2', 'e2', 'D1'] }]));

    const named = error.problems[0]!.split('Not valid:')[1]!;
    expect(named).toContain('H1');
    expect(named).toContain('e2');
    expect(named).not.toContain('G2');
    expect(named).not.toContain('D1');
  });

  test.each<[NewTrack['instrument']]>([['bass'], ['guitar']])('an empty tuning for a %s is refused', (instrument) => {
    const error = failure(() => addTracks(song, [{ instrument, tuning: [] }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('These tracks cannot be added:');
    expect(error.problems[0]).toContain('tracks[0]: tuning needs at least one string');
  });

  test('a name that would end the name element early is refused', () => {
    const error = failure(() => addTracks(song, [{ instrument: 'guitar', name: 'Lead ]]> Rhythm' }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('These tracks cannot be added:');
    expect(error.problems[0]).toContain('tracks[0]: the name must not contain ]]> or control characters');
  });

  test('the problems of several tracks are reported together', () => {
    const error = failure(() =>
      addTracks(song, [
        { instrument: 'drums', tuning: ['E2', 'A1', 'D1'] },
        { instrument: 'guitar' },
        { instrument: 'bass', tuning: ['H1', 'E2'] },
        { instrument: 'guitar', name: ']]>' },
      ]),
    );

    expect(error.code).toBe('invalid-target');
    expect(error.problems).toHaveLength(3);
    expect(error.problems.some((problem) => problem.includes('tracks[0]: drums have no strings'))).toBe(true);
    expect(error.problems.some((problem) => problem.includes('tracks[2]') && problem.includes('H1'))).toBe(true);
    expect(error.problems.some((problem) => problem.includes('tracks[3]: the name must not contain ]]>'))).toBe(true);
    expect(error.problems.some((problem) => problem.includes('tracks[1]'))).toBe(false);
  });

  test('a file older than Guitar Pro 7 is refused', () => {
    const error = failure(() => addTracks(new TextEncoder().encode('FICHIER GUITAR PRO v5.10'), [{ instrument: 'drums' }]));

    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('Only Guitar Pro 7 and 8 files (.gp) can be edited.');
  });

  test('a file that is not a zip is refused before an invalid request is looked at', () => {
    const old = new TextEncoder().encode('FICHIER GUITAR PRO v5.10');

    const errors = [
      failure(() => addTracks(old, [])),
      failure(() => addTracks(old, [{ instrument: 'drums', tuning: ['H1'] }])),
    ];

    for (const error of errors) {
      expect(error.code).toBe('unsupported-file');
      expect(error.message).toContain('Only Guitar Pro 7 and 8 files (.gp) can be edited.');
    }
  });

  test('a truncated file is refused as damaged', () => {
    const error = failure(() => addTracks(song.slice(0, song.length / 2), [{ instrument: 'drums' }]));

    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('The file is damaged or cannot be unpacked:');
  });

  test('an archive without a score is refused', () => {
    const empty = withEntries(song, (entries) => Object.fromEntries(Object.entries(entries).filter(([name]) => name !== SCORE)));

    const error = failure(() => addTracks(empty, [{ instrument: 'drums' }]));

    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('has no Content/score.gpif');
  });

  test.each([
    ['two strings', ['E2', 'A1']],
    ['twelve strings', ['E4', 'E4', 'B3', 'B3', 'G3', 'G3', 'D3', 'D3', 'A2', 'A2', 'E2', 'E2']],
  ])('a tuning of %s is accepted, because the limits belong to the command', (_, tuning) => {
    const result = addTracks(song, [{ instrument: 'guitar', tuning }]);

    expect(tuningOf(result, NEW)).toEqual(pitches(tuning));
  });

  test('more than four tracks and a long name are accepted, because the limits belong to the command', () => {
    const name = 'x'.repeat(60);

    const result = addTracks(song, [...Array<NewTrack>(5).fill({ instrument: 'drums' }), { instrument: 'drums', name }]);

    expect(names(result)).toHaveLength(EXISTING + 6);
    expect(names(result).at(-1)).toBe(name);
  });

  test('an archive whose score cannot be read is refused', () => {
    const broken = zipSync({ ...unzipSync(song), [SCORE]: strToU8('<GPIF><Score></Score></GPIF>') });

    const error = failure(() => addTracks(broken, [{ instrument: 'drums' }]));

    expect(error.code).toBe('unsupported-file');
    expect(error.message).toContain('The score could not be read:');
  });
});

describe('add_track', () => {
  const TEXT = 'A sufficiently long description of the song for the brief.';
  const operation = OPERATIONS.find((o) => o.name === 'add_track')!;
  let folder: string;
  let path: string;
  const version = (number = 2) => join(folder, `song-v${number}.gp`);

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'guitarpro-add-track-'));
    path = join(folder, 'song.gp');
    await writeFile(path, song);
  });

  afterEach(() => rm(folder, { recursive: true }));

  async function run(name: string, input: Record<string, unknown>) {
    const found = OPERATIONS.find((o) => o.name === name)!;
    return String(await (found.run as (args: unknown) => unknown)(found.schema.parse(input)));
  }

  const listing = async () => (await readdir(folder)).sort();
  const add = (tracks: unknown[], file = path) => run('add_track', { path: file, tracks });
  const inspect = (file: string) => run('inspect_score', { path: file });
  const saveBrief = (file: string, extra: Record<string, unknown> = {}) =>
    run('save_song_brief', { path: file, form: TEXT, feel: TEXT, roles: TEXT, harmony: TEXT, style: TEXT, ...extra });
  const write = (file: string, track: number, bar: string) =>
    run('replace_bars', {
      path: file,
      edits: [{ track, from: 2, bars: [bar] }],
      intent: { request: 'write the new track', basis: 'request_is_concrete', plan: TEXT, expect: [{ measure: 'hit_rate', track, change: 'up' }] },
    });

  async function refusal(attempt: () => Promise<string>): Promise<EditError> {
    const before = await listing();
    const error = await attempt().then(
      (text) => Promise.reject(new Error(`Expected a refusal, but got: ${text}`)),
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(EditError);
    expect(await listing()).toEqual(before);
    return error as EditError;
  }

  test('adds a version', () => {
    expect(operation.effect).toBe('adds a version');
  });

  test('saves the next version next to the song and leaves the song alone', async () => {
    const answer = await add([{ instrument: 'drums' }]);

    expect(await listing()).toEqual(['song-v2.gp', 'song.gp']);
    expect(new Uint8Array(await readFile(path))).toEqual(song);
    expect(answer.split('\n')[0]).toBe(`Saved ${version()}`);
    expect(names(await readFile(version()))).toEqual(['Guitar', 'Bass', 'Drums', 'Drums']);
    expect(changedCells(song, await readFile(version()))).toEqual([]);
  });

  test('answers with one line per new track as inspect_score shows it', async () => {
    const answer = await add([{ instrument: 'drums' }, { instrument: 'bass' }]);

    const lines = answer.split('\n');
    const shown = (await inspect(version())).split('\n');
    const described = (number: number) => shown.find((line) => line.startsWith(`${number}. `))!.split(' | ')[1]!;
    expect(lines).toEqual([
      `Saved ${version()}`,
      `Track 4: Drums, ${described(4)}`,
      'Track 5: Bass, electricbassfinger, strings 1-4: F2 C2 G1 C1',
      'The new bars are empty. Write them with replace_bars.',
    ]);
    expect(lines[1]).toMatch(/^Track 4: Drums, drums, sounds: "/);
    expect(lines[1]).toContain('"Kick (hit)"');
    expect(described(5)).toBe('electricbassfinger, strings 1-4: F2 C2 G1 C1');
  });

  test('describes a guitar with a given name and tuning in the answer', async () => {
    const answer = await add([{ instrument: 'guitar', name: 'Lead', tuning: ['E4', 'B3', 'G3', 'D3', 'A2', 'E2', 'B1'] }]);

    expect(answer.split('\n')[1]).toBe('Track 4: Lead, distortionguitar, strings 1-7: E4 B3 G3 D3 A2 E2 B1');
  });

  test('inspect_score shows the new tracks with no notes', async () => {
    await add([{ instrument: 'drums' }, { instrument: 'guitar' }]);

    const shown = await inspect(version());

    expect(shown).toMatch(/^4\. Drums \| drums, sounds: .* \| notes in bars none$/m);
    expect(shown).toMatch(/^5\. Guitar \| distortionguitar, strings 1-6: D4 A3 F3 C3 G2 C2 \| notes in bars none$/m);
  });

  test('trims the spaces around a name', async () => {
    const answer = await add([{ instrument: 'guitar', name: '  Lead  ' }]);

    expect(answer.split('\n')[1]).toMatch(/^Track 4: Lead, /);
    expect(names(await readFile(version())).at(-1)).toBe('Lead');
  });

  test('adds four tracks in one call', async () => {
    await add([{ instrument: 'drums' }, { instrument: 'bass' }, { instrument: 'guitar' }, { instrument: 'guitar' }]);

    expect(names(await readFile(version()))).toEqual(['Guitar', 'Bass', 'Drums', 'Drums', 'Bass', 'Guitar', 'Guitar']);
  });

  test('adds to a version and saves the one after it', async () => {
    await add([{ instrument: 'drums' }]);

    const answer = await add([{ instrument: 'bass' }], version());

    expect(answer.split('\n')[0]).toBe(`Saved ${version(3)}`);
    expect(answer.split('\n')[1]).toMatch(/^Track 5: Bass, /);
    expect(names(await readFile(version(3)))).toEqual(['Guitar', 'Bass', 'Drums', 'Drums', 'Bass']);
  });

  test('says nothing about a brief when there is none', async () => {
    expect(await add([{ instrument: 'drums' }])).not.toMatch(/brief/i);
  });

  test('a refusal of the tracks saves nothing', async () => {
    const error = await refusal(() => add([{ instrument: 'drums', tuning: ['E2', 'A1', 'D1'] }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('tracks[0]: drums have no strings');
  });

  test('a bad note name is refused and saves nothing', async () => {
    const error = await refusal(() => add([{ instrument: 'bass', tuning: ['G2', 'D2', 'A1', 'H1'] }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('such as E2 or F#1');
  });

  test('a path that is not a Guitar Pro file is refused', async () => {
    const other = join(folder, 'song.txt');
    await writeFile(other, song);

    const error = await refusal(() => add([{ instrument: 'drums' }], other));

    expect(error.code).toBe('unsupported-file');
  });

  describe('input', () => {
    const drums = { instrument: 'drums' };
    const parse = (input: Record<string, unknown>) => operation.schema.parse({ path: '/tmp/song.gp', ...input });

    test.each<[string, unknown[]]>([
      ['one track', [drums]],
      ['four tracks', [drums, drums, drums, drums]],
      ['a name of one character', [{ instrument: 'guitar', name: 'A' }]],
      ['a name of 40 characters', [{ instrument: 'guitar', name: 'x'.repeat(40) }]],
      ['a name of 40 characters between spaces', [{ instrument: 'guitar', name: `  ${'x'.repeat(40)}  ` }]],
      ['a tuning of 3 strings', [{ instrument: 'bass', tuning: ['G2', 'D2', 'A1'] }]],
      ['a tuning of 10 strings', [{ instrument: 'guitar', tuning: Array(10).fill('E2') }]],
    ])('accepts %s', (_, tracks) => {
      expect(() => parse({ tracks })).not.toThrow();
    });

    test.each<[string, Record<string, unknown>]>([
      ['no tracks field', {}],
      ['no tracks', { tracks: [] }],
      ['five tracks', { tracks: [drums, drums, drums, drums, drums] }],
      ['a track without an instrument', { tracks: [{ name: 'Lead' }] }],
      ['an instrument that is not offered', { tracks: [{ instrument: 'piano' }] }],
      ['an instrument in upper case', { tracks: [{ instrument: 'Drums' }] }],
      ['an empty name', { tracks: [{ instrument: 'guitar', name: '' }] }],
      ['a name of spaces', { tracks: [{ instrument: 'guitar', name: '   ' }] }],
      ['a name of 41 characters', { tracks: [{ instrument: 'guitar', name: 'x'.repeat(41) }] }],
      ['a tuning of 2 strings', { tracks: [{ instrument: 'bass', tuning: ['G2', 'D2'] }] }],
      ['an empty tuning', { tracks: [{ instrument: 'bass', tuning: [] }] }],
      ['a tuning of 11 strings', { tracks: [{ instrument: 'guitar', tuning: Array(11).fill('E2') }] }],
      ['a missing path', { path: undefined, tracks: [drums] }],
    ])('rejects %s', (_, input) => {
      expect(() => parse(input)).toThrow();
    });

    test.each<[string, Record<string, unknown>]>([
      ['at the top level', { tracks: [drums], volume: 3 }],
      ['inside a track', { tracks: [{ instrument: 'guitar', volume: 3 }] }],
    ])('rejects an unknown key %s and names it', (_, input) => {
      expect(() => parse(input)).toThrow(/volume/);
    });
  });

  test('compare_scores reports the new tracks as new', async () => {
    await add([{ instrument: 'guitar' }, { instrument: 'drums', name: 'Kit' }]);

    const answer = await run('compare_scores', { before: path, after: version() });

    expect(trackLinesOf(answer)).toEqual(['Track 4 Guitar: new', 'Track 5 Kit: new']);
  });

  test.each([
    ['a note below C0', ['E2', 'A1', 'Cb0']],
    ['a note above G9', ['B9', 'E2', 'A1']],
  ])('a tuning with %s is refused and saves nothing', async (_, tuning) => {
    const error = await refusal(() => add([{ instrument: 'bass', tuning }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('such as E2 or F#1');
  });

  test('a name with a line break is refused and saves nothing', async () => {
    const error = await refusal(() => add([{ instrument: 'guitar', name: 'Lead\nGuitar' }]));

    expect(error.code).toBe('invalid-target');
    expect(error.message).toContain('tracks[0]: the name must not contain ]]> or control characters');
  });

  describe('with a brief saved before', () => {
    beforeEach(async () => {
      await saveBrief(path);
    });

    test('says for one track that the brief does not describe it and that replace_bars refuses', async () => {
      const lines = (await add([{ instrument: 'drums' }])).split('\n');

      expect(lines).toHaveLength(4);
      expect(lines[2]).toBe('The new bars are empty. Write them with replace_bars.');
      expect(lines[3]).toMatch(/^The brief does not describe the new track yet\./);
      expect(lines[3]).toContain('save_song_brief');
      expect(lines[3]).toContain('replacesExisting');
      expect(lines[3]).toMatch(/replace_bars refuses until then\.$/);
    });

    test('says for several tracks that the brief does not describe them', async () => {
      const lines = (await add([{ instrument: 'drums' }, { instrument: 'bass' }])).split('\n');

      expect(lines).toHaveLength(5);
      expect(lines[4]).toMatch(/^The brief does not describe the new tracks yet\./);
      expect(lines[4]).toContain('save_song_brief');
      expect(lines[4]).toContain('replacesExisting');
    });

    test('inspect_score calls the brief outdated for the new version', async () => {
      await add([{ instrument: 'drums' }]);

      expect(await inspect(version())).toContain('The saved brief is outdated because tracks or bars were added or removed.');
      expect(await inspect(path)).not.toContain('The saved brief is outdated');
    });

    test('replace_bars on the new version is refused until the brief is saved again', async () => {
      await add([{ instrument: 'drums' }, { instrument: 'bass' }]);

      const error = await refusal(() => write(version(), 4, ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"'));

      expect(error.code).toBe('missing-brief');
    });

    test('replace_bars writes into the new tracks once the brief is saved for the new version', async () => {
      await add([{ instrument: 'drums' }, { instrument: 'bass' }]);
      await saveBrief(version(), { replacesExisting: true });

      await write(version(), 4, ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"');
      await write(version(3), 5, ':4 3.1 5.2 0.3 7.4');

      const added = await readFile(version());
      const result = await readFile(version(4));
      expect(changedCells(added, result)).toEqual(['track 4 staff 1 bar 2', 'track 5 staff 1 bar 2']);
      expect(read(result, 4, 2)).toBe(read(song, 3, 1));
      expect(read(result, 5, 2)).toMatch(/3\.1.*7\.4/);
      expect(changedCells(song, result)).toEqual([]);
    });
  });

  describe('with a plan saved before', () => {
    const RIFF = [':4 5.6 5.6 8.6 r', ':2 3.6 5.5', ':4 7.6 7.6 10.6 r', ':2 5.6 7.5'];
    const BEAT = [':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"', ':2 "Kick (hit)" "Snare (hit)"'];
    const section = (name: string, material: string, kind: string, energy: number) => ({
      name,
      bars: 2,
      material,
      kind,
      energy,
      plays: `The ${name} plays its part as planned`,
      transition: `The ${name} leads on into what follows`,
    });
    const PLAN = [
      section('Verse', 'Riff', 'new', 2),
      section('Chorus', 'Hook', 'new', 4),
      section('Verse again', 'Riff', 'repeat', 3),
      { ...section('Last chorus', 'Hook', 'variation', 5), change: 'Doubles the rhythm of the guitar' },
    ];

    beforeEach(async () => {
      const guitar = [...RIFF, ...Array<string>(4).fill('r.1')].join(' | ');
      await writeFile(path, exportNotation(`\\tempo 120 \\track "Guitar" \\staff {tabs} \\ts (4 4) ${guitar}`));
      await run('save_song_plan', { path, sections: PLAN });
    });

    test('the plan stays valid for the new version', async () => {
      await add([{ instrument: 'drums' }]);

      const shown = await inspect(version());

      expect(shown).toContain('Last chorus');
      expect(shown).not.toMatch(/(not|no longer) fit/i);
    });

    test('repeat_sections on the new version copies the bars of the new tracks as well', async () => {
      await add([{ instrument: 'drums' }]);
      await writeFile(version(), replaceBars(await readFile(version()), [{ track: 2, from: 1, bars: BEAT }]).bytes);

      await run('repeat_sections', { path: version(), sections: [3] });

      const result = await readFile(version(3));
      expect(read(result, 2, 5)).toBe(read(result, 2, 1));
      expect(read(result, 2, 6)).toBe(read(result, 2, 2));
      expect(read(result, 2, 5)).toMatch(/"Kick \(hit\).*"Snare \(hit\)/);
      expect(read(result, 1, 5)).toBe(read(result, 1, 1));
    });
  });
});
