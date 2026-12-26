import * as alphaTab from '@coderline/alphatab';
import { openArchive, saveArchive } from './container.js';
import { changedBars, ranges } from './describe.js';
import { EditError } from './errors.js';
import { soundingBar, staves } from './measure.js';
import { voiceLabel, writeBeats } from './notation.js';
import { type BarEdit, replaceBars } from './replace-bars.js';
import { type Bar, type Beat, type MasterBar, type Note, type Score, type Staff, type Voice, columnOf, loadScore } from './score.js';
import { TOLERANCE_TICKS, beatTicks, findLengthProblem, quarters, signatureTicks } from './timing.js';
import { type Splice, type XmlElement, applySplices, attribute, child, parseXml, requiredChild } from './xml.js';

export interface TimeSignatureChange {
  readonly from: number;
  readonly to?: number;
  readonly numerator: number;
  readonly denominator: number;
}

export interface TimeSignatureOptions {
  readonly cutNotes?: boolean;
}

export interface TimeSignatureResult {
  readonly bytes: Uint8Array;
  readonly summary: readonly string[];
}

interface Target {
  readonly index: number;
  readonly numerator: number;
  readonly denominator: number;
}

interface CutBeat {
  readonly beat: Beat;
  readonly reason: string;
}

interface VoiceFit {
  readonly keep: number;
  readonly gap: number;
  readonly total: number;
  readonly isIrregular: boolean;
  readonly cut: readonly CutBeat[];
}

interface BarFit {
  readonly bar: Bar;
  readonly voices: readonly (VoiceFit | undefined)[];
}

const REST_VALUES = [1, 2, 4, 8, 16, 32, 64];
const SHORTEST_REST_TICKS = signatureTicks(1, REST_VALUES.at(-1)!);
const BEAMING_DURATION = 1124139010;
const BEAMING_GROUPS = [1124139264, 1124139295] as const;

export function setTimeSignatures(
  bytes: Uint8Array,
  changes: readonly TimeSignatureChange[],
  options: TimeSignatureOptions = {},
): TimeSignatureResult {
  const before = loadScore(bytes);
  const targets = targetsOf(before, changes);
  const changed = targets.filter((target) => signatureOf(before.masterBars[target.index]!) !== written(target));
  if (changed.length === 0) {
    throw new EditError('invalid-target', 'These bars already have the requested time signature. Nothing was changed.');
  }
  const archive = openArchive(bytes);
  assertNotSynchronised(archive.gpif);
  assertNoRepeatSigns(before, changed);
  assertNoFermataPastEnd(before, changed);

  const draft = loadScore(bytes);
  const fits = staves(draft).flatMap((staff) => changed.flatMap((target) => fitBar(staff.bars[target.index]!, target)));
  const fixed = fits.filter(({ bar }) => !isEditable(bar.staff));
  const edited = fits.filter(({ bar }) => isEditable(bar.staff));
  const blocked = fixed.flatMap(describeCuts);
  if (blocked.length > 0) {
    throw new EditError(
      'invalid-target',
      'Notes on tracks without strings lie past the new end of their bar, and those tracks cannot be edited here. Shorten these bars in Guitar Pro first, or leave them out:',
      blocked,
    );
  }
  assertComplete(edited);
  assertNoDrumConnections(edited);
  const cuts = edited.flatMap(describeCuts);
  if (cuts.length > 0 && !options.cutNotes) {
    throw new EditError(
      'notes-past-bar-end',
      'These notes do not fit into the shorter bars, so nothing was saved. Ask the user whether they may be removed, then call again with cutNotes. Or move them with replace_bars first, so that only rests lie past the new end:',
      cuts,
    );
  }

  releaseFromCutNotes(draft, edited);
  const edits = edited.map(editOf);
  const resized = saveArchive({ ...archive, gpif: applySplices(archive.gpif, signatureSplices(archive.gpif, changed)) });
  const result = edits.length > 0 ? replaceBars(resized, edits, { allowBrokenLinks: true }).bytes : resized;
  const after = loadScore(result);

  const linkChanges = findConnectionChanges(before, after);
  if (linkChanges.length > 0 && !options.cutNotes) {
    throw new EditError(
      'broken-links',
      'A tie, slide or hammer-on over a bar line would be cut by the rests at the end of a changed bar, so nothing was saved. This also happens when a bar only becomes longer. cutNotes allows it, as it allows removing notes. Ask the user whether that is fine, then call again with cutNotes:',
      linkChanges,
    );
  }
  verify(before, after, targets, changed, edited);
  verifyKeptNotes(after, edited);

  return { bytes: result, summary: summarize(before, archive.gpif, targets, changed, fits, cuts, linkChanges) };
}

