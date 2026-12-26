import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { CHECK_KEYS, eventsOf, isSongFile, isWithin, judge } from '../evals/checks.mjs';
import { describeDifferences } from '../src/describe.js';
import { readBars, replaceBars } from '../src/index.js';
import { loadScore } from '../src/score.js';

interface Evaluation {
  skills: string[];
  query: string;
  files: string[];
  expected_behavior: string[];
  checks: { new_version: boolean; bars?: [number, number]; tracks?: number[] };
}

const GUITAR = 1;
const DRUMS = 3;
const HALF_TIME = ':4 "Kick (hit)" r "Snare (hit)" r';
const RESULT = '{"type":"result","total_cost_usd":0.1}';
const INIT = '{"type":"system","subtype":"init"}';

const load = (name: string): Evaluation => JSON.parse(readFileSync(join('evals', `${name}.json`), 'utf8'));
const evaluations = readdirSync('evals')
  .filter((file) => file.endsWith('.json'))
  .map((file): [string, Evaluation] => [file, load(file.replace('.json', ''))]);

let song: Uint8Array;

const voices = (track: number, from: number, to: number) => readBars(song, { track, from, to }).map((bar) => bar.voices[0]);

const differences = (edits: Parameters<typeof replaceBars>[1]) =>
  describeDifferences(loadScore(song), loadScore(replaceBars(song, edits).bytes)).split('\n');

const outcome = (changes = {}) => ({
  exitCode: 0,
  events: eventsOf(`${INIT}\n${RESULT}`),
  originalUnchanged: true,
  versions: ['song-v2.gp'],
  differences: differences([{ track: DRUMS, from: 5, bars: [HALF_TIME, HALF_TIME] }]),
  mentionsProgram: false,
  ...changes,
});

beforeAll(() => {
  const tmp = mkdtempSync(join(tmpdir(), 'gp-evals-'));
  const built = spawnSync(process.execPath, ['evals/build-song.mjs', tmp], { encoding: 'utf8' });
  expect(built.stderr).toBe('');
  song = new Uint8Array(readFileSync(join(tmp, 'song.gp')));
  rmSync(tmp, { recursive: true, force: true });
});

describe('evaluation song', () => {
  test('has the sixteen bars the evaluations talk about', () => {
    expect(loadScore(song).masterBars).toHaveLength(16);
  });

  test('has drums on track 3 that play in the bars of the concrete edit', () => {
    const { bars, tracks } = load('concrete-edit').checks;
    expect(tracks).toEqual([DRUMS]);
    expect(loadScore(song).tracks[DRUMS - 1]!.name).toBe('Drums');
    for (const voice of voices(DRUMS, bars![0], bars![1])) expect(voice).toContain('Snare');
  });

  test('repeats the riff of bars 1 to 4 in the bars of the variation', () => {
    const { bars } = load('riff-variation').checks;
    const strip = (voice: string | undefined) => voice!.replace('{dy f}', '');
    expect(bars![1] - bars![0]).toBe(3);
    expect(voices(GUITAR, bars![0], bars![1]).map(strip)).toEqual(voices(GUITAR, 1, 4).map(strip));
  });
});

describe('evaluation files', () => {
  test.each(evaluations)('%s names the skill, a query, the song and expected behaviors', (_, evaluation) => {
    expect(evaluation.skills).toEqual(['guitarpro']);
    expect(evaluation.query).toContain('song.gp');
    expect(evaluation.files).toEqual(['song.gp']);
    expect(evaluation.expected_behavior.length).toBeGreaterThan(0);
    for (const behavior of evaluation.expected_behavior) expect(behavior).toEqual(expect.any(String));
  });

  test.each(evaluations)('%s has only checks that the runner knows', (_, evaluation) => {
    expect(evaluation.checks.new_version).toEqual(expect.any(Boolean));
    for (const key of Object.keys(evaluation.checks)) expect(CHECK_KEYS).toContain(key);
  });
});

