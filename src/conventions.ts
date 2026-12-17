import { type XmlElement, attribute, child, parseXml, requiredChild } from './xml.js';

const SEMITONES: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACCIDENTALS: Readonly<Record<string, number>> = { '': 0, '#': 1, x: 2, b: -1, bb: -2 };

function pitchPattern(name: string): RegExp {
  return new RegExp(
    `<Property name="${name}">\\s*<Pitch>\\s*<Step>(\\w)</Step>\\s*<Accidental>([^<]*)</Accidental>\\s*<Octave>(-?\\d+)`,
  );
}

const CONCERT_PITCH = pitchPattern('ConcertPitch');
const WRITTEN_PITCH = pitchPattern('TransposedPitch');

function readPitch(note: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(note);
  if (!match) return undefined;
  const [, step, accidental, octave] = match;
  return SEMITONES[step!]! + ACCIDENTALS[accidental!]! + 12 * Number(octave);
}

function shiftOf(note: string): number | undefined {
  const concert = readPitch(note, CONCERT_PITCH);
  const written = readPitch(note, WRITTEN_PITCH);
  return concert === undefined || written === undefined ? undefined : written - concert;
}

export function applyConventions(gpif: string, writtenShift: number | undefined): string {
  return gpif.replace(/<Note id=[\s\S]*?<\/Note>/g, (note) =>
    alignWrittenOctave(note, writtenShift)
      .replace('<AntiAccent>normal<', '<AntiAccent>Normal<')
      .replace(/(<Property name="Midi">\s*<Number>)-?\d+/, (text, opening: string) => {
        const concert = readPitch(note, CONCERT_PITCH);
        return concert === undefined || concert < 0 ? text : `${opening}${concert}`;
      })
      .replace(
        '<Property name="HarmonicType">',
        '<Property name="Harmonic"><Enable /></Property><Property name="HarmonicType">',
      ),
  );
}

function alignWrittenOctave(note: string, writtenShift: number | undefined): string {
  const shift = shiftOf(note);
  if (shift === undefined || writtenShift === undefined) return note;
  const octaves = Math.round((writtenShift - shift) / 12);
  return note.replace(
    WRITTEN_PITCH,
    (text, _step, _accidental, octave: string) => `${text.slice(0, -octave.length)}${Number(octave) + octaves}`,
  );
}

export function findWrittenPitchShift(gpif: string, column: number): number | undefined {
  const root = parseXml(gpif);
  const text = (element: XmlElement | undefined) =>
    element ? gpif.slice(element.contentStart, element.contentEnd).trim() : '';
  const list = (element: XmlElement, name: string) => text(child(element, name)).split(/\s+/).filter(Boolean);
  const pool = (name: string) =>
    new Map(requiredChild(root, `${name}s`).children.map((e) => [attribute(e, 'id')!, e]));
  const follow = (parents: XmlElement[], listName: string, items: Map<string, XmlElement>) =>
    parents.flatMap((parent) => list(parent, listName)).flatMap((id) => items.get(id) ?? []);

  const bars = pool('Bar');
  const columnBars = requiredChild(root, 'MasterBars').children.flatMap(
    (masterBar) => bars.get(list(masterBar, 'Bars')[column] ?? '') ?? [],
  );
  const beats = follow(follow(columnBars, 'Voices', pool('Voice')), 'Beats', pool('Beat'));
  const shifts = new Map<number, number>();
  for (const note of follow(beats, 'Notes', pool('Note'))) {
    const shift = shiftOf(gpif.slice(note.start, note.end));
    if (shift !== undefined) shifts.set(shift, (shifts.get(shift) ?? 0) + 1);
  }
  return [...shifts].toSorted((a, b) => b[1] - a[1])[0]?.[0];
}
