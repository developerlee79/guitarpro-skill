import * as alphaTab from '@coderline/alphatab';
import { findMisreadNotes } from './check-donor.js';
import { openArchive, saveArchive } from './container.js';
import { applyConventions, findWrittenPitchShift } from './conventions.js';
import { EditError } from './errors.js';
import { graftBars } from './graft.js';
import { type LinkChange, findLinkChanges } from './links.js';
import { type DonorBar, compileBars, parseVoice, voiceLabel, writeVoice } from './notation.js';
import { type Bar, type Score, type Staff, assertBarRange, columnOf, findStaff, loadScore } from './score.js';
import { findLengthProblem } from './timing.js';

export interface BarEdit {
  readonly track: number;
  readonly staff?: number;
  readonly from: number;
  readonly bars: readonly (string | readonly string[])[];
}

export interface ReplaceOptions {
  readonly allowBrokenLinks?: boolean;
  readonly acceptsNewLinks?: boolean;
}

export interface ReplaceResult {
  readonly bytes: Uint8Array;
  readonly linkChanges: readonly string[];
}

const SILENCE = 'r.1';
const LINK_REACH = 3;

export function replaceBars(
  bytes: Uint8Array,
  requested: readonly BarEdit[],
  options: ReplaceOptions = {},
): ReplaceResult {
  const archive = openArchive(bytes);
  const before = loadScore(bytes);
  assertTargets(before, requested);
  const edits = joinAdjacent(requested);

  const donors = edits.map((edit) => prepareDonor(before, archive.gpif, edit));
  const gpif = donors.reduce((source, donor) => graftBars(source, donor.gpif, donor.placements), archive.gpif);
  const result = saveArchive({ ...archive, gpif });

  const after = loadScore(result);
  verifyReplacedBars(after, edits, donors);
  return { bytes: result, linkChanges: checkLinks(before, after, requested, options) };
}

export function checkLinks(before: Score, after: Score, requested: readonly BarEdit[], options: ReplaceOptions = {}): string[] {
  const edits = joinAdjacent(requested);
  const changes = edits.flatMap((edit) => findEdgeChanges(before, after, edit, edits));
  const losses = changes.filter((change) => change.isLoss);
  const refused = options.acceptsNewLinks ? changes.filter((change) => change.isLoss || !change.isBefore) : changes;
  if (refused.length > 0 && !options.allowBrokenLinks) {
    throw new EditError(
      'broken-links',
      'Notes next to the replaced bars are connected to them. Keep the connection or include those bars in the edit:',
      describe(losses.length > 0 ? losses : changes),
    );
  }
  return describe(changes);
}

function describe(changes: readonly LinkChange[]): string[] {
  return [...new Set(changes.map((change) => change.text))];
}

function assertTargets(score: Score, edits: readonly BarEdit[]): void {
  if (edits.length === 0) throw new EditError('invalid-target', 'There is nothing to replace.');
  const seen = new Set<string>();
  for (const edit of edits) {
    const staff = findStaff(score, edit.track, edit.staff);
    assertBarRange(staff, edit.from, edit.from + edit.bars.length - 1);
    if (!staff.isPercussion && !staff.isStringed) {
      throw new EditError('invalid-target', `Track ${edit.track} has no strings. Only tabs and drums can be edited.`);
    }
    for (const index of replacedIndexes(edit)) {
      const key = `${columnOf(staff)}:${index}`;
      if (seen.has(key)) {
        throw new EditError('invalid-target', `Track ${edit.track}, bar ${index + 1} is replaced more than once.`);
      }
      seen.add(key);
    }
  }
}

function joinAdjacent(edits: readonly BarEdit[]): BarEdit[] {
  const ordered = edits.toSorted(
    (a, b) => a.track - b.track || (a.staff ?? 1) - (b.staff ?? 1) || a.from - b.from,
  );
  return ordered.reduce<BarEdit[]>((joined, edit) => {
    const previous = joined.at(-1);
    const continues =
      previous !== undefined && isSameStaff(previous, edit) && previous.from + previous.bars.length === edit.from;
    return continues
      ? [...joined.slice(0, -1), { ...previous, bars: [...previous.bars, ...edit.bars] }]
      : [...joined, edit];
  }, []);
}

function isSameStaff(a: BarEdit, b: BarEdit): boolean {
  return a.track === b.track && (a.staff ?? 1) === (b.staff ?? 1);
}

function replacedIndexes(edit: BarEdit): number[] {
  return edit.bars.map((_, i) => edit.from - 1 + i);
}

function contextBar(bar: Bar | undefined, fallback: Bar): DonorBar {
  const { index, masterBar } = bar ?? fallback;
  const dynamics = alphaTab.model.DynamicValue[firstDynamics(fallback)]!.toLowerCase();
  const voices =
    bar && !bar.isEmpty ? bar.voices.map((voice) => writeVoice(bar, voice)) : [`${SILENCE}{dy ${dynamics}}`];
  return {
    voices: voices.map((voice, v) => parseVoice(voice, voiceLabel(`Bar ${index + 1} (unchanged)`, v))),
    numerator: masterBar.timeSignatureNumerator,
    denominator: masterBar.timeSignatureDenominator,
  };
}

function firstDynamics(bar: Bar): alphaTab.model.DynamicValue {
  return bar.voices[0]?.beats[0]?.dynamics ?? alphaTab.model.DynamicValue.MF;
}

interface Donor {
  readonly score: Score;
  readonly gpif: string;
  readonly placements: readonly { masterBar: number; column: number; donorMasterBar: number }[];
}