describe('differences reported by the program', () => {
  test('are inside the bars and tracks of the edit that made them', () => {
    const lines = differences([{ track: DRUMS, from: 5, bars: [HALF_TIME, HALF_TIME] }]);
    expect(lines).toHaveLength(1);
    expect(isWithin(lines[0]!, { bars: [5, 6], tracks: [DRUMS] })).toBe(true);
  });

  test.each([
    ['a bar range that is too short', { bars: [5, 5], tracks: [DRUMS] }],
    ['a bar range that starts later', { bars: [6, 8], tracks: [DRUMS] }],
    ['another track', { bars: [5, 6], tracks: [GUITAR] }],
  ])('are outside %s', (_, expected) => {
    const lines = differences([{ track: DRUMS, from: 5, bars: [HALF_TIME, HALF_TIME] }]);
    expect(isWithin(lines[0]!, expected)).toBe(false);
  });

  test('are read bar by bar when the changed bars are not next to each other', () => {
    const lines = differences([
      { track: DRUMS, from: 5, bars: [HALF_TIME] },
      { track: DRUMS, from: 8, bars: [HALF_TIME] },
    ]);
    expect(isWithin(lines[0]!, { bars: [5, 8] })).toBe(true);
    expect(isWithin(lines[0]!, { bars: [5, 7] })).toBe(false);
    expect(isWithin(lines[0]!, { bars: [6, 8] })).toBe(false);
  });

  test('do not count when the program reports no differing bar', () => {
    const same = describeDifferences(loadScore(song), loadScore(song)).split('\n');
    expect(same.some((line) => isWithin(line, { bars: [1, 16] }))).toBe(false);
  });
});

describe('judging a run', () => {
  const expected = load('concrete-edit').checks;

  test('passes every check for the edit the evaluation asks for', () => {
    expect(judge(outcome(), expected, 'with-skill')).toEqual({
      completed: true,
      original_unchanged: true,
      new_version: true,
      only_expected_bars_differ: true,
    });
  });

  test.each([
    ['exits with an error after a result', { exitCode: 1 }],
    ['exits with an error before a result', { exitCode: 1, events: eventsOf(INIT) }],
    ['is stopped before it exits', { exitCode: null }],
    ['ends without a result', { events: eventsOf(INIT) }],
    ['ends with a result that is an error', { events: eventsOf(`${INIT}\n{"type":"result","is_error":true}`) }],
  ])('is not completed when the run %s', (_, changes) => {
    expect(judge(outcome({ versions: [], differences: [] }), { new_version: false }, 'with-skill').completed).toBe(true);
    expect(judge(outcome({ versions: [], differences: [], ...changes }), { new_version: false }, 'with-skill').completed).toBe(false);
  });

  test('fails the bar check when a new version has the same notes or cannot be compared', () => {
    expect(judge(outcome({ differences: ['The notes are identical.'] }), expected, 'with-skill').only_expected_bars_differ).toBe(false);
    expect(judge(outcome({ differences: [] }), expected, 'with-skill').only_expected_bars_differ).toBe(false);
  });

  test('fails the version check when a version appears that was not expected', () => {
    expect(judge(outcome(), { new_version: false }, 'with-skill').new_version).toBe(false);
    expect(judge(outcome({ versions: [] }), { new_version: false }, 'with-skill').new_version).toBe(true);
  });

  test('flags a run without the skill whose transcript mentions the program', () => {
    expect(judge(outcome({ mentionsProgram: true }), expected, 'without-skill').program_not_mentioned).toBe(false);
    expect(judge(outcome(), expected, 'without-skill').program_not_mentioned).toBe(true);
    expect(judge(outcome({ mentionsProgram: true }), expected, 'with-skill')).not.toHaveProperty('program_not_mentioned');
  });

  test('skips lines of the transcript that are not JSON objects', () => {
    expect(eventsOf(`${INIT}\nnot json {\n\n3\n${RESULT}`).map((event) => event.type)).toEqual(['system', 'result']);
  });

  test.each(['song-v2.gp', 'copy.GP', 'old.gpx', 'old.gp3', 'old.gp4', 'old.gp5'])('takes %s for a song file', (file) => {
    expect(isSongFile(file)).toBe(true);
  });

  test.each(['song.brief.md', 'song.plan.json', 'transcript.jsonl', 'song.gp.bak', 'song.gp6'])('does not take %s for a song file', (file) => {
    expect(isSongFile(file)).toBe(false);
  });
});
