import { describe, expect, test } from 'vitest';
import { checkExpectations, describeEffect, findPassage } from '../src/intent.js';
import { replaceBars } from '../src/replace-bars.js';
import { loadScore } from '../src/score.js';
import { exportNotation } from './fixture.js';

const GUITAR = '\\tempo 120 \\track "G" \\staff {tabs} \\ts (4 4)';
const DRUMS = '\\tempo 120 \\track "D" \\instrument percussion \\staff {score} \\articulation defaults \\ts (4 4)';
const BACKBEAT = ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"';

function passage(notation: string, from: number, bars: string[], track = 1) {
  const bytes = exportNotation(notation);
  const edits = [{ track, from, bars }];
  return findPassage(loadScore(bytes), loadScore(replaceBars(bytes, edits, { allowBrokenLinks: true }).bytes), edits);
}

describe('expectations', () => {
  const eighths = Array(40).fill(':8 0.6 0.6 0.6 0.6 0.6 0.6 0.6 0.6').join(' | ');

  test('distant edits are judged by the bars that changed', () => {
    const bytes = exportNotation(`${GUITAR} ${eighths}`);
    const edits = [
      { track: 1, from: 2, bars: ['0.6.1'] },
      { track: 1, from: 39, bars: ['0.6.1'] },
    ];
    const found = findPassage(loadScore(bytes), loadScore(replaceBars(bytes, edits).bytes), edits);
    expect(checkExpectations(found, [{ measure: 'hit_rate', track: 1, change: 'down' }])).toEqual([
      'hit_rate of track 1 in bars 2, 39: expected down, 4.0 per second before, 0.5 per second after',
    ]);
    expect(describeEffect(found)).toContain('Measured in bars 2, 39:');
  });

  test.each(['up', 'down'] as const)('"%s" is not met when there is nothing left to compare', (change) => {
    const found = passage(`${DRUMS} ${BACKBEAT} | ${BACKBEAT}`, 1, [':4 "Kick (hit)" r "Kick (hit)" r']);
    expect(() => checkExpectations(found, [{ measure: 'snare_spacing', change }])).toThrow('Use hit_rate, silence or kick_rate');
  });

  test('drums alone can lock the kick to an untouched guitar', () => {
    const notation = `${GUITAR} :4 0.6 r 0.6 r ${DRUMS.replace('\\tempo 120', '').replace('\\ts (4 4)', '')} :4 r "Kick (hit)" r "Kick (hit)"`;
    const found = passage(notation, 1, [':4 "Kick (hit)" r "Kick (hit)" r'], 2);
    expect(checkExpectations(found, [{ measure: 'hits_with_kick', track: 1, change: 'up' }])).toEqual([
      'hits_with_kick of track 1 in bars 1: expected up, 0% before, 100% after',
    ]);
  });

  test('unchanged bars in between do not dilute a track', () => {
    const bytes = exportNotation(`${GUITAR} ${eighths}`);
    const thinner = ':8 0.6 0.6 0.6 0.6 0.6 0.6 0.6 r';
    const edits = [1, 4, 7, 10].map((from) => ({ track: 1, from, bars: [thinner.replace('0.6 r', 'r r')] }));
    const found = findPassage(loadScore(bytes), loadScore(replaceBars(bytes, edits).bytes), edits);
    expect(checkExpectations(found, [{ measure: 'hit_rate', track: 1, change: 'down' }])).toHaveLength(1);
  });

  test('bars that repeat a changed bar are named', () => {
    const notation = `${GUITAR} 0.6.1 | \\simile simple r.1 | \\simile simple r.1 | \\simile none 3.6.1`;
    expect(describeEffect(passage(notation, 1, ['5.6.1']))).toContain('1. G: bars 2-3 repeat the changed bars and change with them');
  });

  test('replacing a repeat sign is compared with what it played', () => {
    const notation = `${GUITAR} :8 0.6 0.6 0.6 0.6 0.6 0.6 0.6 0.6 | \\simile simple r.1 | \\simile none 0.6.1`;
    const found = passage(notation, 2, [':4 0.6 0.6 0.6 0.6']);
    expect(checkExpectations(found, [{ measure: 'hit_rate', track: 1, change: 'down' }])).toHaveLength(1);
  });

  test('at least one must be about a part that changes', () => {
    const notation = `${GUITAR} 0.6.1 \\track "B" \\staff {tabs} 0.6.1`;
    const found = passage(notation, 1, [':2 0.6 0.6']);
    expect(() => checkExpectations(found, [{ measure: 'hit_rate', track: 2, change: 'same' }])).toThrow(
      'about a track whose notes change',
    );
  });

  test('an edit that changes nothing is refused', () => {
    expect(() => passage(`${GUITAR} 0.6.1 | 0.6.1`, 1, ['0.6.1'])).toThrow('nothing to save');
  });
});
