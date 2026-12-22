import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { z } from 'zod';
import { hasNotes } from './describe.js';
import { EditError } from './errors.js';
import { resolvePath, withoutVersion } from './files.js';
import { soundingBar } from './measure.js';
import { readScoreBars } from './read-bars.js';
import type { BarEdit } from './replace-bars.js';
import type { Note, Score, Staff } from './score.js';

const text = z.string().min(10).max(300);

export const PLAN_FIELDS = {
  form: z.string().min(1).optional().describe('Code of the song form from suggest_forms that the plan follows'),
  formDeviation: text.optional().describe('Only if the plan departs from its form in the middle: why'),
  sections: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(40).describe('Name such as Intro, Verse 2 or Breakdown'),
        bars: z.number().int().min(1).describe('Length in bars'),
        material: z
          .string()
          .regex(/^[A-Za-z][A-Za-z0-9]{0,11}$/)
          .describe('Name of the music it is made of, such as A or B. The same name means the same material.'),
        kind: z
          .enum(['new', 'repeat', 'variation'])
          .describe('new: the first time this material appears. repeat: the same bars again. variation: the same bars with planned changes.'),
        change: text.optional().describe('For a variation: which bars or layers change and how, for example "last bar ends on a stop" or "drums go to half time"'),
        energy: z.number().int().min(1).max(5).describe('1 quiet or sparse to 5 the fullest point of the song'),
        plays: text.describe('Who plays, who rests, how dense each part is'),
        transition: text.describe('How this section leads into the next one, or how the song ends'),
      }),
    )
    .min(2)
    .max(40)
    .describe('All sections in order from bar 1 to the last bar of the song'),
  exceptions: z
    .array(text)
    .min(1)
    .optional()
    .describe('Only if a check on returns or energy contradicts the song: why no material comes back, or why the energy stays the same'),
};

const PLAN = z.strictObject(PLAN_FIELDS);

export type Plan = z.infer<typeof PLAN>;
type PlanSection = Plan['sections'][number];

export interface PlacedSection extends PlanSection {
  readonly number: number;
  readonly from: number;
  readonly to: number;
}

export interface SavedPlan {
  readonly path: string;
  readonly form?: string;
  readonly formDeviation?: string;
  readonly sections: readonly PlacedSection[];
  readonly problem?: string;
}

function planPath(scorePath: string): string {
  const file = resolvePath(scorePath);
  return join(dirname(file), `${withoutVersion(basename(file, extname(file)))}.plan.json`);
}

export function placeSections(plan: Plan): PlacedSection[] {
  let from = 1;
  return plan.sections.map((section, i) => {
    const placed = { ...section, number: i + 1, from, to: from + section.bars - 1 };
    from += section.bars;
    return placed;
  });
}

export function originOf(sections: readonly PlacedSection[], section: PlacedSection): PlacedSection | undefined {
  return sections.find((other) => other.material === section.material && other.kind === 'new');
}

function checkStructure(sections: readonly PlacedSection[], barCount: number): string[] {
  const total = sections.at(-1)!.to;
  const length = total === barCount ? [] : [`The sections add up to ${total} bars, but the song has ${barCount}`];
  const seen = new Map<string, PlacedSection>();
  const order = sections.flatMap((section) => {
    const origin = seen.get(section.material);
    if (!origin) {
      seen.set(section.material, section);
      return section.kind === 'new' ? [] : [`${section.name} is a ${section.kind} of ${section.material}, but ${section.material} has not appeared before`];
    }
    if (section.kind === 'new') return [`${section.name} is new, but ${section.material} already appeared in ${origin.name}. Give new music another material name`];
    if (section.kind === 'repeat' && section.bars !== origin.bars) {
      return [`${section.name} repeats ${origin.name}, which has ${origin.bars} bars, not ${section.bars}. Make it a variation if its length changes`];
    }
    if (section.kind === 'variation' && !section.change) return [`${section.name} is a variation of ${origin.name} and needs a change`];
    return [];
  });
  return [...length, ...order];
}

export function checkPlan(plan: Plan, barCount: number): string[] {
  const sections = placeSections(plan);
  return [...checkStructure(sections, barCount), ...(plan.exceptions ? [] : checkHabits(sections))];
}

