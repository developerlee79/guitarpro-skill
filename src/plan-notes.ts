import { partName, percent } from './analyze.js';
import { pitchName } from './harmony.js';
import { CRASH, TOM, barRange, drumHits, hits, measureDrums, secondsOf, soundsIn, staves } from './measure.js';
import type { PlacedSection } from './plan.js';
import type { Score } from './score.js';

const MARGIN = 0.1;
const BUSIER = 1.25;
const PALM_MUTE_MARGIN = 0.1;
const PITCH_MARGIN = 2;
const QUARTER_TICKS = 960;

interface Written {
  readonly section: PlacedSection;
  readonly hitsPerSecond: number;
  readonly snareSpacing: number | undefined;
  readonly palmMute: number | undefined;
  readonly pitch: number | undefined;
  readonly playing: readonly string[];
  readonly emptyBars: number;
}

function measureSection(score: Score, section: PlacedSection): Written | undefined {
  const bars = barRange(section.from, section.to);
  const parts = staves(score).map((staff) => ({ staff, struck: hits(staff, bars) }));
  if (parts.every(({ struck }) => struck.length === 0)) return undefined;
  const pitched = parts.filter(({ staff }) => !staff.isPercussion).flatMap(({ struck }) => struck);
  const pitches = pitched.flatMap((hit) => hit.notes.filter((note) => !note.isDead).map((note) => note.realValue));
  return {
    section,
    hitsPerSecond: parts.reduce((sum, { struck }) => sum + struck.length, 0) / secondsOf(score, bars),
    snareSpacing: measureDrums(score, bars).snareSpacing,
    palmMute: pitched.length === 0 ? undefined : pitched.filter((hit) => hit.notes.some((note) => note.isPalmMute)).length / pitched.length,
    pitch: pitches.length === 0 ? undefined : pitches.reduce((sum, pitch) => sum + pitch, 0) / pitches.length,
    playing: parts.filter(({ staff }) => soundsIn(staff, bars).length > 0).map(({ staff }) => partName(staff)),
    emptyBars: bars.filter((bar) => staves(score).every((staff) => soundsIn(staff, [bar]).length === 0)).length,
  };
}

function describeWritten({ section, hitsPerSecond, snareSpacing, palmMute, pitch, playing, emptyBars }: Written): string {
  return [
    `${section.name}, planned energy ${section.energy}: ${hitsPerSecond.toFixed(1)} hits per second over all parts`,
    snareSpacing === undefined ? 'no snare' : `snare every ${snareSpacing.toFixed(2)} s`,
    ...(palmMute === undefined ? [] : [`palm mute ${percent(palmMute)}`]),
    ...(pitch === undefined ? [] : [`around ${pitchName(Math.round(pitch))}`]),
    `playing ${playing.join(', ')}`,
    ...(emptyBars > 0 ? [`${emptyBars} of ${section.bars} bars empty`] : []),
  ].join(', ');
}

function differs(before: number, after: number): boolean {
  return Math.abs(after - before) > before * MARGIN;
}

function againstEnergy(before: Written, after: Written): string[] {
  const rises = after.section.energy > before.section.energy;
  const opposite = rises ? after.hitsPerSecond < before.hitsPerSecond : after.hitsPerSecond > before.hitsPerSecond;
  if (after.section.energy === before.section.energy || !opposite || !differs(before.hitsPerSecond, after.hitsPerSecond)) return [];
  return [
    `The plan ${rises ? 'raises' : 'lowers'} the energy from ${before.section.name} (${before.section.energy}) to ${after.section.name} (${after.section.energy}), but the hits per second over all parts go from ${before.hitsPerSecond.toFixed(1)} to ${after.hitsPerSecond.toFixed(1)}. Keep it if something else carries the change, such as the pulse, the register or who plays. Otherwise change the notes or the plan.`,
  ];
}

