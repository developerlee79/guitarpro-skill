import * as alphaTab from '@coderline/alphatab';
import type { ParsedVoice } from './notation.js';
import type { Beat, MasterBar, Voice } from './score.js';

const QUARTER_TICKS = 960;
const TOLERANCE_TICKS = 0.5;

function beatTicks(beat: Beat): number {
  if (beat.graceType !== alphaTab.model.GraceType.None) return 0;
  const value = beat.duration as number;
  const base = value < 0 ? QUARTER_TICKS * 4 * -value : (QUARTER_TICKS * 4) / value;
  const dotted = base * (2 - 1 / 2 ** beat.dots);
  return beat.hasTuplet ? (dotted * beat.tupletDenominator) / beat.tupletNumerator : dotted;
}

function quarters(ticks: number): string {
  return String(Number((ticks / QUARTER_TICKS).toFixed(3)));
}

export function findLengthProblem({ label }: ParsedVoice, voice: Voice, masterBar: MasterBar): string[] {
  if (masterBar.isFreeTime) return [];
  const { timeSignatureNumerator, timeSignatureDenominator } = masterBar;
  const expected = (QUARTER_TICKS * 4 * timeSignatureNumerator) / timeSignatureDenominator;
  const actual = voice.beats.reduce((sum, beat) => sum + beatTicks(beat), 0);
  const fits = masterBar.isAnacrusis
    ? actual <= expected + TOLERANCE_TICKS
    : Math.abs(actual - expected) <= TOLERANCE_TICKS;
  return fits
    ? []
    : [
        `${label}: the notes last ${quarters(actual)} quarter notes, but ${timeSignatureNumerator}/${timeSignatureDenominator} needs ${quarters(expected)}`,
      ];
}
