import { describe, expect, test } from 'vitest';
import { analyzeSong } from '../src/analyze.js';
import { describeRoots, describeScale } from '../src/harmony.js';
import { barRange, measureDrums, measurePart, rhythmOf, secondsOf, staves } from '../src/measure.js';
import { type Score, loadScore } from '../src/score.js';
import { exportNotation } from './fixture.js';

const GUITAR = '\\tempo 120 \\track "G" \\staff {tabs} \\ts (4 4)';
const DRUMS = '\\tempo 120 \\track "D" \\instrument percussion \\staff {score} \\articulation defaults \\ts (4 4)';
const BACKBEAT = ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"';

const load = (notation: string) => loadScore(exportNotation(notation));
const guitar = (bars: string) => load(`${GUITAR} ${bars}`);
const drums = (bars: string) => load(`${DRUMS} ${bars}`);
const first = (score: Score) => staves(score)[0]!;
const part = (score: Score, bars = barRange(1, score.masterBars.length)) => measurePart(first(score), bars);
const snare = (score: Score) => measureDrums(score, barRange(1, score.masterBars.length)).snareSpacing;

describe('time', () => {
  test('follows tempo changes between bars', () => {
    const score = guitar('0.6.1 | \\tempo 60 0.6.1 | 0.6.1');
    expect(secondsOf(score, [1])).toBeCloseTo(2);
    expect(secondsOf(score, [2, 3])).toBeCloseTo(8);
  });

  test('follows a tempo change in the middle of a bar', () => {
    const score = guitar(':2 0.6 0.6{tempo 60} | 0.6.1');
    expect(secondsOf(score, [1])).toBeCloseTo(3);
    expect(secondsOf(score, [2])).toBeCloseTo(4);
  });
});

describe('pulse', () => {
  test('is twice as slow in half-time', () => {
    expect(snare(drums(BACKBEAT))).toBeCloseTo(1);
    expect(snare(drums(':4 "Kick (hit)" r "Snare (hit)" r'))).toBeCloseTo(2);
  });

  test('is not changed by a fill at the end of the groove', () => {
    const half = ':4 "Kick (hit)" r "Snare (hit)" r';
    const fill = `:2 "Kick (hit)" ${'"Snare (hit)".16 '.repeat(8)}`;
    expect(snare(drums([half, half, half, fill].join(' | ')))).toBeCloseTo(2);
  });

  test('ignores ghost notes and grace notes', () => {
    const ghosts = ':8 "Kick (hit)" "Snare (hit)"{g} "Snare (hit)" "Snare (hit)"{g} "Kick (hit)" "Snare (hit)"{g} "Snare (hit)" r';
    expect(snare(drums(ghosts))).toBeCloseTo(1);
    const flams = ':4 "Kick (hit)" "Snare (hit)"{gr} "Snare (hit)" "Kick (hit)" "Snare (hit)"{gr} "Snare (hit)"';
    expect(snare(drums(flams))).toBeCloseTo(1);
  });

  test('a single fill does not set the pulse of a quiet passage', () => {
    const quiet = [...Array(7).fill(':1 "Kick (hit)"'), `:2 r ${'"Snare (hit)".16 '.repeat(8)}`];
    expect(snare(drums(quiet.join(' | ')))).toBeGreaterThan(10);
    expect(analyzeSong(drums(quiet.join(' | ')))).toContain('in 1 of 8 bars');
  });

  test('is the same for one bar and for several bars of a groove', () => {
    const bar = ':8 "Kick (hit)" r "Snare (hit)" "Snare (hit)" "Kick (hit)" r r r';
    expect(snare(drums(bar))).toBeCloseTo(1.75);
    expect(snare(drums([bar, bar, bar].join(' | ')))).toBeCloseTo(1.75);
  });

  test('names a side-stick instead of claiming there is no backbeat', () => {
    const text = analyzeSong(drums(':4 "Kick (hit)" "Snare (side stick)" "Kick (hit)" "Snare (side stick)"'));
    expect(text).toContain('no full snare hits, side-stick usually every 1.00 s');
  });
});