function signatureOf(masterBar: MasterBar): string {
  return `${masterBar.timeSignatureNumerator}/${masterBar.timeSignatureDenominator}`;
}

function written({ numerator, denominator }: Target): string {
  return `${numerator}/${denominator}`;
}

function targetsOf(score: Score, changes: readonly TimeSignatureChange[]): Target[] {
  const last = score.masterBars.length;
  const outside = changes.filter(({ from, to = from }) => from < 1 || to < from || to > last);
  if (outside.length > 0) {
    throw new EditError(
      'invalid-target',
      `The score has bars 1-${last}. Not valid:`,
      outside.map(({ from, to = from }) => `bars ${from}-${to}`),
    );
  }
  const targets = changes.flatMap(({ from, to = from, numerator, denominator }) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ index: from - 1 + i, numerator, denominator })),
  );
  const indexes = targets.map(({ index }) => index);
  const twice = [...new Set(indexes.filter((index, i) => indexes.indexOf(index) !== i))];
  if (twice.length > 0) {
    throw new EditError('invalid-target', 'Give each bar one time signature:', twice.map((index) => `bar ${index + 1}`));
  }
  return targets.toSorted((a, b) => a.index - b.index);
}

function assertNotSynchronised(gpif: string): void {
  const automations = child(requiredChild(parseXml(gpif), 'MasterTrack'), 'Automations')?.children ?? [];
  if (automations.some((automation) => textOf(gpif, child(automation, 'Type')) === 'SyncPoint')) {
    throw new EditError(
      'unsupported-file',
      'This song is synchronised with an audio recording, so bars of another length would put the notes out of step with it. Change the time signature in Guitar Pro.',
    );
  }
}

function assertNoRepeatSigns(score: Score, changed: readonly Target[]): void {
  const indexes = new Set(changed.map(({ index }) => index));
  const signs = staves(score).flatMap((staff) =>
    staff.bars
      .filter((bar) => soundingBar(bar) !== bar && (indexes.has(bar.index) || indexes.has(soundingBar(bar).index)))
      .map((bar) => `${titleOf(staff)}, bar ${bar.index + 1}`),
  );
  if (signs.length > 0) {
    throw new EditError(
      'invalid-target',
      'These bars are repeat signs that play earlier bars again, so they cannot follow a new time signature. Write their notes out first, with replace_bars on tabs and drums or in Guitar Pro on other tracks:',
      signs,
    );
  }
}

function assertNoFermataPastEnd(score: Score, changed: readonly Target[]): void {
  const late = changed.filter(({ index, numerator, denominator }) =>
    [...(score.masterBars[index]!.fermata?.keys() ?? [])].some((offset) => offset >= signatureTicks(numerator, denominator) - TOLERANCE_TICKS),
  );
  if (late.length > 0) {
    throw new EditError(
      'invalid-target',
      'These bars have a fermata at or past their new end. Remove or move it in Guitar Pro first, or leave the bars out:',
      late.map(({ index }) => `bar ${index + 1}`),
    );
  }
}

function assertComplete(fits: readonly BarFit[]): void {
  const incomplete = fits.flatMap(({ bar, voices }) =>
    voices.flatMap((fit, v) =>
      fit?.isIrregular
        ? [`${voiceLabel(placeOf(bar), v)}: the notes last ${quarters(fit.total)} quarter notes`]
        : [],
    ),
  );
  if (incomplete.length > 0) {
    throw new EditError(
      'wrong-bar-length',
      'These bars are incomplete: their notes end where no rest could complete the bar, as after a part of a tuplet. Correct them with replace_bars first, or leave them out:',
      incomplete,
    );
  }
}

