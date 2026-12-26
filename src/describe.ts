import * as alphaTab from '@coderline/alphatab';
import { listDrumSounds } from './drum-sounds.js';
import { instrumentOf, writeVoice } from './notation.js';
import { type BarNotation, readScoreBars } from './read-bars.js';
import type { Bar, MasterBar, Score, Staff, Track } from './score.js';

export function describeScore(score: Score): string {
  const by = [score.artist, score.album].filter(Boolean).join(', ');
  const bars = score.masterBars;
  const sections = bars.flatMap((bar) =>
    bar.section ? [`${bar.index + 1} ${[bar.section.marker, bar.section.text].filter(Boolean).join(' ').trim()}`] : [],
  );
  const repeats = bars.flatMap((bar) => [
    ...(bar.alternateEndings > 0 ? [`${bar.index + 1} only on pass ${endingsOf(bar).join(', ')}`] : []),
    ...(bar.isRepeatStart ? [`${bar.index + 1} start`] : []),
    ...(bar.isRepeatEnd ? [`${bar.index + 1} end, played ${bar.repeatCount} times`] : []),
  ]);
  const jumps = bars.flatMap((bar) =>
    [...(bar.directions ?? [])].map((direction) => `${bar.index + 1} ${alphaTab.model.Direction[direction]}`),
  );
  const tempos = [
    ...(bars[0]?.tempoAutomations.length ? [] : [`1 ${score.tempo}`]),
    ...bars.flatMap((bar) => bar.tempoAutomations.map((tempo) => `${bar.index + 1} ${tempo.value}`)),
  ];
  return [
    `${score.title || 'Untitled'}${by ? ` (${by})` : ''}`,
    `Bars: ${bars.length}`,
    `Tempo by bar: ${tempos.join('; ')}`,
    `Time signature by bar: ${changes(bars, (bar) => `${bar.timeSignatureNumerator}/${bar.timeSignatureDenominator}`)}`,
    `Key by bar: ${changes(bars, keyOf)}`,
    `Sections by bar: ${sections.join('; ') || 'none marked in the file'}`,
    ...(repeats.length > 0 ? [`Repeats by bar: ${repeats.join('; ')}`] : []),
    ...(jumps.length > 0 ? [`Jumps by bar: ${jumps.join('; ')}`] : []),
    ...(bars.some((bar) => bar.tripletFeel !== alphaTab.model.TripletFeel.NoTripletFeel)
      ? [`Triplet feel by bar: ${changes(bars, (bar) => alphaTab.model.TripletFeel[bar.tripletFeel]!)}`]
      : []),
    '',
    'Tracks:',
    ...score.tracks.flatMap((track) =>
      track.staves.map((staff) => {
        const name = `${track.index + 1}. ${track.name}${track.staves.length > 1 ? `, staff ${staff.index + 1}` : ''}`;
        return `${name} | ${describeStaff(staff)} | notes in bars ${ranges(staff.bars.filter(hasNotes))}`;
      }),
    ),
  ].join('\n');
}

function endingsOf(bar: MasterBar): number[] {
  return Array.from({ length: 8 }, (_, i) => i + 1).filter((pass) => bar.alternateEndings & (1 << (pass - 1)));
}

function changes(bars: readonly MasterBar[], describe: (bar: MasterBar) => string): string {
  return bars
    .filter((bar, i) => i === 0 || describe(bar) !== describe(bars[i - 1]!))
    .map((bar) => `${bar.index + 1} ${describe(bar)}`)
    .join('; ');
}

function keyOf(masterBar: MasterBar): string {
  const bar = masterBar.score.tracks[0]!.staves[0]!.bars[masterBar.index]!;
  const accidentals = bar.keySignature as number;
  const name = accidentals === 0 ? 'no accidentals' : `${Math.abs(accidentals)} ${accidentals > 0 ? 'sharps' : 'flats'}`;
  return `${name}, ${alphaTab.model.KeySignatureType[bar.keySignatureType]!.toLowerCase()}`;
}

export function describeStaff(staff: Staff): string {
  if (staff.isPercussion) {
    const sounds = listDrumSounds(staff).map((sound) => `"${sound}"`);
    return `drums, sounds: ${sounds.join(' ') || 'not listed in this file'}`;
  }
  if (!staff.isStringed) return 'no strings, read only';
  const strings = staff.tuning.map((value) => alphaTab.model.Tuning.getTextForTuning(value, true)).join(' ');
  const capo = staff.capo > 0 ? `, capo ${staff.capo}` : '';
  return `${instrumentOf(staff)}, strings 1-${staff.tuning.length}: ${strings}${capo}`;
}

