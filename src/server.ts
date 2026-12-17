import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { analyzeSong } from './analyze.js';
import { BRIEF_PARTS, loadBrief, saveBrief } from './brief.js';
import { describeBars, describeDifferences, describeScore } from './describe.js';
import { EditError } from './errors.js';
import { listScoreFiles, readScoreFile, saveNextVersion } from './files.js';
import { INSTRUCTIONS, NOTATION_GUIDE } from './guide.js';
import { MEASURE_NAMES, checkExpectations, describeEffect, findPassage } from './intent.js';
import { replaceBars } from './replace-bars.js';
import { type Score, assertBarRange, findStaff, loadScore } from './score.js';

const MAX_LISTED_FILES = 50;
const MAX_RESPONSE_LENGTH = 50_000;

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const path = z.string().min(1).describe('Path of a Guitar Pro file. "~" is the home folder.');
const number = z.number().int().min(1);

const part = z.string().min(40);

const reads = { readOnlyHint: true, openWorldHint: false };
const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

async function open(file: string): Promise<Score> {
  return loadScore(await readScoreFile(file));
}

async function respond(run: () => Promise<string>) {
  try {
    return { content: [{ type: 'text' as const, text: await run() }] };
  } catch (error) {
    return { content: [{ type: 'text' as const, text: explain(error) }], isError: true };
  }
}

function explain(error: unknown): string {
  if (error instanceof EditError) return error.message;
  const { code, path: file, message } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT') return `There is no file or folder at ${file}.`;
  if (code === 'EACCES' || code === 'EPERM') return `Access to ${file} is not allowed.`;
  return `Unexpected error: ${message}`;
}