function assertNoDrumConnections(fits: readonly BarFit[]): void {
  const connected = fits
    .filter(({ bar }) => bar.staff.isPercussion && notesOf(bar).some((note) => note.isTieDestination || isHammerOrSlide(note)))
    .map(({ bar }) => placeOf(bar));
  if (connected.length > 0) {
    throw new EditError(
      'invalid-target',
      'These drum bars contain a tie, hammer-on or slide, which cannot be written on drums here. Correct them in Guitar Pro first, or leave them out:',
      connected,
    );
  }
}

function isHammerOrSlide(note: Note): boolean {
  return note.isHammerPullOrigin || note.slideOutType !== alphaTab.model.SlideOutType.None;
}

function notesOf(bar: Bar): Note[] {
  return bar.voices.flatMap((voice) => voice.beats.flatMap((beat) => beat.notes));
}

function placeOf(bar: Bar): string {
  return `Track ${bar.staff.track.index + 1}, bar ${bar.index + 1}`;
}

function isEditable(staff: Staff): boolean {
  return staff.isStringed || staff.isPercussion;
}

function titleOf(staff: Staff): string {
  const { index, name, staves: all } = staff.track;
  return `Track ${index + 1} ${name}${all.length > 1 ? `, staff ${staff.index + 1}` : ''}`;
}

function fitBar(bar: Bar, target: Target): BarFit[] {
  if (bar.isEmpty || bar.masterBar.isFreeTime) return [];
  const length = signatureTicks(target.numerator, target.denominator);
  const voices = bar.voices.map((voice) => (voice.isEmpty ? undefined : fitVoice(voice, length, bar.masterBar.isAnacrusis)));
  const fitsAlready = voices.every((fit, v) => !fit || (fit.keep === bar.voices[v]!.beats.length && fit.gap === 0));
  return fitsAlready ? [] : [{ bar, voices }];
}

function fitVoice(voice: Voice, length: number, isPickup: boolean): VoiceFit {
  const { beats } = voice;
  const ends = beats.reduce<number[]>((sums, beat) => [...sums, (sums.at(-1) ?? 0) + beatTicks(beat)], []);
  const endOf = (count: number) => ends[count - 1] ?? 0;
  const gapAfter = (count: number) => (isPickup ? 0 : length - endOf(count));
  const isOnGrid = (ticks: number) => Math.abs(ticks - SHORTEST_REST_TICKS * Math.round(ticks / SHORTEST_REST_TICKS)) <= TOLERANCE_TICKS;
  const isFillable = (count: number) => isOnGrid(gapAfter(count));
  const isLeftAlone = (count: number) =>
    count < beats.length && beats[count - 1]!.graceType !== alphaTab.model.GraceType.None;
  const firstPastEnd = ends.findIndex((end) => end > length + TOLERANCE_TICKS);
  let keep = firstPastEnd === -1 ? beats.length : firstPastEnd;
  while (keep > 0 && keep < beats.length && (isLeftAlone(keep) || !isFillable(keep))) keep--;
  const reasonOf = (i: number) => {
    if (endOf(i) >= length - TOLERANCE_TICKS) return 'starts at or after the new end of the bar';
    if (ends[i]! > length + TOLERANCE_TICKS) return 'rings past the new end of the bar';
    return 'belongs to a group of notes that the new end of the bar splits';
  };
  return {
    keep,
    gap: Math.max(0, Math.round(gapAfter(keep))),
    total: endOf(beats.length),
    isIrregular: !isPickup && !isOnGrid(endOf(beats.length)),
    cut: beats.flatMap((beat, i) => (i >= keep && beat.notes.length > 0 ? [{ beat, reason: reasonOf(i) }] : [])),
  };
}

function describeCuts({ bar, voices }: BarFit): string[] {
  return voices.flatMap((fit, v) => (fit?.cut ?? []).map(({ beat, reason }) => `${voiceLabel(placeOf(bar), v)}, beat ${beat.index + 1}: ${reason}`));
}