describe('density', () => {
  test('ties and rests are not hits', () => {
    const measured = part(guitar(':2 0.6 0.6{t} | :4 0.6{pm} r r r'));
    expect(measured).toMatchObject({ hits: 2, palmMute: 0.5, lowestString: 1 });
    expect(measured.silence).toBeCloseTo(3 / 8);
  });

  test.each(['bb', 'ob'])('grace notes (%s) move neither hits nor silence', (grace) => {
    const score = guitar(`:4 0.6 3.6{gr ${grace}} 0.6 0.6 0.6`);
    expect(part(score)).toMatchObject({ hits: 4, silence: 0 });
    expect(rhythmOf(first(score), 1)).toBe('x x x x');
  });

  test('notes struck together in two voices are one hit', () => {
    const twoVoices = part(guitar('\\voice :4 0.6 0.6 0.6 0.6 \\voice :4 0.1 0.1 0.1 0.1'));
    const chords = part(guitar(':4 (0.6 0.1) (0.6 0.1) (0.6 0.1) (0.6 0.1)'));
    expect(twoVoices).toEqual(chords);
  });

  test('a bar with a repeat sign counts as what it plays', () => {
    const score = guitar(':8 0.6 0.6 0.6 0.6 0.6 0.6 0.6 0.6 | \\simile simple r.1 | \\simile simple r.1');
    expect(part(score)).toMatchObject({ hits: 24, hitsPerSecond: 4, silence: 0 });
    expect(describeRoots(score, [1, 2, 3])).toBe('E 1-3');
    expect(rhythmOf(first(score), 3)).toBe('xx xx xx xx');
  });

  test('hits with the kick are counted across tracks', () => {
    const score = load(`${GUITAR} :4 0.6 0.6 0.6 0.6 ${DRUMS.replace('\\tempo 120', '').replace('\\ts (4 4)', '')} :4 "Kick (hit)" r "Kick (hit)" "Kick (hit)"`);
    expect(part(score).withKick).toBe(0.75);
  });

  test.each([
    [':4 0.6 r 0.6 0.6', 'x . x x'],
    [':8 0.6 0.6 r 0.6 0.6 r r r', 'xx .x x. ..'],
    ['0.6.8{tu 3} 0.6.8{tu 3} 0.6.8{tu 3} :4 0.6 r r', 'xxx x.. ... ...'],
    ['\\ts (7 8) 0.6.4 r.4 r.4 r.8', 'x. .. .. .'],
  ])('rhythm of "%s"', (bar, pattern) => {
    expect(rhythmOf(first(guitar(bar)), 1)).toBe(pattern);
  });
});

describe('harmony', () => {
  const scale = (bars: string) => {
    const score = guitar(bars);
    return describeScale(score, barRange(1, score.masterBars.length));
  };

  test('names a scale only when the notes decide it', () => {
    expect(scale(':4 0.6 2.6 3.6 5.6 | :4 7.6 8.6 10.6 0.6')).toMatch(/^centred on E, 100% fits E minor\. Notes/);
  });

  test('lists every scale that fits equally well', () => {
    const text = scale(':4 0.6 3.6 5.6 7.6 | :2 10.6 0.6');
    expect(text).toContain('E minor or E dorian or E phrygian. The notes do not decide between them');
  });

  test('leaves major and minor open without a third', () => {
    expect(scale(':2 (0.6 2.5) (0.6 2.5)')).toContain('centred on E, no third is played, so major or minor is open');
  });

  test('takes roots from the lowest part', () => {
    expect(describeRoots(guitar('8.6.1'), [1])).toBe('C 1');
  });
});

describe('length', () => {
  const firstLine = (bars: string) => analyzeSong(guitar(bars)).split('\n')[0];

  test('is given as written only for a song without repeats', () => {
    expect(firstLine('0.6.1 | 1.6.1 | 2.6.1 | 3.6.1')).toBe('Untitled: 4 bars, 8.0 s as written');
  });

  test('counts a repeated passage once per time it is played', () => {
    expect(firstLine('\\ro 0.6.1 | 1.6.1 | \\rc 3 2.6.1 | 3.6.1')).toBe(
      'Untitled: 4 bars, 8.0 s as written, 10 bars and 20.0 s with repeats played',
    );
  });

  test('follows alternate endings', () => {
    expect(firstLine('\\ro 0.6.1 | \\ae 1 \\rc 2 1.6.1 | \\ae 2 2.6.1 | 3.6.1')).toBe(
      'Untitled: 4 bars, 8.0 s as written, 5 bars and 10.0 s with repeats played',
    );
  });
});

test('a song without section names is shown in blocks', () => {
  const text = analyzeSong(guitar(Array(10).fill('0.6.1').join(' | ')));
  expect(text).toContain('The file names no sections');
  expect(text).toContain('bars 1-8, 16.0 s');
  expect(text).toContain('bars 9-10, 4.0 s');
});
