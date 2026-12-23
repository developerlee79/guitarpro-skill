import { describeRoots, describeScale, pitchName } from './harmony.js';
import {
  type Bars,
  type PartMeasures,
  barRange,
  measureDrums,
  measurePart,
  playedBars,
  rhythmOf,
  runsOf,
  secondsOf,
  staves,
} from './measure.js';
import type { Score, Staff } from './score.js';

const BLOCK = 8;

interface Segment {
  readonly name: string;
  readonly bars: Bars;
}

function segmentsOf(score: Score): Segment[] {
  const last = score.masterBars.length;
  const marked = score.masterBars.filter((bar) => bar.section).map((bar) => bar.index + 1);
  const starts =
    marked.length > 0
      ? [...new Set([1, ...marked])]
      : Array.from({ length: Math.ceil(last / BLOCK) }, (_, i) => i * BLOCK + 1);
  return starts.map((from, i) => {
    const section = score.masterBars[from - 1]!.section;
    const name = section ? [section.marker, section.text].filter(Boolean).join(' ').trim() : '';
    return {
      bars: barRange(from, (starts[i + 1] ?? last + 1) - 1),
      name: name || (marked.length > 0 ? 'Opening' : 'Unnamed'),
    };
  });
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function seconds(value: number): string {
  return `${value.toFixed(1)} s`;
}

export function listBars(bars: Bars): string {
  return runsOf(bars)
    .map((run) => (run.length === 1 ? `${run[0]}` : `${run[0]}-${run.at(-1)}`))
    .join(', ');
}

export function describePulse(score: Score, bars: Bars): string {
  const { snareSpacing, sideStickSpacing, barsWithSnare } = measureDrums(score, bars);
  if (snareSpacing !== undefined) {
    return `snare usually every ${snareSpacing.toFixed(2)} s, in ${barsWithSnare} of ${bars.length} bars`;
  }
  if (sideStickSpacing !== undefined) return `no full snare hits, side-stick usually every ${sideStickSpacing.toFixed(2)} s`;
  return 'no snare';
}

function mostCommon(patterns: readonly (string | undefined)[]): string {
  const counts = new Map<string, number>();
  for (const pattern of patterns) if (pattern) counts.set(pattern, (counts.get(pattern) ?? 0) + 1);
  const common = [...counts].toSorted((a, b) => b[1] - a[1])[0];
  if (!common) return 'none';
  const [pattern, count] = common;
  return pattern === 'irregular'
    ? `irregular in ${count} of ${patterns.length} bars`
    : `"${pattern}" in ${count} of ${patterns.length} bars`;
}

export function partName(staff: Staff): string {
  const { track } = staff;
  return `${track.index + 1}. ${track.name}${track.staves.length > 1 ? `, staff ${staff.index + 1}` : ''}`;
}

export function describePart(staff: Staff, bars: Bars, part: PartMeasures): string {
  const rhythm = staff.isPercussion
    ? `kick ${mostCommon(bars.map((bar) => rhythmOf(staff, bar, 'kick')))}, snare ${mostCommon(bars.map((bar) => rhythmOf(staff, bar, 'snare')))}`
    : mostCommon(bars.map((bar) => rhythmOf(staff, bar)));
  const details = staff.isPercussion
    ? []
    : [
        `silent ${percent(part.silence)}`,
        ...(part.pitchRange ? [`${pitchName(part.pitchRange[0])} to ${pitchName(part.pitchRange[1])}`] : []),
        `chords ${percent(part.chords)}, palm mute ${percent(part.palmMute)}, lowest string ${percent(part.lowestString)}`,
        ...(part.withKick === undefined ? [] : [`${percent(part.withKick)} of hits with the kick`]),
      ];
  return [`${part.hitsPerSecond.toFixed(1)} hits/s`, ...details, `rhythm ${rhythm}`].join(' | ');
}

export function analyzeSong(score: Score, from = 1, to = score.masterBars.length): string {
  const whole = barRange(1, score.masterBars.length);
  const bars = barRange(from, to);
  const isWhole = bars.length === whole.length;
  const segments = isWhole ? segmentsOf(score) : [{ bars, name: 'Selected bars' }];
  const hasSections = score.masterBars.some((bar) => bar.section);
  const played = playedBars(score);
  const header = [
    `${score.title || 'Untitled'}: ${whole.length} bars, ${seconds(secondsOf(score, whole))} as written${
      played.length === whole.length ? '' : `, ${played.length} bars and ${seconds(secondsOf(score, played))} with repeats played`
    }`,
    `Harmony: ${describeScale(score, bars)}`,
    'In rhythms, x is a hit, a dot is a step without one, and spaces separate quarter notes.',
    ...(hasSections || !isWhole
      ? []
      : [`The file names no sections, so it is shown in blocks of ${BLOCK} bars. Work out the form from them.`]),
  ];
  return [...header, ...segments.map((segment) => describeSegment(score, segment))].join('\n');
}

function describeSegment(score: Score, { name, bars }: Segment): string {
  const parts = staves(score).map((staff) => ({ staff, part: measurePart(staff, bars) }));
  const playing = parts.filter(({ part }) => part.hits > 0);
  const resting = parts.filter(({ part }) => part.hits === 0).map(({ staff }) => staff.track.name);
  const hasDrums = playing.some(({ staff }) => staff.isPercussion);
  return [
    '',
    `${name}, bars ${bars[0]}-${bars.at(-1)}, ${seconds(secondsOf(score, bars))}`,
    ...(hasDrums
      ? [`  Pulse: ${describePulse(score, bars)}, kick ${measureDrums(score, bars).kicksPerSecond.toFixed(1)} per second`]
      : []),
    `  Roots: ${describeRoots(score, bars)}`,
    ...playing.map(({ staff, part }) => `  ${partName(staff)} | ${describePart(staff, bars, part)}`),
    ...(resting.length > 0 ? [`  Not playing: ${resting.join(', ')}`] : []),
  ].join('\n');
}
