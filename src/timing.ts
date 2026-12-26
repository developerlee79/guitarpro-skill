import * as alphaTab from '@coderline/alphatab';
import type { ParsedVoice } from './notation.js';
import type { Beat, MasterBar, Voice } from './score.js';

const QUARTER_TICKS = 960;
export const TOLERANCE_TICKS = 0.5;

export function beatTicks(beat: Beat): number {
  if (beat.graceType !== alphaTab.model.GraceType.None) return 0;
  const value = beat.duration as number;
  const base = value < 0 ? QUARTER_TICKS * 4 * -value : (QUARTER_TICKS * 4) / value;
  const dotted = base * (2 - 1 / 2 ** beat.dots);
  return beat.hasTuplet ? (dotted * beat.tupletDenominator) / beat.tupletNumerator : dotted;
}

export function signatureTicks(numerator: number, denominator: number): number {
  return (QUARTER_TICKS * 4 * numerator) / denominator;
}

export function quarters(ticks: number): string {
  return String(Number((ticks / QUARTER_TICKS).toFixed(3)));
}

export function findLengthProblem({ label }: Pick<ParsedVoice, 'label'>, voice: Voice, masterBar: MasterBar): string[] {
  if (masterBar.isFreeTime) return [];
  const { timeSignatureNumerator, timeSignatureDenominator } = masterBar;
  const expected = signatureTicks(timeSignatureNumerator, timeSignatureDenominator);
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
