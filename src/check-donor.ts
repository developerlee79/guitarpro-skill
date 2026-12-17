import type { Beat, Note, Staff } from './score.js';
import { type BeatNode, type NoteNode, type ParsedVoice, at, contentOf, hasEffect, notePropertiesOf, notesOf } from './notation.js';

const MAX_FRET = 36;

interface Placed {
  readonly voice: ParsedVoice;
  readonly beat: Beat;
  readonly node: BeatNode;
}

export function findMisreadNotes(voice: ParsedVoice, beats: readonly Beat[], target: Staff): string[] {
  if (voice.beats.length !== beats.length) {
    return [`${voice.label}: ${voice.beats.length} beats were written but ${beats.length} were understood`];
  }
  return voice.beats.flatMap((node, i) => {
    const placed = { voice, beat: beats[i]!, node };
    return [...findChordProblems(placed, target), ...findNoteProblems(placed, target)];
  });
}

function findChordProblems({ voice, beat, node }: Placed, target: Staff): string[] {
  const name = beat.chord?.name;
  const isKnown = name === undefined || [...(target.chords?.values() ?? [])].some((chord) => chord.name === name);
  return isKnown ? [] : [`${at(voice, contentOf(node))}: the chord "${name}" is not defined on this track`];
}

function findNoteProblems({ voice, beat, node }: Placed, target: Staff): string[] {
  const nodes = notesOf(node);
  if (nodes.length !== beat.notes.length) {
    return [`${at(voice, node)}: ${nodes.length} notes were written but ${beat.notes.length} were understood`];
  }
  if (target.isPercussion) {
    return nodes.flatMap((noteNode, i) => {
      const sound = beat.voice.bar.staff.track.percussionArticulations[beat.notes[i]!.percussionArticulation];
      const isKnown = target.track.percussionArticulations.some((a) => a.uniqueId === sound?.uniqueId);
      if (!isKnown) return [`${at(voice, noteNode)}: the drum kit has no sound "${valueOf(noteNode)}"`];
      return hasEffect(notePropertiesOf(noteNode), 't', 'h', 'sl', 'ss')
        ? [`${at(voice, noteNode)}: ties, hammer-ons and slides cannot be written on drums`]
        : [];
    });
  }
  return nodes.flatMap((noteNode, i) => {
    const string = noteNode.noteString?.value;
    const position = at(voice, noteNode);
    if (string === undefined) return [`${position}: write this note as fret.string, like 0.6`];
    const earlier = nodes.slice(0, i).filter((n) => n.noteString?.value === string);
    if (!isTied(noteNode) && earlier.some((n) => !isTied(n))) {
      return [`${position}: string ${string} already has a note in this beat`];
    }
    const value = valueOf(noteNode);
    if (typeof value === 'number' && (value < 0 || value > MAX_FRET)) return [`${position}: fret ${value} does not exist`];
    const note = beat.notes.filter((n) => target.tuning.length - n.string + 1 === string)[earlier.length];
    if (!note) return [`${position}: the note on string ${string} was not understood`];
    const problems = findLinkProblems(voice, noteNode, note);
    const isSameFret = typeof value !== 'number' || note.fret === value;
    return problems.length > 0 || isSameFret
      ? problems
      : [`${position}: fret ${value} cannot be tied to fret ${note.fret}`];
  });
}

function findLinkProblems(voice: ParsedVoice, node: NoteNode, note: Note): string[] {
  const properties = notePropertiesOf(node);
  const position = at(voice, node);
  return [
    ...(isTied(node) && note.tieOrigin === null ? [`${position}: there is no note before it to tie to`] : []),
    ...(hasEffect(properties, 'h') && note.hammerPullDestination === null
      ? [`${position}: the hammer-on or pull-off has no next note on the same string`]
      : []),
    ...(hasEffect(properties, 'sl', 'ss') && note.slideTarget === null
      ? [`${position}: the slide has no next note on the same string`]
      : []),
  ];
}

function isTied(node: NoteNode): boolean {
  return valueOf(node) === '-' || hasEffect(notePropertiesOf(node), 't');
}

function valueOf({ noteValue }: NoteNode): string | number | undefined {
  const { value, text } = noteValue as { value?: number; text?: string };
  return value ?? text;
}
