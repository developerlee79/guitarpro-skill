import { basename, dirname } from 'node:path';
import { z } from 'zod';
import { addTracks } from './add-track.js';
import { analyzeSong } from './analyze.js';
import { BRIEF_PARTS, loadBrief, saveBrief } from './brief.js';
import { assertSketch, checkDifference, checkDirection, describeShapes } from './candidate.js';
import { describeBars, describeDifferences, describeScore, describeStaff } from './describe.js';
import { dealDirections, describeDirection, readCode, settingAt } from './directions.js';
import { EditError } from './errors.js';
import { listScoreFiles, readScoreFile, resolvePath, saveNextVersion } from './files.js';
import { NOTATION_GUIDE } from './guide.js';
import { setTempos } from './tempo.js';
import { setTimeSignatures } from './time-signature.js';
import { checkForm, dealForms, describeForm, readFormCode, sheetIdOf, sheetIdOfForm } from './forms.js';
import { describeScale } from './harmony.js';
import { MEASURE_NAMES, checkExpectations, describeEffect, findPassage } from './intent.js';
import { barRange } from './measure.js';
import { describeNotes } from './plan-notes.js';
import { PLAN_FIELDS, type PlacedSection, type SavedPlan, compareWithOrigin, copyEdits, describeGrid, describePlan, describeSection, loadPlan, originOf, savePlan } from './plan.js';
import { studyReference } from './reference.js';
import { type BarEdit, checkLinks, replaceBars } from './replace-bars.js';
import { type Score, assertBarRange, findStaff, loadScore } from './score.js';
import { SHEET_FIELDS, compareWithNeighbours, loadNeighbours, loadSheetOf, loadSheets, saveSheet } from './style-sheet.js';

const MAX_LISTED_FILES = 50;
const MAX_RESPONSE_LENGTH = 50_000;

const path = z.string().min(1).describe('Path of a Guitar Pro file. "~" is the home folder.');
const number = z.number().int().min(1);

const part = z.string().min(40);

type Effect = 'reads' | 'adds a version' | 'replaces a text';

export interface Operation {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly schema: z.ZodObject;
  readonly effect: Effect;
  readonly run: (input: never) => Promise<string>;
}

function operation<Schema extends z.ZodObject>(
  definition: Omit<Operation, 'schema' | 'run'> & {
    readonly schema: Schema;
    readonly run: (input: z.infer<Schema>) => Promise<string>;
  },
): Operation {
  return definition;
}

async function open(file: string): Promise<Score> {
  return loadScore(await readScoreFile(file));
}

async function currentPlan(file: string, score: Score): Promise<SavedPlan> {
  const plan = await loadPlan(file, score);
  if (!plan) throw new EditError('invalid-plan', 'This song has no plan. Save one with save_song_plan first.');
  if (plan.problem) throw new EditError('invalid-plan', `${plan.problem}.`);
  return plan;
}

function describeCopy(sections: readonly PlacedSection[], target: PlacedSection): string {
  const origin = originOf(sections, target)!;
  const length = Math.min(origin.bars, target.bars);
  return [
    `${target.name}: bars ${origin.from}-${origin.from + length - 1} copied to ${target.from}-${target.from + length - 1}.`,
    ...(target.kind === 'variation' ? [`Now change what the plan says: ${target.change}`] : []),
    ...(target.bars > length ? [`Bars ${target.from + length}-${target.to} are still to write.`] : []),
  ].join(' ');
}

function checkCopiedLinks(before: Uint8Array, after: Uint8Array, edits: readonly BarEdit[], allowBrokenLinks: boolean): string[] {
  try {
    return checkLinks(loadScore(before), loadScore(after), edits, { allowBrokenLinks, acceptsNewLinks: true });
  } catch (error) {
    if (!(error instanceof EditError) || error.code !== 'broken-links') throw error;
    throw new EditError(
      'broken-links',
      'Notes next to the copied bars are connected to them, so the copy would cut or need a tie, slide or hammer-on. Change the original or the bar next to the copy, or ask the user whether to copy anyway with allowBrokenLinks:',
      error.problems,
    );
  }
}