export function createServer(): McpServer {
  const server = new McpServer({ name: 'guitarpro-mcp', version }, { instructions: INSTRUCTIONS });

  server.registerTool(
    'list_scores',
    {
      title: 'List scores',
      description: 'List the Guitar Pro files in a folder, newest first. Saved versions end in -v2, -v3 and so on.',
      inputSchema: z.object({ folder: z.string().min(1).describe('Folder path. "~" is the home folder.') }),
      annotations: reads,
    },
    ({ folder }) =>
      respond(async () => {
        const files = await listScoreFiles(folder);
        const lines = files.slice(0, MAX_LISTED_FILES).map((f) => `${f.modified.toISOString()} ${f.path}`);
        const more = files.length > MAX_LISTED_FILES ? [`and ${files.length - MAX_LISTED_FILES} older files`] : [];
        return [...lines, ...more].join('\n') || 'There are no Guitar Pro files in this folder.';
      }),
  );

  server.registerTool(
    'inspect_score',
    {
      title: 'Inspect score',
      description:
        'Overview of a Guitar Pro file: tempo, time signatures, key, sections, and for every track its tuning, where it plays and, for drums, the available sounds. Call this first.',
      inputSchema: z.object({ path }),
      annotations: reads,
    },
    (input) =>
      respond(async () => {
        const score = await open(input.path);
        const brief = await loadBrief(input.path, score);
        const status = !brief
          ? 'No saved brief. Editing needs one: analyze_song, read_bars, then save_song_brief.'
          : brief.isCurrent
            ? `Saved brief (${brief.path}):\n${brief.text}`
            : `The saved brief is outdated because tracks or bars were added or removed. Update it with save_song_brief.\n${brief.text}`;
        return `${describeScore(score)}\n\n${status}`;
      }),
  );

  server.registerTool(
    'analyze_song',
    {
      title: 'Analyze song',
      description:
        'Measured facts for every section: length in seconds, pulse (how often the snare lands), roots, and for each instrument its density, silence, range, palm mutes, most common rhythm and how often it hits with the kick. Use it to understand the song and to check what you say about it.',
      inputSchema: z.object({
        path,
        from: number.optional().describe('First bar of a passage. The whole song by section if omitted.'),
        to: number.optional().describe('Last bar of the passage'),
      }),
      annotations: reads,
    },
    (input) =>
      respond(async () => {
        const score = await open(input.path);
        const span = { from: input.from ?? 1, to: input.to ?? score.masterBars.length };
        assertBarRange(findStaff(score, 1), span.from, span.to);
        return analyzeSong(score, span.from, span.to);
      }),
  );

  server.registerTool(
    'save_song_brief',
    {
      title: 'Save song brief',
      description:
        'Write down how this song works, in words, based on analyze_song and read_bars. It is stored next to the song, shown by inspect_score and required for editing. The user can read and correct it. Be specific to this song and cite bars.',
      inputSchema: z.object({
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
      annotations: { ...writes, destructiveHint: true, idempotentHint: true },
    },
    ({ path: file, replacesExisting = false, ...brief }) =>
      respond(async () => `Saved ${await saveBrief(file, await open(file), brief, replacesExisting)}. Tell the user they can correct it.`),
  );

  server.registerTool(
    'read_bars',
    {
      title: 'Read bars',
      description:
        'Read the exact notes of one or more tracks as alphaTex, one line per bar. Without a range it returns the whole song. Repeated bars are shortened to "same as bar N".',
      inputSchema: z.object({
        path,
        tracks: z.array(number).min(1).optional().describe('Track numbers from inspect_score. All tracks if omitted.'),
        from: number.optional().describe('First bar. 1 if omitted.'),
        to: number.optional().describe('Last bar. The last bar of the song if omitted.'),
      }),
      annotations: reads,
    },
    ({ path: file, tracks, from = 1, to }) =>
      respond(async () => {
        const score = await open(file);
        const text = describeBars(score, tracks ?? score.tracks.map((_, i) => i + 1), from, to ?? score.masterBars.length);
        if (text.length > MAX_RESPONSE_LENGTH) {
          throw new EditError(
            'invalid-target',
            `These bars take ${text.length} characters, more than the ${MAX_RESPONSE_LENGTH} that fit in one answer. Read fewer tracks or a shorter range.`,
          );
        }
        return text;
      }),
  );

  server.registerTool(
    'replace_bars',
    {
      title: 'Replace bars',
      description: `Replace bars on one or more tracks of a .gp file and save the result as a new version next to it. Effects, audio and all other bars stay as they are.\n${NOTATION_GUIDE}`,
      inputSchema: z.object({
        path,
        edits: z
          .array(
            z.object({
              track: number.describe('Track number from inspect_score'),
              staff: number.optional().describe('Only for tracks with more than one staff'),
              from: number.describe('First bar to replace'),
              bars: z.array(z.union([z.string(), z.array(z.string()).min(1).max(4)])).min(1).describe('One entry per bar'),
            }),
          )
          .min(1),
        intent: z.object({
          request: z.string().min(1).describe("The user's own words"),
          basis: z
            .enum(['request_is_concrete', 'user_chose_option', 'user_left_it_to_me'])
            .describe(
              'Why the direction is settled: the request itself says what should happen musically, the user picked or confirmed an option you offered, or the user explicitly told you to decide. If none is true, do not call this tool. Offer 2 or 3 options first.',
            ),
          plan: z.string().min(40).describe('What will happen in these bars and how it fits the bars around them'),
          expect: z
            .array(
              z.object({
                measure: z.enum(MEASURE_NAMES),
                track: number.optional().describe('Needed for everything except snare_spacing and kick_rate'),
                staff: number.optional().describe('Only for tracks with more than one staff'),
                change: z.enum(['up', 'down', 'same']).describe('Compared with the same bars before the edit'),
              }),
            )
            .min(1)
            .describe(
              'The measurable core of the plan. A half-time feel is snare_spacing up. A busier part is hit_rate up. If an expectation is not met, nothing is saved.',
            ),
        }),
        allowBrokenLinks: z
          .boolean()
          .optional()
          .describe('Save even if a tie, slide or hammer-on into a neighbouring bar is cut. Ask the user first.'),
      }),
      annotations: writes,
    },
    ({ path: file, edits, intent, allowBrokenLinks = false }) =>
      respond(async () => {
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
        const { bytes, linkChanges } = replaceBars(source, edits, { allowBrokenLinks });
        const after = loadScore(bytes);
        const passage = findPassage(before, after, edits);
        const met = checkExpectations(passage, intent.expect);
        const summary = [
          describeDifferences(before, after),
          'Expectations met:',
          ...met,
          describeEffect(passage),
          ...(linkChanges.length > 0 ? ['Connections that changed:', ...linkChanges] : []),
        ];
        return [`Saved ${await saveNextVersion(file, bytes)}`, ...summary].join('\n');
      }),
  );

  server.registerTool(
    'compare_scores',
    {
      title: 'Compare scores',
      description: 'List the bars whose notes differ between two versions of a song. Use read_bars to see the notes.',
      inputSchema: z.object({ before: path, after: path }),
      annotations: reads,
    },
    ({ before, after }) => respond(async () => describeDifferences(await open(before), await open(after))),
  );

  return server;
}