function releaseFromCutNotes(score: Score, fits: readonly BarFit[]): void {
  const cut = new Set(fits.flatMap(({ voices }) => voices.flatMap((fit) => fit?.cut ?? [])).flatMap(({ beat }) => beat.notes));
  const rewritten = new Set(fits.map(({ bar }) => bar));
  const leadsToCut = (note: Note | null) => note !== null && cut.has(note);
  const connected = staves(score)
    .flatMap((staff) => staff.bars.flatMap(notesOf))
    .filter((note) => leadsToCut(note.tieOrigin) || leadsToCut(note.hammerPullDestination) || leadsToCut(note.slideTarget));
  const elsewhere = connected.filter((note) => !rewritten.has(note.beat.voice.bar));
  if (elsewhere.length > 0) {
    throw new EditError(
      'broken-links',
      'These notes are tied to a note that would be removed, or slide or hammer onto one, and their bars are not rewritten here. cutNotes does not allow this. Rewrite them with replace_bars first so that they stand alone, then call again:',
      elsewhere.map(positionOf),
    );
  }
  for (const note of connected) {
    if (leadsToCut(note.tieOrigin)) {
      note.isTieDestination = false;
      note.tieOrigin = null;
    }
    if (leadsToCut(note.hammerPullDestination)) {
      note.isHammerPullOrigin = false;
      note.hammerPullDestination = null;
    }
    if (leadsToCut(note.slideTarget)) {
      note.slideOutType = alphaTab.model.SlideOutType.None;
      note.slideTarget = null;
    }
  }
}

function restsOf(ticks: number): string[] {
  return REST_VALUES.reduce(
    ({ left, rests }, value) => {
      const size = signatureTicks(1, value);
      const count = Math.floor((left + TOLERANCE_TICKS) / size);
      return { left: left - count * size, rests: [...rests, ...Array.from({ length: count }, () => `r.${value}`)] };
    },
    { left: ticks, rests: [] as string[] },
  ).rests;
}

function editOf({ bar, voices }: BarFit): BarEdit {
  const notation = voices.map((fit, v) => (fit ? [...writeBeats(bar, bar.voices[v]!).slice(0, fit.keep), ...restsOf(fit.gap)].join(' ') : ''));
  const used = notation.slice(0, Math.max(1, notation.findLastIndex((voice) => voice !== '') + 1));
  return { track: bar.staff.track.index + 1, staff: bar.staff.index + 1, from: bar.index + 1, bars: [used.length === 1 ? used[0]! : used] };
}

function isBeamingRule(property: XmlElement): boolean {
  const id = Number(attribute(property, 'id'));
  return id === BEAMING_DURATION || (id >= BEAMING_GROUPS[0] && id <= BEAMING_GROUPS[1]);
}

function signatureSplices(gpif: string, changed: readonly Target[]): Splice[] {
  const masterBars = requiredChild(parseXml(gpif), 'MasterBars').children.filter((element) => element.name === 'MasterBar');
  return changed.flatMap((target) => {
    const masterBar = masterBars[target.index]!;
    const time = requiredChild(masterBar, 'Time');
    const properties = child(masterBar, 'XProperties');
    const beaming = properties?.children.filter(isBeamingRule) ?? [];
    const outdated = properties && beaming.length === properties.children.length ? [properties] : beaming;
    return [
      { start: time.contentStart, end: time.contentEnd, text: written(target) },
      ...(beaming.length > 0 ? outdated.map(({ start, end }) => ({ start, end, text: '' })) : []),
    ];
  });
}

interface Connection {
  readonly target: string;
  readonly isAdjacent: boolean;
}

const CONNECTIONS = {
  'tie from the previous note': (note: Note) =>
    note.tieOrigin && {
      target: [note.tieOrigin.beat.voice.bar.index, note.tieOrigin.fret].join(),
      isAdjacent: note.tieOrigin.beat === note.beat.previousBeat,
    },
  'tie to the next note': (note: Note) => note.tieDestination && LINKED,
  'hammer-on or pull-off to the next note': (note: Note) => reachOf(note, note.hammerPullDestination),
  'hammer-on or pull-off from the previous note': (note: Note) => note.hammerPullOrigin && LINKED,
  'slide to the next note': (note: Note) => reachOf(note, note.slideTarget),
} satisfies Record<string, (note: Note) => Connection | null>;

const LINKED: Connection = { target: 'linked', isAdjacent: true };