function touchedSections(plan: SavedPlan, edits: readonly { from: number; bars: readonly unknown[] }[]): PlacedSection[] {
  return plan.sections.filter((section) => edits.some((edit) => edit.from <= section.to && edit.from + edit.bars.length - 1 >= section.from));
}

function describePlanned(plan: SavedPlan, sections: readonly PlacedSection[], after: Score): string[] {
  return sections.flatMap((section) => {
    const later = (kind: string) =>
      section.kind === 'new' ? plan.sections.filter((s) => s.material === section.material && s.kind === kind) : [];
    const named = (sections: readonly PlacedSection[]) => sections.map((s) => `${s.name} (section ${s.number}, bars ${s.from}-${s.to})`).join(', ');
    const repeats = later('repeat');
    const variations = later('variation');
    const compared = compareWithOrigin(after, plan.sections, section);
    return [
      describeSection(plan.sections, section),
      ...(compared ? [compared] : []),
      ...(repeats.length > 0 ? [`${section.material} repeats in ${named(repeats)}. Copy them with repeat_sections once this is final.`] : []),
      ...(variations.length > 0
        ? [`${section.material} is varied in ${named(variations)}. Copying a variation again replaces its changes, so copy only those not changed yet, and change the others by hand.`]
        : []),
    ];
  });
}

export function explain(error: unknown): string {
  if (error instanceof EditError) return error.message;
  const { code, path: file, message } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT') return `There is no file or folder at ${file}.`;
  if (code === 'ENOTDIR') return `${file} is not in a folder. Give the path of a folder.`;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return `Access to ${file} is not allowed. If the folder is read-only, copy the song to a writable folder and work there.`;
  }
  return `Unexpected error: ${message}`;
}

