import { writeVoice } from './notation.js';
import { assertBarRange, findStaff, loadScore } from './score.js';

export interface BarRange {
  readonly track: number;
  readonly staff?: number;
  readonly from: number;
  readonly to: number;
}

export interface BarNotation {
  readonly bar: number;
  readonly timeSignature: string;
  readonly voices: readonly string[];
}

export function readBars(bytes: Uint8Array, range: BarRange): BarNotation[] {
  const staff = findStaff(loadScore(bytes), range.track, range.staff);
  assertBarRange(staff, range.from, range.to);
  return staff.bars.slice(range.from - 1, range.to).map((bar) => {
    const voices = bar.voices.map((voice) => writeVoice(bar, voice));
    const used = voices.findLastIndex((v) => v !== '') + 1;
    return {
      bar: bar.index + 1,
      timeSignature: `${bar.masterBar.timeSignatureNumerator}/${bar.masterBar.timeSignatureDenominator}`,
      voices: voices.slice(0, Math.max(1, used)),
    };
  });
}
