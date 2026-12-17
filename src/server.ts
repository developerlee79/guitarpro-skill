import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { describeBars, describeDifferences, describeScore } from './describe.js';
import { EditError } from './errors.js';
import { listScoreFiles, readScoreFile, saveNextVersion } from './files.js';
import { INSTRUCTIONS, NOTATION_GUIDE } from './guide.js';
import { replaceBars } from './replace-bars.js';
import { type Score, loadScore } from './score.js';

const MAX_LISTED_FILES = 50;
const MAX_RESPONSE_LENGTH = 50_000;

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const path = z.string().min(1).describe('Path of a Guitar Pro file. "~" is the home folder.');
const number = z.number().int().min(1);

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
    (input) => respond(async () => describeScore(await open(input.path))),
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
        allowBrokenLinks: z
          .boolean()
          .optional()
          .describe('Save even if a tie, slide or hammer-on into a neighbouring bar is cut. Ask the user first.'),
      }),
      annotations: writes,
    },
    ({ path: file, edits, allowBrokenLinks = false }) =>
      respond(async () => {
        const before = await readScoreFile(file);
        const { bytes, linkChanges } = replaceBars(before, edits, { allowBrokenLinks });
        const summary = [
          describeDifferences(loadScore(before), loadScore(bytes)),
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
