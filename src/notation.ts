import * as alphaTab from '@coderline/alphatab';
import { EditError } from './errors.js';
import type { Bar, Score, Staff, Voice } from './score.js';

interface SourceNode {
  readonly start?: { readonly offset: number };
  readonly end?: { readonly offset: number };
}

interface PropertyNode extends SourceNode {
  readonly property: { readonly text: string };
  readonly arguments?: { readonly arguments: readonly SourceNode[] };
}

interface PropertyListNode extends SourceNode {
  readonly properties: readonly PropertyNode[];
  readonly closeBrace?: SourceNode;
}

export interface NoteNode extends SourceNode {
  readonly noteValue: SourceNode;
  readonly noteString?: { readonly value: number };
  readonly noteEffects?: PropertyListNode;
}

export interface BeatNode extends SourceNode {
  readonly notes?: SourceNode & { readonly notes: readonly NoteNode[] };
  readonly beatEffects?: PropertyListNode;
  readonly beatMultiplierValue?: { readonly value: number };
}

interface MetaDataNode extends SourceNode {
  readonly tag: { readonly tag: { readonly text: string } };
  readonly properties?: PropertyListNode;
}

interface BarNode {
  readonly metaData: readonly MetaDataNode[];
  readonly beats: readonly BeatNode[];
  readonly pipe?: SourceNode;
}

interface Problem extends SourceNode {
  readonly message: string;
}

function parse(notation: string): { bars: readonly BarNode[]; errors: readonly Problem[] } {
  const parser = new alphaTab.importer.alphaTex.AlphaTexParser(notation);
  const { bars } = parser.read();
  return { bars, errors: [...parser.lexerDiagnostics.errors, ...parser.parserDiagnostics.errors] };
}

const OUTSIDE_A_BAR = new Set(['tempo', 'volume', 'balance', 'instrument', 'bank', 'fermata', 'spd', 'sph', 'spu']);
const AUTOMATIC_STEM = /^beam \(?(up|down)\)?$/i;
const MAX_BEATS = 256;

interface SourceText {
  readonly length: number;
  slice(start: number, end?: number): string;
}

function codePoints(text: string): SourceText {
  const points = Array.from(text);
  return { length: points.length, slice: (start, end) => points.slice(start, end).join('') };
}

function view<T extends object>(target: T, overrides: Partial<Record<keyof T, unknown>>): T {
  return Object.create(
    target,
    Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, { value }])),
  ) as T;
}

function exportStaff(staff: Staff, bars: readonly Bar[]): string {
  const staffView = view(staff, { bars, index: 0, filledVoices: new Set([0]) });
  const trackView = view(staff.track, { staves: [staffView] });
  const scoreView = view(staff.track.score, { tracks: [trackView] });
  const settings = new alphaTab.Settings();
  settings.exporter.comments = false;
  settings.exporter.indent = 0;
  return new alphaTab.exporter.AlphaTexExporter().exportToString(scoreView, settings);
}

export function writeVoice(bar: Bar, voice: Voice, startsWithDynamics = true): string {
  return writeBeats(bar, voice, startsWithDynamics).join(' ');
}

export function writeBeats(bar: Bar, voice: Voice, startsWithDynamics = true): string[] {
  if (voice.isEmpty) return [];
  const notation = exportStaff(bar.staff, [view(bar, { index: 0, voices: [voice] })]);
  const beats = parse(notation).bars.flatMap((b) => b.beats);
  if (beats.length !== voice.beats.length) {
    throw new Error(`Bar ${bar.index + 1} has ${voice.beats.length} beats but ${beats.length} were written`);
  }
  const source = codePoints(notation);
  return beats.map((beat, i) => writeBeat(source, beat, startsWithDynamics && i === 0 ? voice.beats[0]!.dynamics : undefined));
}