export const OPERATIONS: readonly Operation[] = [
  operation({
    name: 'list_scores',
    title: 'List scores',
    description: 'List the Guitar Pro files in a folder, newest first. Saved versions end in -v2, -v3 and so on.',
    schema: z.strictObject({ folder: z.string().min(1).describe('Folder path. "~" is the home folder.') }),
    effect: 'reads',
    run: async ({ folder }) => {
      const files = await listScoreFiles(folder);
      const lines = files.slice(0, MAX_LISTED_FILES).map((f) => `${f.modified.toISOString()} ${f.path}`);
      const more = files.length > MAX_LISTED_FILES ? [`and ${files.length - MAX_LISTED_FILES} older files`] : [];
      return [...lines, ...more].join('\n') || 'There are no Guitar Pro files in this folder.';
    },
  }),
  operation({
    name: 'inspect_score',
    title: 'Inspect score',
    description:
      'Overview of a Guitar Pro file: tempo, time signatures, key, sections, and for every track its tuning, where it plays and, for drums, the available sounds. Call this first.',
    schema: z.strictObject({ path }),
    effect: 'reads',
    run: async (input) => {
      const score = await open(input.path);
      const brief = await loadBrief(input.path, score);
      const status = !brief
        ? 'No saved brief. Editing needs one: analyze_song, read_bars, then save_song_brief.'
        : brief.isCurrent
          ? `Saved brief (${brief.path}):\n${brief.text}`
          : `The saved brief is outdated because tracks or bars were added or removed. Update it with save_song_brief.\n${brief.text}`;
      const plan = await loadPlan(input.path, score);
      const notes = plan && !plan.problem ? describeNotes(score, plan.sections) : [];
      return [
        describeScore(score),
        status,
        ...(plan ? [`Song plan (${plan.path}):\n${describePlan(plan)}`] : []),
        ...(notes.length > 0 ? [notes.join('\n')] : []),
      ].join('\n\n');
    },
  }),
  operation({
    name: 'analyze_song',
    title: 'Analyze song',
    description:
      'Measured facts for every section: length in seconds, pulse (how often the snare lands), roots, and for each instrument its density, silence, range, palm mutes, most common rhythm and how often it hits with the kick. Use it to understand the song and to check what you say about it.',
    schema: z.strictObject({
      path,
      from: number.optional().describe('First bar of a passage. The whole song by section if omitted.'),
      to: number.optional().describe('Last bar of the passage'),
    }),
    effect: 'reads',
    run: async (input) => {
      const score = await open(input.path);
      const span = { from: input.from ?? 1, to: input.to ?? score.masterBars.length };
      assertBarRange(findStaff(score, 1), span.from, span.to);
      return analyzeSong(score, span.from, span.to);
    },
  }),
  operation({
    name: 'save_song_brief',
    title: 'Save song brief',
    description:
      'Write down how this song works, in words, based on analyze_song and read_bars. It is stored next to the song, shown by inspect_score and required for editing. The user can read and correct it. Be specific to this song and cite bars. Write only what the file shows or the user said, and mark your own ideas as suggestions until the user confirms them.',
    schema: z.strictObject({
      path,
      form: part.describe(`${BRIEF_PARTS.form}: the sections with their bars, how energy rises and falls, how changes are set up`),
      feel: part.describe(`${BRIEF_PARTS.feel}: BPM, meter, where the pulse lies, how dense or open each section is`),
      roles: part.describe(`${BRIEF_PARTS.roles}: who leads, who supports, what locks together, who rests where`),
      harmony: part.describe(`${BRIEF_PARTS.harmony}: key, root movement, typical chords and intervals, tuning and register`),
      style: part.describe(`${BRIEF_PARTS.style}: recurring rhythms and techniques, and what would sound foreign here`),
      replacesExisting: z
        .boolean()
        .optional()
        .describe('Needed to change an existing brief. Keep the corrections the user made.'),
    }),
    effect: 'replaces a text',
    run: async ({ path: file, replacesExisting = false, ...brief }) =>
      `Saved ${await saveBrief(file, await open(file), brief, replacesExisting)}. Tell the user they can correct it.`,
  }),
  operation({
    name: 'save_song_plan',
    title: 'Save song plan',
    description:
      'Plan the form of a whole song before writing its bars: every section with its length, the material it is made of, whether it is new, a repeat or a variation, its energy, who plays and how it leads on. It is stored next to the song and shown by inspect_score. Repeats are then copied with repeat_sections, not written again.',
    schema: z.strictObject({
      path,
      ...PLAN_FIELDS,
      formSheet: z.string().min(1).optional().describe('Sheet or folder the form was dealt from. The folder of the song if omitted.'),
      replacesExisting: z.boolean().optional().describe('Needed to change an existing plan. Keep the corrections the user made.'),
    }),
    effect: 'replaces a text',
    run: async ({ path: file, replacesExisting = false, formSheet, ...plan }) => {
      const score = await open(file);
      const form =
        plan.form && readFormCode([await loadSheetOf(sheetIdOfForm(plan.form), formSheet ?? dirname(resolvePath(file)), 'formSheet')], plan.form);
      const formProblems = form ? checkForm(plan.sections.map((section) => section.material), form, plan.formDeviation) : [];
      const saved = await savePlan(file, score, plan, replacesExisting, formProblems);
      return [
        `Saved ${saved}. Show it to the user. Write each new material first, then copy its repeats and variations with repeat_sections.`,
        ...describeGrid(plan),
        describePlan((await loadPlan(file, score))!),
      ].join('\n');
    },
  }),
  operation({
    name: 'suggest_forms',
    title: 'Suggest forms',
    description:
      'Deal a few whole-song forms from style sheets: which material comes when and what the sections do. They are drawn at random, so every call gives others. Use it before save_song_plan, because without it every song gets the same form.',
    schema: z.strictObject({
      path,
      sheets: z
        .array(z.string().min(1))
        .min(1)
        .max(8)
        .optional()
        .describe('Style sheets (.style.json) or folders with sheets. The folder of the song if omitted.'),
      count: z.number().int().min(2).max(4).optional().describe('How many forms. 3 if omitted.'),
    }),
    effect: 'reads',
    run: async ({ path: file, sheets, count = 3 }) => {
      const score = await open(file);
      const styles = await loadSheets(sheets ?? [dirname(resolvePath(file))]);
      return [
        `Give the code of the chosen form as "form" in save_song_plan. Letters are materials; name them as you like in the plan.`,
        ...dealForms(styles, count, settingAt(score, 1).tempo).map((form) => `\n${describeForm(form, score.masterBars.length, settingAt(score, 1).tempo)}`),
      ].join('\n');
    },
  }),
  operation({
    name: 'repeat_sections',
    title: 'Repeat sections',
    description:
      'Copy the bars of repeats and variations from the section where their material first appears, on every tab and drum track, and save the result as a new version. Run it once the new material is written. Then change in each variation what the plan says.',
    schema: z.strictObject({
      path,
      sections: z.array(number).min(1).describe('Section numbers from the song plan'),
      allowBrokenLinks: z
        .boolean()
        .optional()
        .describe('Save even if a tie, slide or hammer-on into a neighbouring bar is cut. Ask the user first.'),
    }),
    effect: 'adds a version',
    run: async ({ path: file, sections: numbers, allowBrokenLinks = false }) => {
      const source = await readScoreFile(file);
      const score = loadScore(source);
      const plan = await currentPlan(file, score);
      const twice = [...new Set(numbers.filter((n, i) => numbers.indexOf(n) !== i))];
      if (twice.length > 0) throw new EditError('invalid-target', `Name each section once. Given twice: ${twice.join(', ')}.`);
      const targets = numbers.map((n) => {
        const section = plan.sections[n - 1];
        if (!section) throw new EditError('invalid-target', `There is no section ${n}. The plan has sections 1-${plan.sections.length}.`);
        return section;
      });
      const copied = targets.reduce(
        ({ bytes, untied, edits }, target) => {
          const copy = copyEdits(loadScore(bytes), plan.sections, [target]);
          return {
            bytes: replaceBars(bytes, copy.edits, { allowBrokenLinks: true }).bytes,
            untied: [...untied, ...copy.untied],
            edits: [...edits, ...copy.edits],
          };
        },
        { bytes: source, untied: [] as string[], edits: [] as BarEdit[] },
      );
      const linkChanges = checkCopiedLinks(source, copied.bytes, copied.edits, allowBrokenLinks);
      return [
        `Saved ${await saveNextVersion(file, copied.bytes)}`,
        ...targets.map((target) => describeCopy(plan.sections, target)),
        ...copied.untied,
        ...(linkChanges.length > 0 ? ['Connections that changed:', ...linkChanges] : []),
        ...describeNotes(loadScore(copied.bytes), plan.sections, targets),
      ].join('\n');
    },
  }),
  operation({
    name: 'read_bars',
    title: 'Read bars',
    description:
      'Read the exact notes of one or more tracks as alphaTex, one line per bar. Without a range it returns the whole song. Repeated bars are shortened to "same as bar N".',
    schema: z.strictObject({
      path,
      tracks: z.array(number).min(1).optional().describe('Track numbers from inspect_score. All tracks if omitted.'),
      from: number.optional().describe('First bar. 1 if omitted.'),
      to: number.optional().describe('Last bar. The last bar of the song if omitted.'),
    }),
    effect: 'reads',
    run: async ({ path: file, tracks, from = 1, to }) => {
      const score = await open(file);
      const text = describeBars(score, tracks ?? score.tracks.map((_, i) => i + 1), from, to ?? score.masterBars.length);
      if (text.length > MAX_RESPONSE_LENGTH) {
        throw new EditError(
          'invalid-target',
          `These bars take ${text.length} characters, more than the ${MAX_RESPONSE_LENGTH} that fit in one answer. Read fewer tracks or a shorter range.`,
        );
      }
      return text;
    },
  }),
  operation({
    name: 'study_reference',
    title: 'Study reference',
    description:
      'Measure how a real part is built: which bars return and which are changed, the rhythm of each shape, the steps of its lowest line, shapes of the hand, techniques and the beats under it. Use it on songs of a style the user likes, or on their own songs, to write a style sheet from facts. Give one section at a time.',
    schema: z.strictObject({
      path,
      track: number.describe('Track number from inspect_score, a guitar or bass'),
      staff: number.optional().describe('Only for tracks with more than one staff'),
      from: number.optional().describe('First bar. 1 if omitted.'),
      to: number.optional().describe('Last bar. The last bar of the song if omitted.'),
    }),
    effect: 'reads',
    run: async ({ path: file, track, staff, from = 1, to }) => {
      const score = await open(file);
      const part = findStaff(score, track, staff);
      const last = to ?? score.masterBars.length;
      assertBarRange(part, from, last);
      return studyReference(score, part, barRange(from, last));
    },
  }),
  operation({
    name: 'save_style_sheet',
    title: 'Save style sheet',
    description:
      'Write down what a style consists of, for any style. suggest_directions draws one entry of every list at random and combines them, so each entry must fit each entry of the other lists, and the entries of a list must really differ. A sheet with broken grids or little variety is refused. Research before writing: study_reference on real songs of the style, web pages about how it is played, only then your own memory. Split an umbrella term such as a whole scene into sub-styles with a sheet each.',
    schema: z.strictObject({
      folder: z.string().min(1).describe('Folder for the sheet, usually the folder of the song. "~" is the home folder.'),
      ...SHEET_FIELDS,
      replacesExisting: z.boolean().optional().describe('Needed to change an existing sheet. Keep the corrections the user made.'),
    }),
    effect: 'replaces a text',
    run: async ({ folder, replacesExisting = false, ...sheet }) => {
      const saved = await saveSheet(folder, sheet, replacesExisting);
      const shared = compareWithNeighbours(sheet, await loadNeighbours(saved));
      return [
        `Saved ${saved}. Deal a few directions, read each as a whole and correct entries that contradict each other. Tell the user which entries rest only on general knowledge.`,
        ...(shared.length > 0 ? ['Shared with other sheets in this folder. Ask whether this is true to both styles or only your habit:', ...shared] : []),
      ].join('\n');
    },
  }),
  operation({
    name: 'suggest_directions',
    title: 'Suggest directions',
    description:
      'Deal a few contrasting directions for a new part from style sheets: form, rhythm grid, notes, playing, drums and a turn. They are drawn at random, so every call gives others. Use it before you write new parts for a song, because without it parts come out alike. Rhythm grids have one character per step and a space between quarter notes: X is an accented or ringing hit, x a lighter or muted one, a dot is a step without a new hit.',
    schema: z.strictObject({
      path,
      sheets: z
        .array(z.string().min(1))
        .min(1)
        .max(8)
        .optional()
        .describe('Style sheets (.style.json) or folders with sheets. The folder of the song if omitted.'),
      bar: number.optional().describe('First bar of the part. 1 if omitted.'),
      count: z.number().int().min(2).max(4).optional().describe('How many directions. 3 if omitted.'),
    }),
    effect: 'reads',
    run: async ({ path: file, sheets, bar = 1, count = 3 }) => {
      const score = await open(file);
      assertBarRange(findStaff(score, 1), bar, bar);
      const masterBar = score.masterBars[bar - 1]!;
      const setting = settingAt(score, bar);
      const loaded = await loadSheets(sheets ?? [dirname(resolvePath(file))]);
      const plan = sheets ? undefined : await loadPlan(file, score);
      const formSheet = plan?.form && sheetIdOf(plan.form);
      const ofForm = loaded.filter((style) => style.id.normalize('NFC') === formSheet);
      const styles = ofForm.length > 0 ? ofForm : loaded;
      const directions = dealDirections(styles, count, setting);
      return [
        `Bar ${bar}: ${setting.tempo} BPM, ${masterBar.timeSignatureNumerator}/${masterBar.timeSignatureDenominator}. Harmony of the song: ${describeScale(score, barRange(1, score.masterBars.length))}`,
        ...(ofForm.length > 0 ? [`Dealt from ${basename(ofForm[0]!.path)}, the sheet of the song form ${plan!.form}. Name sheets to deal from others.`] : []),
        ...(formSheet && ofForm.length === 0 ? [`The song form ${plan!.form} comes from a sheet that is not among these. Name it in "sheets" to deal from it.`] : []),
        ...(styles.length > count ? [`Dealt from ${styles.length} sheets: ${styles.map(({ path: sheet }) => basename(sheet)).join(', ')}. Name single files in "sheets" for particular styles.`] : []),
        'These are starting points, not finished parts. Fit them to the hand shapes, range and key of this song.',
        ...directions.map((direction) => `\n${describeDirection(direction, setting)}`),
      ].join('\n');
    },
  }),
  operation({
    name: 'replace_bars',
    title: 'Replace bars',
    description: `Replace bars on one or more tracks of a .gp file and save the result as a new version next to it. Effects, audio and all other bars stay as they are.\n${NOTATION_GUIDE}`,
    schema: z.strictObject({
      path,
      edits: z
        .array(
          z.strictObject({
            track: number.describe('Track number from inspect_score'),
            staff: number.optional().describe('Only for tracks with more than one staff'),
            from: number.describe('First bar to replace'),
            bars: z.array(z.union([z.string(), z.array(z.string()).min(1).max(4)])).min(1).describe('One entry per bar'),
          }),
        )
        .min(1),
      intent: z.strictObject({
        request: z.string().min(1).describe("The user's own words"),
        basis: z
          .enum(['request_is_concrete', 'user_chose_option', 'user_left_it_to_me', 'sketch_to_choose_from'])
          .describe(
            'Why the direction is settled: the request itself says what should happen musically, the user picked or confirmed an option you offered, the user explicitly told you to decide, or this is a sketch of at most 4 bars that the user will compare with others. If none is true, do not call this tool. Offer 2 or 3 options first.',
          ),
        plan: z.string().min(40).describe('What will happen in these bars and how it fits the bars around them'),
        expect: z
          .array(
            z.strictObject({
              measure: z.enum(MEASURE_NAMES),
              track: number.optional().describe('Needed for everything except snare_spacing and kick_rate'),
              staff: number.optional().describe('Only for tracks with more than one staff'),
              change: z.enum(['up', 'down', 'same']).describe('Compared with the same bars before the edit'),
            }),
          )
          .describe(
            'The measurable core of the plan. A half-time feel is snare_spacing up. A busier part is hit_rate up. If an expectation is not met, nothing is saved. May be an empty list when a direction is given.',
          ),
        direction: z
          .strictObject({
            code: z.string().min(1).describe('Code from suggest_directions, such as my-style:1.4.2.3.1.2'),
            sheet: z.string().min(1).optional().describe('Sheet or folder the direction was dealt from. The folder of the song if omitted.'),
            track: number.describe('Track that plays the rhythm of the direction'),
            staff: number.optional().describe('Only for tracks with more than one staff'),
          })
          .optional()
          .describe('The direction this part is written from. The answer says how many bars follow its rhythm.'),
        differentFrom: z
          .array(path)
          .max(4)
          .optional()
          .describe('Versions with other candidates for the same bars. If this one is nearly the same, nothing is saved.'),
      }),
      allowBrokenLinks: z
        .boolean()
        .optional()
        .describe('Save even if a tie, slide or hammer-on into a neighbouring bar is cut. Ask the user first.'),
    }),
    effect: 'adds a version',
    run: async ({ path: file, edits, intent, allowBrokenLinks = false }) => {
      if (intent.basis === 'sketch_to_choose_from') assertSketch(edits, intent.direction?.code);
      const direction =
        intent.direction &&
        readCode([await loadSheetOf(intent.direction.code, intent.direction.sheet ?? dirname(resolvePath(file)))], intent.direction.code);
      const source = await readScoreFile(file);
      const before = loadScore(source);
      const brief = await loadBrief(file, before);
      if (!brief?.isCurrent) {
        throw new EditError(
          'missing-brief',
          brief
            ? `The brief of this song is outdated because tracks or bars were added or removed. Check it with analyze_song and read_bars, keep what is still true, save it with save_song_brief, then edit.\n\n${brief.text}`
            : 'There is no brief of this song. Study it with analyze_song and read_bars, save what you learned with save_song_brief, then edit.',
        );
      }
      const plan = await loadPlan(file, before);
      const planned = plan && !plan.problem ? touchedSections(plan, edits) : [];
      const repeated = planned.filter((section) => section.kind === 'repeat');
      if (repeated.length > 0) {
        throw new EditError(
          'repeated-section',
          'These bars repeat earlier ones in the song plan. Edit the original and copy it again with repeat_sections, or make the section a variation in the plan:',
          repeated.map((section) => describeSection(plan!.sections, section).split('\n')[0]!),
        );
      }
      const { bytes, linkChanges } = replaceBars(source, edits, { allowBrokenLinks });
      const after = loadScore(bytes);
      const passage = findPassage(before, after, edits);
      const met = direction && intent.expect.length === 0 ? [] : checkExpectations(passage, intent.expect);
      const followed = direction ? [checkDirection(passage, direction, intent.direction!.track, intent.direction!.staff)] : [];
      const others = await Promise.all((intent.differentFrom ?? []).map(async (other) => ({ path: other, score: await open(other) })));
      const compared = checkDifference(passage, others);
      const summary = [
        describeDifferences(before, after),
        ...(met.length > 0 ? ['Expectations met:', ...met] : []),
        ...(followed.length > 0 ? ['Direction, a rough count that does not stop the save:', ...followed] : []),
        ...(compared.length > 0 ? ['Compared with other versions:', ...compared] : []),
        describeEffect(passage),
        ...describeShapes(passage),
        ...(linkChanges.length > 0 ? ['Connections that changed:', ...linkChanges] : []),
        ...(planned.length > 0 ? ['In the song plan:', ...describePlanned(plan!, planned, after)] : []),
        ...(planned.length > 0 ? describeNotes(after, plan!.sections, planned) : []),
        ...(plan?.problem ? [`${plan.problem}.`] : []),
      ];
      return [`Saved ${await saveNextVersion(file, bytes)}`, ...summary].join('\n');
    },
  }),
  operation({
    name: 'set_tempo',
    title: 'Set tempo',
    description:
      'Set the tempo in BPM at the start of bars and save the result as a new version. The tempo of bar 1 lasts until the next change; other tempo changes stay as they are. Change a tempo the user chose, in a written or an empty song, only when they ask for it.',
    schema: z.strictObject({
      path,
      tempos: z
        .array(z.strictObject({ bar: number.describe('Bar where the tempo starts'), bpm: z.number().int().positive().max(1000).describe('Quarter notes per minute') }))
        .min(1),
    }),
    effect: 'adds a version',
    run: async ({ path: file, tempos }) => {
      const bytes = setTempos(await readScoreFile(file), tempos);
      const after = loadScore(bytes);
      const tempoLine = describeScore(after).split('\n').find((line) => line.startsWith('Tempo by bar'))!;
      const brief = await loadBrief(file, after);
      return [
        `Saved ${await saveNextVersion(file, bytes)}`,
        tempoLine,
        ...(brief ? [`The brief still describes the old tempo. Correct its tempo and groove part with save_song_brief and replacesExisting.`] : []),
      ].join('\n');
    },
  }),
  operation({
    name: 'add_track',
    title: 'Add track',
    description:
      'Add empty drum, bass or guitar tracks after the existing ones and save the result as a new version. Every existing track stays as it is. Use it when the user wants a part for an instrument the song has no track for, and ask before adding. Then write the part with replace_bars.',
    schema: z.strictObject({
      path,
      tracks: z
        .array(
          z.strictObject({
            instrument: z.enum(['drums', 'bass', 'guitar']),
            name: z.string().trim().min(1).max(40).optional().describe('Name of the track. "Drums", "Bass" or "Guitar" if omitted.'),
            tuning: z
              .array(z.string())
              .min(3)
              .max(10)
              .optional()
              .describe(
                'Only for bass and guitar: the strings from the highest to the lowest, as inspect_score lists them, such as ["G2", "D2", "A1", "E1"]. If omitted, a guitar gets the tuning of the first guitar of the song and a bass its lowest four strings an octave lower. Without a guitar in the song, standard tuning.',
              ),
          }),
        )
        .min(1)
        .max(4),
    }),
    effect: 'adds a version',
    run: async ({ path: file, tracks }) => {
      const bytes = addTracks(await readScoreFile(file), tracks);
      const after = loadScore(bytes);
      const brief = await loadBrief(file, after);
      return [
        `Saved ${await saveNextVersion(file, bytes)}`,
        ...after.tracks.slice(-tracks.length).map((track) => `Track ${track.index + 1}: ${track.name}, ${describeStaff(track.staves[0]!)}`),
        'The new bars are empty. Write them with replace_bars.',
        ...(brief
          ? [
              `The brief does not describe the new ${tracks.length > 1 ? 'tracks' : 'track'} yet. Say in it what ${tracks.length > 1 ? 'they are' : 'it is'} for with save_song_brief and replacesExisting.${brief.isCurrent ? '' : ' replace_bars refuses until then.'}`,
            ]
          : []),
      ].join('\n');
    },
  }),
  operation({
    name: 'set_time_signature',
    title: 'Set time signature',
    description:
      'Give bars another time signature and save the result as a new version. On tabs and drums a bar that becomes longer gets rests at its end, and a bar that becomes shorter loses the rests past its new end. If notes lie past the new end, or the new rests would cut a tie, slide or hammer-on over a bar line, nothing is saved unless cutNotes is set. Empty bars stay empty. Tracks without strings are left as they are, and notes of theirs past the new end refuse the call. Use it only when the user asks for another meter, then rewrite the changed bars with replace_bars so that the phrases fit it.',
    schema: z.strictObject({
      path,
      changes: z
        .array(
          z.strictObject({
            from: number.describe('First bar that gets the time signature'),
            to: number.optional().describe('Last bar. The same as "from" if omitted.'),
            numerator: z.number().int().min(1).max(32).describe('Upper number: how many beats a bar has'),
            denominator: z.literal([1, 2, 4, 8, 16, 32]).describe('Lower number: the note value of a beat'),
          }),
        )
        .min(1)
        .describe('Ranges of bars, which must not overlap'),
      cutNotes: z
        .boolean()
        .optional()
        .describe(
          'Allows two losses. Notes that start or ring past the new end of a shortened bar are removed. And a tie, slide or hammer-on over a bar line may be cut by the new rests, which also happens when a bar only becomes longer. It does not lift two refusals: notes past the new end on a track without strings, and a note outside the changed bars that is tied to, slides into or hammers onto a removed note. Ask the user first.',
        ),
    }),
    effect: 'adds a version',
    run: async ({ path: file, changes, cutNotes = false }) => {
      const { bytes, summary } = setTimeSignatures(await readScoreFile(file), changes, { cutNotes });
      const after = loadScore(bytes);
      const signatureLine = describeScore(after).split('\n').find((line) => line.startsWith('Time signature by bar'))!;
      const brief = await loadBrief(file, after);
      return [
        `Saved ${await saveNextVersion(file, bytes)}`,
        signatureLine,
        ...summary,
        ...(brief ? ['The brief still describes the old meter. Correct its groove part with save_song_brief and replacesExisting.'] : []),
      ].join('\n');
    },
  }),
  operation({
    name: 'compare_scores',
    title: 'Compare scores',
    description: 'List the bars whose notes differ between two versions of a song. Use read_bars to see the notes.',
    schema: z.strictObject({ before: path, after: path }),
    effect: 'reads',
    run: async ({ before, after }) =>
      describeDifferences(await open(before), await open(after)),
  }),
];