function reachOf(note: Note, target: Note | null): Connection | null {
  return (
    target && {
      target: [target.beat.voice.bar.index, target.beat.index, target.fret].join(),
      isAdjacent: target.beat === note.beat.nextBeat,
    }
  );
}

function isSameConnection(had: Connection | null, has: Connection | null): boolean {
  if (had === null || has === null) return had === has;
  return had.target === has.target && (has.isAdjacent || !had.isAdjacent);
}

function positionOf(note: Note): string {
  const { voice } = note.beat;
  const beat = `${voiceLabel(placeOf(voice.bar), voice.index)}, beat ${note.beat.index + 1}`;
  return voice.bar.staff.isPercussion ? beat : `${beat}, string ${voice.bar.staff.tuning.length - note.string + 1}`;
}

function findConnectionChanges(before: Score, after: Score): string[] {
  const afterStaves = staves(after);
  const changes = staves(before).flatMap((staff, s) =>
    staff.bars.flatMap((bar, b) =>
      bar.voices.flatMap((voice, v) =>
        voice.beats.flatMap((beat, i) =>
          beat.notes.flatMap((note, n) => {
            const counterpart = afterStaves[s]!.bars[b]!.voices[v]?.beats[i]?.notes[n];
            if (!counterpart) return [];
            return Object.entries(CONNECTIONS).flatMap(([name, describe]) => {
              const had = describe(note);
              if (isSameConnection(had, describe(counterpart))) return [];
              return [had === null ? `${positionOf(note)}: would need a new ${name}` : `${positionOf(note)}: loses its ${name}`];
            });
          }),
        ),
      ),
    ),
  );
  return [...new Set(changes)];
}

function verify(before: Score, after: Score, targets: readonly Target[], changed: readonly Target[], edited: readonly BarFit[]): void {
  const requested = new Map(targets.map((target) => [target.index, written(target)]));
  const signatures = after.masterBars.flatMap((masterBar, i) => {
    const expected = requested.get(i) ?? signatureOf(before.masterBars[i]!);
    return signatureOf(masterBar) === expected ? [] : [`bar ${i + 1} should be ${expected}, is ${signatureOf(masterBar)}`];
  });
  const lengths = staves(after)
    .filter(isEditable)
    .flatMap((staff) =>
      changed.flatMap(({ index }) => {
        const bar = staff.bars[index]!;
        const place = `Track ${staff.track.index + 1}, bar ${index + 1}`;
        return bar.voices.flatMap((voice, v) =>
          voice.isEmpty ? [] : findLengthProblem({ label: voiceLabel(place, v) }, voice, bar.masterBar),
        );
      }),
    );
  const rewritten = new Set(edited.map(({ bar }) => `${columnOf(bar.staff)}:${bar.index}`));
  const beforeStaves = staves(before);
  const others = staves(after).flatMap((staff, s) =>
    changedBars(beforeStaves[s], staff)
      .filter((bar) => !rewritten.has(`${columnOf(staff)}:${bar.index}`))
      .map((bar) => `${titleOf(staff)}, bar ${bar.index + 1} changed, but should not have`),
  );
  const problems = [...signatures, ...lengths, ...others];
  if (problems.length > 0) {
    throw new EditError('verification-failed', 'The saved file would not have the requested time signatures and complete bars:', problems);
  }
}

function verifyKeptNotes(after: Score, edited: readonly BarFit[]): void {
  const problems = edited.flatMap(({ bar, voices }) => {
    const saved = staves(after)[columnOf(bar.staff)]!.bars[bar.index]!;
    return voices.flatMap((fit, v) => {
      if (!fit) return [];
      const kept = writeBeats(bar, bar.voices[v]!).slice(0, fit.keep).join(' ');
      const savedVoice = saved.voices[v]!;
      const isKept = writeBeats(saved, savedVoice).slice(0, fit.keep).join(' ') === kept;
      const endsInRests = savedVoice.beats.slice(fit.keep).every((beat) => beat.isRest);
      return isKept && endsInRests ? [] : [`${voiceLabel(placeOf(bar), v)} should keep "${kept}" and end in rests`];
    });
  });
  if (problems.length > 0) {
    throw new EditError('verification-failed', 'The saved file would not keep the notes before the new end of these bars:', problems);
  }
}

