import * as alphaTab from '@coderline/alphatab';
import { type GpArchive, openArchive, saveArchive } from './container.js';
import { changedBars } from './describe.js';
import { EditError } from './errors.js';
import { type Score, type Staff, loadScore } from './score.js';
import { type Splice, type XmlElement, applySplices, attribute, child, parseXml, requiredChild } from './xml.js';

export type Instrument = 'drums' | 'bass' | 'guitar';

export interface NewTrack {
  readonly instrument: Instrument;
  readonly name?: string;
  readonly tuning?: readonly string[];
}

interface PlannedTrack {
  readonly instrument: Instrument;
  readonly name: string;
  readonly tuning: readonly number[];
  readonly program: number;
  readonly channels: readonly [number, number];
  readonly port: number;
}

const NAMES: Readonly<Record<Instrument, string>> = { drums: 'Drums', bass: 'Bass', guitar: 'Guitar' };
const CLEFS: Readonly<Record<Instrument, string>> = { drums: 'Neutral', bass: 'F4', guitar: 'G2' };
const TUNING_FAMILIES: Readonly<Record<Instrument, string>> = { drums: 'Undefined', bass: 'Bass', guitar: 'Guitar' };
const STANDARD_GUITAR = [64, 59, 55, 50, 45, 40];
const STANDARD_BASS = [43, 38, 33, 28];
const BASS_STRINGS = 4;
const OCTAVE = 12;
const NOTE_NAME = /^([A-G])(#|b)?(\d)$/;
const SEMITONES: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACCIDENTALS: Readonly<Record<string, number>> = { '#': 1, b: -1 };
const LOWEST_PITCH = 12;
const HIGHEST_PITCH = 127;
const UNWRITABLE_IN_A_NAME = /\]\]>|[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u;
const DRUM_KIT_PROGRAM = 0;
const FINGERED_BASS_PROGRAM = 33;
const STEEL_GUITAR_PROGRAM = 25;
const GUITAR_PROGRAMS = { first: 24, last: 31 };
const DRUM_CHANNEL = 9;
const CHANNELS = 16;
const SHOWS_STANDARD_NOTATION = 1;
const SHOWS_TABLATURE = 2;
const VISIBLE = 0xff;
const PART_CONFIGURATION = 'Content/PartConfiguration';
const LAYOUT_CONFIGURATION = 'Content/LayoutConfiguration';
const LAYOUT_HEADER_BYTES = 6;
const VIEW_HEADER_BYTES = 5;
const LAST_NUMBER_BYTES = 4;

export function addTracks(bytes: Uint8Array, requested: readonly NewTrack[]): Uint8Array {
  const archive = openArchive(bytes);
  const before = loadScore(bytes);
  assertRequest(requested);
  const root = parseXml(archive.gpif);
  const existing = requiredChild(root, 'Tracks').children.flatMap((track) => storedChannels(archive.gpif, track));
  const planned = requested.reduce<PlannedTrack[]>((done, track) => [...done, plan(before, track, [...existing, ...done.flatMap(({ channels }) => channels)])], []);
  const extendsViews = hasOneViewPerTrack(archive, root, before.tracks.length);

  const result = saveArchive({
    entries: extendsViews ? withViews(archive.entries, before.tracks.length, planned) : archive.entries,
    gpif: withTracks(archive.gpif, root, planned, extendsViews),
  });
  verify(before, loadScore(result), planned, openArchive(result), extendsViews);
  return result;
}

function assertRequest(requested: readonly NewTrack[]): void {
  if (requested.length === 0) throw new EditError('invalid-target', 'There is no track to add.');
  const problems = requested.flatMap((track, i) => {
    const label = `tracks[${i}]`;
    const misnamed = (track.tuning ?? []).filter((note) => !NOTE_NAME.test(note) || pitchOf(note) < LOWEST_PITCH || pitchOf(note) > HIGHEST_PITCH);
    return [
      ...(track.instrument === 'drums' && track.tuning ? [`${label}: drums have no strings, so leave out tuning`] : []),
      ...(track.tuning?.length === 0 ? [`${label}: tuning needs at least one string`] : []),
      ...(misnamed.length > 0 ? [`${label}: write each string as a note with its octave from C0 to G9, such as E2 or F#1. Not valid: ${misnamed.join(', ')}`] : []),
      ...(track.name !== undefined && UNWRITABLE_IN_A_NAME.test(track.name) ? [`${label}: the name must not contain ]]> or control characters such as a line break`] : []),
    ];
  });
  if (problems.length > 0) throw new EditError('invalid-target', 'These tracks cannot be added:', problems);
}

function pitchOf(note: string): number {
  const [, step, accidental = '', octave] = NOTE_NAME.exec(note)!;
  return SEMITONES[step!]! + (ACCIDENTALS[accidental] ?? 0) + OCTAVE * (Number(octave) + 1);
}

function noteName(pitch: number): string {
  return alphaTab.model.Tuning.getTextForTuning(pitch, true);
}

function isGuitar(staff: Staff): boolean {
  const { program } = staff.track.playbackInfo;
  return staff.isStringed && !staff.isPercussion && program >= GUITAR_PROGRAMS.first && program <= GUITAR_PROGRAMS.last;
}

function storedChannels(gpif: string, track: XmlElement): number[] {
  return (child(track, 'MidiConnection')?.children ?? [])
    .filter(({ name }) => name === 'PrimaryChannel' || name === 'SecondaryChannel')
    .flatMap((channel) => ids(gpif, channel).map(Number));
}

function plan(score: Score, track: NewTrack, usedChannels: readonly number[]): PlannedTrack {
  const guitar = score.tracks.flatMap(({ staves }) => staves).find(isGuitar);
  const port = score.tracks[0]!.playbackInfo.port;
  const name = track.name ?? NAMES[track.instrument];
  if (track.instrument === 'drums') {
    return { instrument: 'drums', name, tuning: [], program: DRUM_KIT_PROGRAM, channels: [DRUM_CHANNEL, DRUM_CHANNEL], port };
  }
  const taken = new Set([DRUM_CHANNEL, ...usedChannels]);
  const [primary, secondary] = Array.from({ length: CHANNELS }, (_, channel) => channel).filter((channel) => !taken.has(channel));
  if (primary === undefined || secondary === undefined) {
    throw new EditError(
      'unsupported-file',
      'This song has fewer than two free MIDI channels, so a new track would play with the sound of another one. Add the track in Guitar Pro.',
    );
  }
  const channels: [number, number] = [primary, secondary];
  const requested = track.tuning?.map(pitchOf);
  if (track.instrument === 'bass') {
    const tuning = requested ?? guitar?.tuning.slice(-BASS_STRINGS).map((pitch) => pitch - OCTAVE) ?? STANDARD_BASS;
    if (tuning.some((pitch) => pitch < LOWEST_PITCH)) {
      throw new EditError(
        'invalid-target',
        `The lowest strings of the first guitar an octave lower (${tuning.map(noteName).join(' ')}) are too low for a bass. Give the tuning of the bass.`,
      );
    }
    return { instrument: 'bass', name, tuning, program: FINGERED_BASS_PROGRAM, channels, port };
  }
  return {
    instrument: 'guitar',
    name,
    tuning: requested ?? guitar?.tuning ?? STANDARD_GUITAR,
    program: guitar?.track.playbackInfo.program ?? STEEL_GUITAR_PROGRAM,
    channels,
    port,
  };
}

function donorNotation({ instrument, tuning, program }: PlannedTrack): string {
  return instrument === 'drums'
    ? `\\track \\staff {score} \\instrument percussion \\instrument ${program} \\articulation defaults r.1`
    : `\\track \\staff {score tabs} \\tuning (${tuning.map(noteName).join(' ')}) \\instrument ${program} r.1`;
}

function trackXml(track: PlannedTrack, id: number): string {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(donorNotation(track), new alphaTab.Settings());
  const donor = importer.readScore();
  const [primaryChannel, secondaryChannel] = track.channels;
  donor.tracks[0]!.name = track.name;
  Object.assign(donor.tracks[0]!.playbackInfo, { primaryChannel, secondaryChannel, port: track.port });
  const gpif = openArchive(new alphaTab.exporter.Gp7Exporter().export(donor, new alphaTab.Settings())).gpif;
  const element = requiredChild(requiredChild(parseXml(gpif), 'Tracks'), 'Track');
  return gpif
    .slice(element.start, element.end)
    .replace(/^<Track id="\d+">/, `<Track id="${id}">`)
    .replace(/<Instrument>[^<]*<\/Instrument>/, `<Instrument>${TUNING_FAMILIES[track.instrument]}</Instrument>`);
}

function ids(source: string, element: XmlElement): string[] {
  return source.slice(element.contentStart, element.contentEnd).trim().split(/\s+/).filter(Boolean);
}

function nextId(pool: XmlElement): number {
  return 1 + pool.children.reduce((max, element) => Math.max(max, Number(attribute(element, 'id'))), -1);
}

function withTracks(gpif: string, root: XmlElement, planned: readonly PlannedTrack[], extendsViews: boolean): string {
  const tracks = requiredChild(root, 'Tracks');
  const bars = requiredChild(root, 'Bars');
  const listed = requiredChild(requiredChild(root, 'MasterTrack'), 'Tracks');
  const masterBars = requiredChild(root, 'MasterBars').children.filter(({ name }) => name === 'MasterBar');
  const firstTrack = nextId(tracks);
  const firstBar = nextId(bars);
  const barId = (masterBar: number, track: number) => firstBar + masterBar * planned.length + track;
  const extended = (list: XmlElement, added: readonly number[]): Splice => ({
    start: list.contentStart,
    end: list.contentEnd,
    text: [...ids(gpif, list), ...added].join(' '),
  });

  return applySplices(gpif, [
    extended(listed, planned.map((_, i) => firstTrack + i)),
    { start: tracks.contentEnd, end: tracks.contentEnd, text: planned.map((track, i) => trackXml(track, firstTrack + i)).join('') },
    ...masterBars.map((masterBar, m) => extended(requiredChild(masterBar, 'Bars'), planned.map((_, i) => barId(m, i)))),
    {
      start: bars.contentEnd,
      end: bars.contentEnd,
      text: masterBars
        .flatMap((_, m) => planned.map(({ instrument }, i) => `<Bar id="${barId(m, i)}"><Clef>${CLEFS[instrument]}</Clef><Voices>-1 -1 -1 -1</Voices></Bar>`))
        .join(''),
    },
    ...(extendsViews ? scoreViewSplices(root, planned.length) : []),
  ]);
}

function scoreViewSplices(root: XmlElement, count: number): Splice[] {
  const views = child(root, 'ScoreViews');
  if (!views) return [];
  return [{ start: views.contentEnd, end: views.contentEnd, text: Array.from({ length: count }, (_, i) => `<ScoreView id="${nextId(views) + i}"/>`).join('') }];
}

function viewSizes(parts: Uint8Array): number[] | undefined {
  const read = new DataView(parts.buffer, parts.byteOffset, parts.byteLength);
  if (parts.length < 4) return undefined;
  const sizes: number[] = [];
  let offset = 4;
  for (let view = 0; view < read.getInt32(0); view++) {
    if (offset + VIEW_HEADER_BYTES > parts.length) return undefined;
    const size = read.getInt32(offset + 1);
    if (size < 0) return undefined;
    sizes.push(size);
    offset += VIEW_HEADER_BYTES + size;
  }
  return offset + LAST_NUMBER_BYTES <= parts.length ? sizes : undefined;
}

function hasOneViewPerTrack(archive: GpArchive, root: XmlElement, trackCount: number): boolean {
  const parts = archive.entries[PART_CONFIGURATION];
  const layout = archive.entries[LAYOUT_CONFIGURATION];
  const sizes = parts && viewSizes(parts);
  if (!sizes || !layout) return false;
  const listed = child(root, 'ScoreViews');
  return (
    sizes.length === trackCount + 1 &&
    sizes[0] === trackCount &&
    sizes.slice(1).every((size) => size === 1) &&
    layout.length >= LAYOUT_HEADER_BYTES + 2 * trackCount &&
    (!listed || listed.children.length === sizes.length)
  );
}

function withViews(entries: GpArchive['entries'], trackCount: number, planned: readonly PlannedTrack[]): GpArchive['entries'] {
  const parts = entries[PART_CONFIGURATION]!;
  const layout = entries[LAYOUT_CONFIGURATION]!;
  const viewsEnd = 4 + VIEW_HEADER_BYTES + trackCount + trackCount * (VIEW_HEADER_BYTES + 1);
  const flags = planned.map(({ instrument }) => (instrument === 'drums' ? SHOWS_STANDARD_NOTATION : SHOWS_STANDARD_NOTATION | SHOWS_TABLATURE));
  const shown = planned.map(() => VISIBLE);
  const int32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  const fullScoreEnd = 4 + VIEW_HEADER_BYTES + trackCount;
  const fullScoreLayoutEnd = LAYOUT_HEADER_BYTES + trackCount;
  const layoutViewsEnd = fullScoreLayoutEnd + trackCount;
  return {
    ...entries,
    [PART_CONFIGURATION]: Uint8Array.from([
      ...int32(trackCount + 1 + planned.length),
      parts[4]!,
      ...int32(trackCount + planned.length),
      ...parts.subarray(4 + VIEW_HEADER_BYTES, fullScoreEnd),
      ...flags,
      ...parts.subarray(fullScoreEnd, viewsEnd),
      ...flags.flatMap((flag) => [0, ...int32(1), flag]),
      ...parts.subarray(viewsEnd),
    ]),
    [LAYOUT_CONFIGURATION]: Uint8Array.from([
      ...layout.subarray(0, fullScoreLayoutEnd),
      ...shown,
      ...layout.subarray(fullScoreLayoutEnd, layoutViewsEnd),
      ...shown,
      ...layout.subarray(layoutViewsEnd),
    ]),
  };
}

function describeTrack(track: Score['tracks'][number]): string {
  const staves = track.staves.map((staff) => [staff.tuning.join(' '), staff.showTablature, staff.showStandardNotation].join('/'));
  return [track.name, track.playbackInfo.program, track.isVisibleOnMultiTrack, ...staves].join(', ');
}

function verify(before: Score, after: Score, planned: readonly PlannedTrack[], saved: GpArchive, extendsViews: boolean): void {
  const added = after.tracks.slice(before.tracks.length);
  const root = parseXml(saved.gpif);
  const savedTracks = requiredChild(root, 'Tracks').children.slice(-planned.length);
  const listed = child(root, 'ScoreViews');
  const views = before.tracks.length + 1 + planned.length;
  const problems = [
    ...(added.length === planned.length ? [] : [`${planned.length} tracks should be added, ${after.tracks.length - before.tracks.length} were`]),
    ...(extendsViews && listed && listed.children.length !== views ? [`the file should list ${views} views, lists ${listed.children.length}`] : []),
    ...before.tracks.flatMap((track) => {
      const saved = after.tracks[track.index]!;
      return [
        ...(describeTrack(saved) === describeTrack(track) ? [] : [`track ${track.index + 1} should be ${describeTrack(track)}, is ${describeTrack(saved)}`]),
        ...track.staves.flatMap((staff) => changedBars(staff, saved.staves[staff.index]!).map((bar) => `track ${track.index + 1}, bar ${bar.index + 1} changed`)),
      ];
    }),
    ...added.flatMap((track, i) => {
      const label = `track ${track.index + 1}`;
      const staff = track.staves[0]!;
      const { instrument, name, tuning, program, channels } = planned[i]!;
      const savedChannels = storedChannels(saved.gpif, savedTracks[i]!);
      return [
        ...(track.name === name ? [] : [`${label} should be named ${name}, is ${track.name}`]),
        ...(staff.isPercussion === (instrument === 'drums') ? [] : [`${label} should be ${instrument}`]),
        ...(track.playbackInfo.program === program ? [] : [`${label} should have MIDI program ${program}, has ${track.playbackInfo.program}`]),
        ...(savedChannels.join(' ') === channels.join(' ') ? [] : [`${label} should use MIDI channels ${channels.join(' ')}, uses ${savedChannels.join(' ')}`]),
        ...(instrument === 'drums' || staff.showTablature ? [] : [`${label} should be shown as tablature`]),
        ...(instrument === 'drums' || staff.tuning.join(' ') === tuning.join(' ')
          ? []
          : [`${label} should be tuned ${tuning.map(noteName).join(' ')}, is ${staff.tuning.map(noteName).join(' ')}`]),
        ...(staff.bars.length === before.masterBars.length ? [] : [`${label} should have ${before.masterBars.length} bars, has ${staff.bars.length}`]),
      ];
    }),
  ];
  if (problems.length > 0) throw new EditError('verification-failed', 'The saved file does not have the requested tracks:', problems);
}
