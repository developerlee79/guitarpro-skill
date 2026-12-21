import { describe, expect, test } from 'vitest';
import { compareRiffs } from '../src/likeness.js';
import { findStaff, loadScore } from '../src/score.js';
import { exportNotation } from './fixture.js';

const RIFF = ':8 0.6 0.6 3.6 0.6 5.6 r 3.6 1.6';
const REPLY = ':4 (0.6 2.5) 5.6 3.6 r';

function part(...bars: string[]) {
  const staff = findStaff(loadScore(exportNotation(`\\track "G" \\staff {tabs} \\ts (4 4) ${bars.join(' | ')}`)), 1);
  return [staff, bars.map((_, i) => i + 1)] as const;
}

function compare(a: readonly string[], b: readonly string[]) {
  const [staffA, barsA] = part(...a);
  const [staffB, barsB] = part(...b);
  return compareRiffs(staffA, barsA, staffB, barsB);
}

describe('the same part', () => {
  test.each([
    ['unchanged', [RIFF, REPLY], [RIFF, REPLY]],
    ['on another root', [RIFF, REPLY], [':8 2.6 2.6 5.6 2.6 7.6 r 5.6 3.6', ':4 (2.6 4.5) 7.6 5.6 r']],
    ['on another string', [':4 0.6 3.6 5.6 0.6'], [':4 0.5 3.5 5.5 0.5']],
    ['with its bars in another order', [RIFF, REPLY], [REPLY, RIFF]],
    ['on another root in another order', [RIFF, REPLY], [':4 (2.6 4.5) 7.6 5.6 r', ':8 2.6 2.6 5.6 2.6 7.6 r 5.6 3.6']],
    ['in triplets on another root', [':8{tu 3} 0.6 3.6 5.6 0.6 r 0.6 0.6 3.6 5.6 0.6 r r'], [':8{tu 3} 1.6 4.6 6.6 1.6 r 1.6 1.6 4.6 6.6 1.6 r r']],
    ['with two equally frequent roots in another order', [':4 0.6 0.6 0.6 0.6', ':4 3.6 3.6 3.6 3.6'], [':4 3.6 3.6 3.6 3.6', ':4 0.6 0.6 0.6 0.6']],
    ['as power chords', [':8 0.6 0.6 3.6 0.6 5.6 r 3.6 1.6'], [':8 (0.6 2.5 2.4) (0.6 2.5 2.4) (3.6 5.5 5.4) (0.6 2.5 2.4) (5.6 7.5 7.4) r (3.6 5.5 5.4) (1.6 3.5 3.4)']],
    ['as power chords on another root', [':4 0.6 3.6 5.6 1.6'], [':4 (2.6 4.5) (5.6 7.5) (7.6 9.5) (3.6 5.5)']],
    ['made of dead notes', [':8 x.6 x.6 r x.6 x.6 r x.6 x.6'], [':8 x.6 x.6 r x.6 x.6 r x.6 x.6']],
    ['on another root between dead notes', [':8 0.6 x.6 3.6 x.6 5.6 x.6 0.6 x.6'], [':8 2.6 x.6 5.6 x.6 7.6 x.6 2.6 x.6']],
  ])('%s is a full match', (_, a, b) => {
    expect(compare(a, b)).toEqual({ rhythm: expect.closeTo(1), notes: expect.closeTo(1) });
  });

  test('is found in the named bars only', () => {
    const [staffA] = part(RIFF, '0.6.1');
    const [staffB] = part(REPLY, 'r.1', RIFF);
    expect(compareRiffs(staffA, [1], staffB, [3])).toEqual({ rhythm: 1, notes: 1 });
  });
});

describe('different parts', () => {
  test.each([
    ['another melody', ':8 0.6 1.6 0.6 6.6 0.6 r 2.6 8.6'],
    ['dead notes', ':8 x.6 x.6 x.6 x.6 x.6 r x.6 x.6'],
  ])('share only the rhythm with %s', (_, other) => {
    const likeness = compare([RIFF], [other])!;
    expect(likeness.rhythm).toBe(1);
    expect(likeness.notes).toBeGreaterThanOrEqual(0);
    expect(likeness.notes).toBeLessThan(1);
  });

  test.each([
    ['melody over the same drone', ':4 (0.6 2.4) (0.6 4.4) (0.6 5.4) (0.6 7.4)', ':4 (0.6 9.4) (0.6 5.4) (0.6 2.4) (0.6 10.4)'],
    ['melody over the same chord', ':4 (0.6 2.5 2.4 0.1) (0.6 2.5 2.4 3.1) (0.6 2.5 2.4 5.1) (0.6 2.5 2.4 7.1)', ':4 (0.6 2.5 2.4 7.1) (0.6 2.5 2.4 2.1) (0.6 2.5 2.4 8.1) (0.6 2.5 2.4 0.1)'],
    ['bass line under the same melody', ':4 (0.6 7.1) (3.6 8.1) (5.6 10.1) (7.6 12.1)', ':4 (8.6 7.1) (1.6 8.1) (6.6 10.1) (0.6 12.1)'],
  ])('with another %s are told apart', (_, a, b) => {
    const likeness = compare([a], [b])!;
    expect(likeness.rhythm).toBe(1);
    expect(likeness.notes).toBeLessThan(0.8);
  });

  test('are compared in the transposition that fits best, not by their lowest note', () => {
    const likeness = compare([':8 5.6 7.6 8.6 10.6 5.6 7.6 8.6 12.6'], [':8 0.6 9.6 10.6 12.6 7.6 9.6 10.6 14.6'])!;
    expect(likeness.notes).toBeGreaterThan(0.7);
    expect(likeness.notes).toBeLessThan(1);
  });

  test('have nothing in common when no hit falls together', () => {
    expect(compare([':4 0.6 3.6 5.6 0.6'], [':8 r 0.6 r 3.6 r 5.6 r 0.6'])).toEqual({ rhythm: 0, notes: 0 });
  });

  test.each([
    ['one shared bar', [RIFF, REPLY], [RIFF, ':16 r 0.6 r 0.6 r 0.6 r 0.6 r 0.6 r 0.6 r 0.6 r 0.6']],
    ['another number of bars', [RIFF, REPLY, '0.6.1'], [RIFF, ':4 r 0.6 0.6 0.6']],
  ])('are compared the same way in both directions with %s', (_, a, b) => {
    const likeness = compare(a, b)!;
    expect(compare(b, a)).toEqual(likeness);
    expect(likeness.rhythm).toBeGreaterThan(0);
    expect(likeness.rhythm).toBeLessThan(1);
  });
});

test.each([
  ['first', ['r.1'], [RIFF]],
  ['second', [RIFF], ['r.1']],
])('there is no result when the %s side has no notes', (_, a, b) => {
  expect(compare(a, b)).toBeUndefined();
});