function automatedInside(gpif: string, changed: readonly Target[]): Target[] {
  const tracks = requiredChild(parseXml(gpif), 'Tracks').children;
  const inside = new Set(
    tracks
      .flatMap((track) => child(track, 'Automations')?.children ?? [])
      .filter((automation) => Number(textOf(gpif, child(automation, 'Position'))) > 0)
      .map((automation) => Number(textOf(gpif, child(automation, 'Bar')))),
  );
  return changed.filter(({ index }) => inside.has(index));
}

function textOf(gpif: string, element: XmlElement | undefined): string {
  return element ? gpif.slice(element.contentStart, element.contentEnd).trim() : '';
}

function summarize(
  before: Score,
  gpif: string,
  targets: readonly Target[],
  changed: readonly Target[],
  fits: readonly BarFit[],
  cuts: readonly string[],
  linkChanges: readonly string[],
): string[] {
  const kindOf = ({ bar, voices }: BarFit) =>
    voices.some((fit) => fit && fit.cut.length > 0)
      ? 'cut'
      : voices.some((fit, v) => fit && fit.keep < bar.voices[v]!.beats.length)
        ? 'shortened'
        : 'padded';
  const barsOf = (staff: Staff, kind: string) =>
    ranges(fits.filter((fit) => columnOf(fit.bar.staff) === columnOf(staff) && kindOf(fit) === kind).map(({ bar }) => bar));
  const perStaff = staves(before).flatMap((staff) => {
    const [padded, shortened, cut] = ['padded', 'shortened', 'cut'].map((kind) => barsOf(staff, kind)) as [string, string, string];
    if (!isEditable(staff)) {
      const open = [padded, shortened].filter((bars) => bars !== 'none').join(', ');
      return open
        ? [`${titleOf(staff)} has no strings and was left as it is. Bars ${open} do not have the length of their new time signature. Correct them in Guitar Pro.`]
        : [];
    }
    const parts = [
      ...(padded !== 'none' ? [`rests added at the end of bars ${padded}`] : []),
      ...(shortened !== 'none' ? [`rests past the new end removed in bars ${shortened}`] : []),
      ...(cut !== 'none' ? [`notes removed in bars ${cut}`] : []),
    ];
    return parts.length > 0 ? [`${titleOf(staff)}: ${parts.join('; ')}`] : [];
  });
  const changedIndexes = new Set(changed.map(({ index }) => index));
  const unchanged = targets.filter(({ index }) => !changedIndexes.has(index));
  const masterBars = changed.map(({ index }) => before.masterBars[index]!);
  const free = masterBars.filter((masterBar) => masterBar.isFreeTime);
  const pickups = masterBars.filter((masterBar) => masterBar.isAnacrusis);
  const tempoInside = masterBars.filter((masterBar) => masterBar.tempoAutomations.some((automation) => automation.ratioPosition > 0));
  const automated = automatedInside(gpif, changed);
  const hasNewRests = fits.some(({ bar, voices }) => isEditable(bar.staff) && voices.some((fit) => fit && fit.gap > 0));
  return [
    ...perStaff,
    ...(cuts.length > 0 ? ['Notes that were removed:', ...cuts] : []),
    ...(linkChanges.length > 0 ? ['Connections that changed:', ...linkChanges] : []),
    ...(unchanged.length > 0 ? [`Bars ${ranges(unchanged)} already had the requested time signature and were left as they are.`] : []),
    ...(free.length > 0 ? [`Bars ${ranges(free)} are in free time, so their notes were left as they are.`] : []),
    ...(pickups.length > 0 ? [`Bars ${ranges(pickups)} are pickup bars, which may be shorter than their time signature, so no rests were added.`] : []),
    ...(tempoInside.length > 0
      ? [`Bars ${ranges(tempoInside)} have a tempo change inside the bar. It stays at the same fraction of the bar, so check where it falls now.`]
      : []),
    ...(automated.length > 0
      ? [`Bars ${ranges(automated)} have a volume, balance or sound change of a track inside the bar. It stays at the same fraction of the bar, so check where it falls now.`]
      : []),
    ...(hasNewRests
      ? ['A rest added at the end of a bar is only a placeholder. Rewrite those bars with replace_bars so that the phrase fits the new meter.']
      : []),
  ];
}