function checkHabits(sections: readonly PlacedSection[]): string[] {
  const returns = sections.some((section, i) => sections.slice(i + 2).some((later) => later.material === section.material && sections[i + 1]!.material !== section.material));
  return [
    ...(returns ? [] : ['No material comes back after something else. Real songs bring parts back: A B A, or a chorus after a second verse']),
    ...(new Set(sections.map((s) => s.energy)).size > 1 ? [] : ['Every section has the same energy. Plan where the song rises and falls']),
  ].map((problem) => `${problem}. If the song is really like that, explain it in exceptions`);
}

export function describeSection(sections: readonly PlacedSection[], section: PlacedSection): string {
  const origin = originOf(sections, section);
  const kind =
    section.kind === 'new' || !origin
      ? 'new'
      : section.kind === 'repeat'
        ? `repeat of bars ${origin.from}-${origin.to}`
        : `variation of bars ${origin.from}-${origin.to}: ${section.change}`;
  return [
    `${section.number}. ${section.name}, bars ${section.from}-${section.to}, material ${section.material} (${kind}), energy ${section.energy}`,
    `   Plays: ${section.plays}`,
    `   Then: ${section.transition}`,
  ].join('\n');
}

export function describeGrid(plan: Plan): string[] {
  return plan.sections.every((s) => s.bars % 4 === 0)
    ? ['Every section is a multiple of 4 bars long. If the style does not ask for that, consider a pickup bar, a phrase stretched at its end or a part cut short.']
    : [];
}

export function describePlan(saved: SavedPlan): string {
  return [
    ...(saved.problem ? [`${saved.problem}.`] : []),
    ...(saved.form ? [`Song form: ${saved.form}${saved.formDeviation ? `, departing from it: ${saved.formDeviation}` : ''}`] : []),
    ...saved.sections.map((section) => describeSection(saved.sections, section)),
  ].join('\n');
}

export async function savePlan(scorePath: string, score: Score, plan: Plan, replacesExisting: boolean, formProblems: readonly string[] = []): Promise<string> {
  const problems = [...checkPlan(plan, score.masterBars.length), ...formProblems];
  if (problems.length > 0) throw new EditError('invalid-plan', 'The plan was not saved:', problems);
  const path = planPath(scorePath);
  const content = `${JSON.stringify(plan, null, 2)}\n`;
  const existing = await readExisting(path);
  if (existing !== undefined && existing !== content && !replacesExisting) {
    throw new EditError(
      'existing-plan',
      `There already is a plan, and the user may have corrected it. Keep what is still true, then save again with replacesExisting set to true.\n\n${existing}`,
    );
  }
  await writeFile(path, content);
  return path;
}