function prepareDonor(score: Score, gpif: string, edit: BarEdit): Donor {
  const staff = findStaff(score, edit.track, edit.staff);
  const indexes = replacedIndexes(edit);
  const replaced = edit.bars.map((bar, i): DonorBar => {
    const masterBar = score.masterBars[indexes[i]!]!;
    return {
      voices: (typeof bar === 'string' ? [bar] : bar).map((voice, v) =>
        parseVoice(voice, voiceLabel(`Track ${edit.track}, bar ${masterBar.index + 1}`, v)),
      ),
      numerator: masterBar.timeSignatureNumerator,
      denominator: masterBar.timeSignatureDenominator,
    };
  });

  const first = staff.bars[indexes[0]!]!;
  const last = staff.bars[indexes.at(-1)!]!;
  const lead = Array.from({ length: LINK_REACH }, (_, i) => first.index - LINK_REACH + i);
  const donor = compileBars(staff, [
    ...lead.map((index) => contextBar(staff.bars[index], first)),
    ...replaced,
    contextBar(staff.bars[last.index + 1], last),
  ]);

  const compiled = replaced.map((bar, i) => ({
    ...bar,
    masterBar: score.masterBars[indexes[i]!]!,
    compiledVoices: donor.tracks[0]!.staves[0]!.bars[lead.length + i]!.voices,
  }));
  const misread = compiled.flatMap(({ voices, compiledVoices }) =>
    voices.flatMap((voice, v) => findMisreadNotes(voice, voice.text === '' ? [] : compiledVoices[v]!.beats, staff)),
  );
  if (misread.length > 0) throw new EditError('invalid-notation', 'The notation could not be used:', misread);
  const lengths = compiled.flatMap(({ voices, compiledVoices, masterBar }) =>
    voices.flatMap((voice, v) => (voice.text === '' ? [] : findLengthProblem(voice, compiledVoices[v]!, masterBar))),
  );
  if (lengths.length > 0) {
    throw new EditError('wrong-bar-length', 'Some bars do not match their time signature:', lengths);
  }

  adoptTrack(donor, staff, [...lead, ...indexes, last.index + 1]);
  const shift = findWrittenPitchShift(gpif, columnOf(staff));
  if (shift !== undefined) donor.tracks[0]!.staves[0]!.displayTranspositionPitch = -shift;
  const exported = new alphaTab.exporter.Gp7Exporter().export(donor, new alphaTab.Settings());
  return {
    score: donor,
    gpif: applyConventions(openArchive(exported).gpif, shift),
    placements: indexes.map((masterBar, i) => ({ masterBar, column: columnOf(staff), donorMasterBar: lead.length + i })),
  };
}

function adoptTrack(donor: Score, target: Staff, sourceIndexes: readonly number[]): void {
  const track = donor.tracks[0]!;
  const staff = track.staves[0]!;
  const articulations = target.track.percussionArticulations;
  const chords = [...(target.chords ?? [])];

  staff.displayTranspositionPitch = target.displayTranspositionPitch;
  staff.transpositionPitch = target.transpositionPitch;

  staff.bars.forEach((bar, i) => {
    const source = target.bars[sourceIndexes[i]!];
    if (source) {
      bar.keySignature = source.keySignature;
      bar.keySignatureType = source.keySignatureType;
    }
    for (const beat of bar.voices.flatMap((voice) => voice.beats)) {
      const chord = chords.find(([, { name }]) => name === beat.chord?.name);
      if (chord) beat.chordId = chord[0];
      if (staff.isPercussion) {
        for (const note of beat.notes) {
          const sound = track.percussionArticulations[note.percussionArticulation];
          note.percussionArticulation = articulations.findIndex((a) => a.uniqueId === sound?.uniqueId);
        }
      }
    }
  });
  if (staff.isPercussion) track.percussionArticulations = articulations;
  if (target.chords) staff.chords = target.chords;
}

function verifyReplacedBars(after: Score, edits: readonly BarEdit[], donors: readonly Donor[]): void {
  edits.forEach((edit, e) => {
    const staff = findStaff(after, edit.track, edit.staff);
    replacedIndexes(edit).forEach((index, i) => {
      const actual = staff.bars[index]!;
      const expected = donors[e]!.score.tracks[0]!.staves[0]!.bars[LINK_REACH + i]!;
      const actualVoices = actual.voices.map((v) => writeVoice(actual, v)).join('\n').trim();
      const expectedVoices = expected.voices.map((v) => writeVoice(expected, v)).join('\n').trim();
      if (actualVoices !== expectedVoices) {
        throw new EditError('verification-failed', 'The saved file does not contain the requested notes:', [
          `Track ${edit.track}, bar ${index + 1} should be: ${expectedVoices}`,
          `Track ${edit.track}, bar ${index + 1} is: ${actualVoices}`,
        ]);
      }
    });
  });
}

function findEdgeChanges(before: Score, after: Score, edit: BarEdit, edits: readonly BarEdit[]): LinkChange[] {
  const staffBefore = findStaff(before, edit.track, edit.staff);
  const staffAfter = findStaff(after, edit.track, edit.staff);
  const replaced = new Set(edits.filter((e) => isSameStaff(e, edit)).flatMap(replacedIndexes));
  const start = edit.from - 1;
  const end = start + edit.bars.length;
  const reach = Array.from({ length: LINK_REACH }, (_, i) => i);
  return [...reach.map((i) => start - LINK_REACH + i), ...reach.map((i) => end + i)]
    .filter((index) => !replaced.has(index))
    .flatMap((index) =>
      findLinkChanges(staffBefore.bars[index], staffAfter.bars[index]).map(({ isLoss, text }) => ({
        isLoss,
        text: `Track ${edit.track}, ${text}`,
        isBefore: index < start,
      })),
    );
}