function drumsBusierIn(score: Score, { from, to }: PlacedSection): boolean {
  const others = barRange(from, to - 1);
  if (others.length === 0) return false;
  const rate = (bars: readonly number[]) =>
    staves(score)
      .filter((staff) => staff.isPercussion)
      .reduce((sum, staff) => sum + hits(staff, bars).length, 0) / secondsOf(score, bars);
  return rate([to]) > rate(others) * BUSIER;
}

function stopsIn(score: Score, bar: number): boolean {
  const last = score.masterBars[bar - 1]!.calculateDuration() - QUARTER_TICKS;
  return staves(score).every((staff) => soundsIn(staff, [bar]).every((sound) => sound.end <= last));
}

function changesInto(score: Score, before: Written, after: Written): string[] {
  const first = after.section.from;
  const last = before.section.to;
  const entering = after.playing.filter((part) => !before.playing.includes(part));
  const leaving = before.playing.filter((part) => !after.playing.includes(part));
  const { snareSpacing: snareBefore } = before;
  const { snareSpacing: snareAfter } = after;
  return [
    ...(drumHits(score, [first], CRASH).some((hit) => hit.tick === 0) ? ['a crash on beat 1'] : []),
    ...(drumHits(score, [last], TOM).length > 0 ? [`toms in bar ${last}`] : []),
    ...(drumsBusierIn(score, before.section) ? [`busier drums in bar ${last}`] : []),
    ...(stopsIn(score, last) ? [`nothing sounds in the last quarter note of bar ${last}`] : []),
    ...(entering.length > 0 ? [`joining: ${entering.join(', ')}`] : []),
    ...(leaving.length > 0 ? [`leaving: ${leaving.join(', ')}`] : []),
    ...(differs(before.hitsPerSecond, after.hitsPerSecond)
      ? [`hits per second go from ${before.hitsPerSecond.toFixed(1)} to ${after.hitsPerSecond.toFixed(1)}`]
      : []),
    ...(snareBefore !== undefined && snareAfter !== undefined && differs(snareBefore, snareAfter)
      ? [`the snare goes from every ${snareBefore.toFixed(2)} s to every ${snareAfter.toFixed(2)} s`]
      : []),
    ...(snareBefore !== undefined && snareAfter === undefined ? ['the snare drops out'] : []),
    ...(snareBefore === undefined && snareAfter !== undefined ? ['the snare comes in'] : []),
    ...(before.palmMute !== undefined && after.palmMute !== undefined && Math.abs(after.palmMute - before.palmMute) > PALM_MUTE_MARGIN
      ? [`palm mute goes from ${percent(before.palmMute)} to ${percent(after.palmMute)}`]
      : []),
    ...(before.pitch !== undefined && after.pitch !== undefined && Math.abs(after.pitch - before.pitch) > PITCH_MARGIN
      ? [`the average pitch goes from ${pitchName(Math.round(before.pitch))} to ${pitchName(Math.round(after.pitch))}`]
      : []),
  ];
}

function describeBoundary(score: Score, before: Written, after: Written): string {
  const changes = changesInto(score, before, after);
  const into = `Into ${after.section.name} at bar ${after.section.from}`;
  const planned = `Planned: "${before.section.transition}"`;
  return changes.length > 0
    ? `${into}: ${changes.join(', ')}. ${planned}`
    : `${into}: no measured change: no crash on beat 1, no toms, busier drums or stop in bar ${before.section.to}, the same parts, and about the same hits per second, snare spacing, palm mute and average pitch. ${planned}. If the notes do not show that yet, write it, or update the plan.`;
}

export function describeNotes(score: Score, sections: readonly PlacedSection[], only: readonly PlacedSection[] = sections): string[] {
  const written = sections.map((section) => measureSection(score, section));
  const lines = written.flatMap((after, i) => {
    const before = written[i - 1];
    if (!after) return [];
    const shown = only.includes(after.section);
    return [
      ...(before && (shown || only.includes(before.section)) ? [...againstEnergy(before, after), describeBoundary(score, before, after)] : []),
      ...(shown ? [describeWritten(after)] : []),
    ];
  });
  return lines.length > 0 ? ['The plan against the notes, as advice:', ...lines] : [];
}