function writeBeat(source: SourceText, beat: BeatNode, dynamics: alphaTab.model.DynamicValue | undefined): string {
  const effects = beat.beatEffects;
  const body = source.slice(beat.start!.offset, effects ? effects.start!.offset : beat.end!.offset).trim();
  const kept = (effects?.properties ?? []).flatMap((p, i, all) => {
    const end = all[i + 1]?.start ?? effects!.closeBrace!.start;
    const property = source.slice(p.start!.offset, end!.offset).trim();
    const isDropped = OUTSIDE_A_BAR.has(nameOf(p)) || AUTOMATIC_STEM.test(property);
    return isDropped ? [] : [property];
  });
  const all =
    dynamics === undefined
      ? kept
      : [...kept.filter((p) => !p.startsWith('dy ')), `dy ${alphaTab.model.DynamicValue[dynamics]!.toLowerCase()}`];
  return roundCurvePoints(all.length > 0 ? `${body}{${all.join(' ')}}` : body);
}

function roundCurvePoints(notation: string): string {
  return notation.replace(/"(?:\\.|[^"\\])*"|\d+\.\d{4,}/g, (match) =>
    match.startsWith('"') ? match : String(Number(Number(match).toFixed(3))),
  );
}

function nameOf(property: PropertyNode): string {
  return property.property.text.toLowerCase();
}

export function propertiesOf(beat: BeatNode): readonly PropertyNode[] {
  return [...(beat.beatEffects?.properties ?? []), ...notesOf(beat).flatMap(notePropertiesOf)];
}

export function notesOf(beat: BeatNode): readonly NoteNode[] {
  return beat.notes?.notes ?? [];
}

export function notePropertiesOf(note: NoteNode): readonly PropertyNode[] {
  return note.noteEffects?.properties ?? [];
}

export function hasEffect(properties: readonly PropertyNode[], ...names: readonly string[]): boolean {
  return properties.some((p) => names.includes(nameOf(p)));
}

export interface ParsedVoice {
  readonly label: string;
  readonly text: string;
  readonly beats: readonly BeatNode[];
}

export function at(voice: Pick<ParsedVoice, 'label'>, node: SourceNode): string {
  return `${voice.label}, column ${(node.start?.offset ?? 0) + 1}`;
}

export function contentOf(beat: BeatNode): SourceNode {
  return beat.notes?.start ? beat.notes : beat;
}

function textOf(voice: ParsedVoice, beat: BeatNode): string {
  const start = contentOf(beat).start!.offset;
  const next = voice.beats.find((b) => b.start!.offset > start);
  return codePoints(voice.text).slice(start, next?.start!.offset).trim();
}

export function parseVoice(text: string, label: string): ParsedVoice {
  if (text === '') return { label, text, beats: [] };
  const { bars, errors } = parse(`${text}\n|`);
  const beats = bars.flatMap((b) => b.beats);
  const pipes = bars.filter((b) => b.pipe).length;
  const voice = { label, text, beats };
  const syntax = errors.map((error) => `${at(voice, error)}: ${error.message}`);
  const structure = [
    ...(pipes === 0 ? [`${label}: a comment or text is never closed`] : []),
    ...(pipes > 1 ? [`${label}: one entry must hold exactly one bar, without "|"`] : []),
    ...(bars.some((b) => b.metaData.length > 0)
      ? [`${label}: tags that start with "\\" are not allowed. Only notes, rests and their effects can be replaced`]
      : []),
    ...(beats.length === 0 ? [`${label}: no notes or rests`] : []),
    ...beats
      .filter((b) => (b.beatMultiplierValue?.value ?? 1) > MAX_BEATS)
      .map((b) => `${at(voice, b)}: a beat can be repeated at most ${MAX_BEATS} times`),
    ...beats
      .flatMap(propertiesOf)
      .filter((p) => OUTSIDE_A_BAR.has(nameOf(p)))
      .map((p) => `${at(voice, p)}: "${p.property.text}" does not belong to a single bar and cannot be changed here`),
  ];
  const problems = syntax.length > 0 ? syntax : structure;
  if (problems.length > 0) throw new EditError('invalid-notation', 'The notation could not be used:', problems);
  return {
    ...voice,
    beats: beats.flatMap((b) => Array.from({ length: b.beatMultiplierValue?.value ?? 1 }, () => b)),
  };
}

