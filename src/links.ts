import type { Bar, Note } from './score.js';

const LINKS = {
  'tie from the previous note': (note: Note) =>
    note.tieOrigin === null
      ? null
      : [note.tieOrigin.beat.voice.bar.index, note.tieOrigin.fret, note.tieOrigin.beat === note.beat.previousBeat].join(),
  'tie to the next note': (note: Note) => linked(note.tieDestination),
  'hammer-on or pull-off to the next note': (note: Note) => linked(note.hammerPullDestination),
  'hammer-on or pull-off from the previous note': (note: Note) => linked(note.hammerPullOrigin),
  'slide to the next note': (note: Note) => linked(note.slideTarget),
} as const;

function linked(target: Note | null): string | null {
  return target === null ? null : 'linked';
}

function notes(bar: Bar): { note: Note; position: string }[] {
  return bar.voices.flatMap((voice) =>
    voice.beats.flatMap((beat) =>
      beat.notes.map((note) => ({
        note,
        position: `bar ${bar.index + 1}, beat ${beat.index + 1}, string ${bar.staff.tuning.length - note.string + 1}`,
      })),
    ),
  );
}

export interface LinkChange {
  readonly isLoss: boolean;
  readonly text: string;
  readonly isBefore?: boolean;
}

export function findLinkChanges(before: Bar | undefined, after: Bar | undefined): LinkChange[] {
  if (!before || !after) return [];
  const afterNotes = notes(after);
  return notes(before).flatMap(({ note, position }, i) => {
    const counterpart = afterNotes[i]!.note;
    return Object.entries(LINKS).flatMap(([name, describeLink]) => {
      const had = describeLink(note);
      const has = describeLink(counterpart);
      if (had === has) return [];
      const isLoss = had !== null;
      return [{ isLoss, text: isLoss ? `${position}: loses its ${name}` : `${position}: would need a new ${name}` }];
    });
  });
}
