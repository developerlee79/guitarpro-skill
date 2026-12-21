const QUARTER_TICKS = 960;

export interface GridBar {
  readonly length: number;
  readonly hits: readonly number[];
}

interface Steps {
  readonly steps: string;
  readonly perBeat: number;
}

function stepsOf(bar: string): Steps {
  const beats = bar.trim().split(/\s+/);
  return { steps: beats.join(''), perBeat: beats[0]!.length };
}

function writeBar(steps: string, perBeat: number): string {
  return steps.match(new RegExp(`.{1,${perBeat}}`, 'g'))!.join(' ');
}

export function atHalfSpeed(grid: string): string {
  const bars = grid.split('|').flatMap((bar) => {
    const { steps, perBeat } = stepsOf(bar);
    const slower = refine({ steps, perBeat }, perBeat * 2);
    return [slower.slice(0, steps.length), slower.slice(steps.length)].map((half) => writeBar(half, perBeat));
  });
  return bars.join(' | ');
}

function refine({ steps, perBeat }: Steps, wanted: number): string {
  const rest = '.'.repeat(wanted / perBeat - 1);
  return [...steps].map((step) => step + rest).join('');
}

function joinInOneBar(first: Steps, second: Steps): string {
  const [coarse, fine] = [first.perBeat, second.perBeat].toSorted((a, b) => a - b) as [number, number];
  const perBeat = fine % coarse === 0 ? fine : fine * coarse;
  return writeBar(refine(first, perBeat) + refine(second, perBeat), perBeat * 2);
}

export function atDoubleSpeed(grid: string): string {
  const bars = grid.split('|').map(stepsOf);
  const even = bars.length % 2 === 0 ? bars : [...bars, ...bars];
  return even.flatMap((bar, i) => (i % 2 === 0 ? [joinInOneBar(bar, even[i + 1]!)] : [])).join(' | ');
}

export function readGrid(grid: string): GridBar[] {
  return grid.split('|').map((bar) => {
    const { steps, perBeat } = stepsOf(bar);
    const step = QUARTER_TICKS / perBeat;
    return {
      length: steps.length * step,
      hits: [...steps].flatMap((mark, i) => (mark === '.' ? [] : [i * step])),
    };
  });
}