interface Segment {
  readonly offset: number;
  readonly label: string;
}

export interface DonorBar {
  readonly voices: readonly ParsedVoice[];
  readonly numerator: number;
  readonly denominator: number;
}

export function compileBars(staff: Staff, bars: readonly DonorBar[]): Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  const { notation, segments } = writeDonor(staff, bars);
  importer.initFromString(notation, new alphaTab.Settings());
  try {
    return importer.readScore();
  } catch (cause) {
    const diagnostics = [
      ...importer.lexerDiagnostics.errors,
      ...importer.parserDiagnostics.errors,
      ...importer.semanticDiagnostics.errors,
    ];
    const problems =
      diagnostics.length > 0
        ? diagnostics.map((d) => {
            const offset = d.start?.offset ?? 0;
            const segment = segments.findLast((s) => s.offset <= offset);
            return segment ? `${segment.label}, column ${offset - segment.offset + 1}: ${d.message}` : d.message;
          })
        : findUnusableBeats(staff, bars);
    if (problems.length === 0) throw cause;
    throw new EditError('invalid-notation', 'The notation could not be used:', problems);
  }
}

function writeDonor(staff: Staff, bars: readonly DonorBar[]): { notation: string; segments: Segment[] } {
  const voiceCount = Math.max(...bars.map((b) => b.voices.length));
  const parts = [`${writeHeader(staff)}\n`];
  const segments: Segment[] = [];
  let offset = codePoints(parts[0]!).length;
  const append = (text: string) => {
    parts.push(text);
    offset += codePoints(text).length;
  };
  for (let v = 0; v < voiceCount; v++) {
    if (voiceCount > 1) append('\\voice\n');
    bars.forEach((bar, i) => {
      if (i > 0) append('\n|\n');
      if (v === 0) append(`\\ts (${bar.numerator} ${bar.denominator}) `);
      const voice = bar.voices[v];
      if (!voice) return;
      segments.push({ offset, label: voice.label });
      append(voice.text);
    });
    append('\n');
  }
  return { notation: parts.join(''), segments };
}

export function instrumentOf(staff: Staff): string {
  const metaData = parse(writeHeader(staff)).bars.flatMap((b) => b.metaData);
  const instrument = metaData.flatMap((m) => m.properties?.properties ?? []).find((p) => nameOf(p) === 'instrument');
  const { text, value } = instrument!.arguments!.arguments[0] as { text?: string; value?: number };
  return text ?? `MIDI program ${value}`;
}

function writeHeader(staff: Staff): string {
  const notation = exportStaff(staff, []);
  const metaData = parse(notation).bars.flatMap((b) => b.metaData);
  const track = metaData.find((m) => m.tag.tag.text === 'track');
  const syncPoint = metaData.find((m) => m.tag.tag.text === 'sync');
  return codePoints(notation).slice(track!.start!.offset, syncPoint?.start!.offset).trim();
}

function findUnusableBeats(staff: Staff, bars: readonly DonorBar[]): string[] {
  return bars.flatMap((bar) =>
    bar.voices.flatMap((voice) =>
      [...new Set(voice.beats)].flatMap((beat) => {
        const text = textOf(voice, beat);
        const { notation } = writeDonor(staff, [{ ...bar, voices: [{ ...voice, text }] }]);
        const importer = new alphaTab.importer.AlphaTexImporter();
        importer.initFromString(notation, new alphaTab.Settings());
        try {
          importer.readScore();
          return [];
        } catch {
          return [`${at(voice, contentOf(beat))}: "${text}" is incomplete or cannot be used on this track`];
        }
      }),
    ),
  );
}

export function voiceLabel(bar: string, voice: number): string {
  return voice === 0 ? bar : `${bar}, voice ${voice + 1}`;
}