async function readExisting(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const FIX = 'Correct the file, or save the plan again with save_song_plan and replacesExisting';

function readPlan(path: string, content: string): { readonly plan?: Plan; readonly problem?: string } {
  let data: unknown;
  try {
    data = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch (cause) {
    return { problem: `${path} is not valid JSON (${(cause as Error).message}). ${FIX}` };
  }
  const parsed = PLAN.safeParse(data);
  return parsed.success
    ? { plan: parsed.data }
    : { problem: `${path} is not a valid plan (${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}). ${FIX}` };
}

export async function loadPlan(scorePath: string, score: Score): Promise<SavedPlan | undefined> {
  const path = planPath(scorePath);
  const content = await readExisting(path);
  if (content === undefined) return undefined;
  const { plan, problem } = readPlan(path, content);
  if (!plan) return { path, sections: [], problem: problem! };
  const sections = placeSections(plan);
  const problems = checkStructure(sections, score.masterBars.length);
  return {
    path,
    sections,
    ...(plan.form ? { form: plan.form } : {}),
    ...(plan.formDeviation ? { formDeviation: plan.formDeviation } : {}),
    ...(problems.length > 0 ? { problem: `The plan does not fit the song: ${problems.join('; ')}. Update it with save_song_plan` } : {}),
  };
}

function editableStaves(score: Score): Staff[] {
  return score.tracks.flatMap((track) => track.staves.filter((staff) => staff.isStringed || staff.isPercussion));
}

function voicesAt(staff: Staff, bar: number): readonly string[] {
  const sounding = soundingBar(staff.bars[bar - 1]!).index + 1;
  return readScoreBars(staff.track.score, { track: staff.track.index + 1, staff: staff.index + 1, from: sounding, to: sounding })[0]!.voices;
}

function signature(score: Score, bar: number): string {
  const masterBar = score.masterBars[bar - 1]!;
  return `${masterBar.timeSignatureNumerator}/${masterBar.timeSignatureDenominator}`;
}

export interface Copy {
  readonly edits: readonly BarEdit[];
  readonly untied: readonly string[];
}

function barProblems(score: Score, source: number, goal: number): string[] {
  const [a, b] = [score.masterBars[source - 1]!, score.masterBars[goal - 1]!];
  return [
    ...(signature(score, source) === signature(score, goal) ? [] : [`bar ${source} is ${signature(score, source)}, bar ${goal} is ${signature(score, goal)}`]),
    ...(a.tripletFeel === b.tripletFeel ? [] : [`bars ${source} and ${goal} differ in triplet feel. Give them the same feel in Guitar Pro, or write the section as new material`]),
    ...(a.isAnacrusis && !b.isAnacrusis ? [`bar ${source} is a pickup bar. Give the pickup a section of its own in the plan, so that the repeat starts on a full bar`] : []),
  ];
}

function lastNoteBefore(staff: Staff, bar: number, voice: number, string: number): Note | undefined {
  return staff.bars
    .slice(0, bar - 1)
    .flatMap((b) => b.voices[voice]?.beats ?? [])
    .flatMap((beat) => beat.notes)
    .findLast((note) => note.string === string);
}

function untieFromOutside(staff: Staff, source: number, goal: number, origin: PlacedSection): string[] {
  return staff.bars[source - 1]!.voices.flatMap((voice, v) =>
    voice.beats
      .flatMap((beat) => beat.notes)
      .filter((note) => note.isTieDestination && note.tieOrigin !== null && note.tieOrigin.beat.voice.bar.index < origin.from - 1)
      .filter((note) => lastNoteBefore(staff, goal, v, note.string)?.fret !== note.fret)
      .map((note) => {
        note.isTieDestination = false;
        note.tieOrigin = null;
        return `${staff.track.name || `Track ${staff.track.index + 1}`}, bar ${goal}: fret ${note.fret} on string ${staff.tuning.length - note.string + 1} is struck instead of tied, because the bar before holds another note`;
      }),
  );
}

export function copyEdits(score: Score, sections: readonly PlacedSection[], targets: readonly PlacedSection[]): Copy {
  const staves = editableStaves(score);
  const untied: string[] = [];
  const edits = targets.flatMap((target) => {
    if (target.kind === 'new') {
      throw new EditError('invalid-target', `${target.name} is new material. Only repeats and variations are copied.`);
    }
    const origin = originOf(sections, target)!;
    const pairs = Array.from({ length: Math.min(origin.bars, target.bars) }, (_, i) => [origin.from + i, target.from + i] as const);
    const problems = pairs.flatMap(([source, goal]) => barProblems(score, source, goal));
    if (problems.length > 0) throw new EditError('invalid-target', `${target.name} cannot be copied from ${origin.name}:`, problems);
    if (staves.every((staff) => pairs.every(([source]) => !hasNotes(staff.bars[source - 1]!)))) {
      throw new EditError('invalid-target', `${origin.name} (bars ${origin.from}-${origin.to}) has no notes yet. Write it first.`);
    }
    return staves.map((staff) => {
      untied.push(...untieFromOutside(staff, origin.from, target.from, origin));
      return {
        track: staff.track.index + 1,
        staff: staff.index + 1,
        from: target.from,
        bars: pairs.map(([source]) => {
          const voices = voicesAt(staff, source);
          return voices.length === 1 ? voices[0]! : [...voices];
        }),
      };
    });
  });
  return { edits, untied };
}

export function compareWithOrigin(score: Score, sections: readonly PlacedSection[], section: PlacedSection): string | undefined {
  const origin = originOf(sections, section);
  if (section.kind !== 'variation' || !origin) return undefined;
  const length = Math.min(origin.bars, section.bars);
  const offsets = Array.from({ length }, (_, i) => i);
  const kept = editableStaves(score)
    .filter((staff) => offsets.some((i) => hasNotes(staff.bars[origin.from - 1 + i]!)))
    .map((staff) => {
      const same = offsets.filter((i) => voicesAt(staff, origin.from + i).join('\n') === voicesAt(staff, section.from + i).join('\n')).length;
      return `${staff.track.name || `track ${staff.track.index + 1}`} keeps ${same} of ${length}`;
    });
  return `${section.name} compared with ${origin.name} (bars ${origin.from}-${origin.to}), bar by bar: ${kept.join(', ')}.`;
}