export function hasNotes(bar: Bar): boolean {
  return repeatsPrevious(bar) || bar.voices.some((voice) => voice.beats.some((beat) => beat.notes.length > 0));
}

export function ranges(bars: readonly { readonly index: number }[]): string {
  const runs = bars.reduce<[number, number][]>((found, { index }) => {
    const last = found.at(-1);
    return last && last[1] === index ? [...found.slice(0, -1), [last[0], index + 1]] : [...found, [index + 1, index + 1]];
  }, []);
  return runs.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(', ') || 'none';
}

export function describeBars(score: Score, tracks: readonly number[], from: number, to: number): string {
  return tracks
    .flatMap((track) =>
      (score.tracks[track - 1]?.staves ?? [undefined]).map((staff) => {
        const bars = readScoreBars(score, { track, staff: (staff?.index ?? 0) + 1, from, to }, false);
        const { name, staves } = score.tracks[track - 1]!;
        const title = `Track ${track} ${name}${staves.length > 1 ? `, staff ${staff!.index + 1}` : ''}`;
        const repeated = new Set(staff!.bars.filter(repeatsPrevious).map((bar) => bar.index + 1));
        return [title, ...describeEachBar(bars, repeated)].join('\n');
      }),
    )
    .join('\n\n');
}

function repeatsPrevious(bar: Bar): boolean {
  return bar.simileMark !== alphaTab.model.SimileMark.None;
}

function describeEachBar(bars: readonly BarNotation[], repeated: ReadonlySet<number>): string[] {
  const firstWith = new Map<string, number>();
  return bars.map(({ bar, timeSignature, voices }, i) => {
    const signature = timeSignature === bars[i - 1]?.timeSignature ? '' : ` (${timeSignature})`;
    if (repeated.has(bar)) return `${bar}${signature}: repeat sign, plays the bars before it again`;
    const notation = voices.map((voice, v) => (voices.length > 1 ? `[voice ${v + 1}] ${voice}` : voice)).join(' ');
    const first = firstWith.get(notation);
    if (first === undefined) firstWith.set(notation, bar);
    const content = notation === '' ? 'empty' : first === undefined ? notation : `same as bar ${first}`;
    return `${bar}${signature}: ${content}`;
  });
}

export function describeDifferences(before: Score, after: Score): string {
  const isSameLayout = before.tracks.length === after.tracks.length;
  const hasSameName = (track: Track | undefined) => track !== undefined && before.tracks[track.index]?.name === track.name;
  const counterpartOf = (track: Track) =>
    isSameLayout || hasSameName(track)
      ? before.tracks[track.index]
      : before.tracks.find((earlier) => earlier.name === track.name && !hasSameName(after.tracks[earlier.index]));
  const lines = after.tracks.flatMap((track) => {
    const title = `Track ${track.index + 1} ${track.name}`;
    const earlier = counterpartOf(track);
    if (!earlier) return [`${title}: new`];
    return [
      ...(earlier.staves.length === track.staves.length
        ? []
        : [`${title}: ${earlier.staves.length} staves before, ${track.staves.length} after`]),
      ...track.staves.flatMap((staff) => {
        const changed = changedBars(earlier.staves[staff.index], staff);
        return changed.length > 0 ? [`${title}: bars ${ranges(changed)}`] : [];
      }),
    ];
  });
  const counts = [
    ...(isSameLayout
      ? []
      : [`Tracks: ${before.tracks.length} before, ${after.tracks.length} after. Compared by track name.`]),
    ...(before.masterBars.length === after.masterBars.length
      ? []
      : [`Bars: ${before.masterBars.length} before, ${after.masterBars.length} after`]),
  ];
  return [...counts, ...lines].join('\n') || 'The notes are identical.';
}

export function changedBars(earlier: Staff | undefined, staff: Staff): Bar[] {
  if (!earlier) return [];
  const write = (bar: Bar) => [bar.simileMark, ...bar.voices.map((voice) => writeVoice(bar, voice))].join('|');
  return staff.bars.filter((bar, i) => earlier.bars[i] !== undefined && write(bar) !== write(earlier.bars[i]));
}
