import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { EditError } from './errors.js';
import { resolvePath, withoutVersion } from './files.js';
import type { Score } from './score.js';

export const BRIEF_PARTS = {
  form: 'Form',
  feel: 'Tempo and groove',
  roles: 'What each instrument does',
  harmony: 'Key, harmony and range',
  style: 'Style and writing habits',
} as const;

export type Brief = Readonly<Record<keyof typeof BRIEF_PARTS, string>>;

const STAMP = /^<!--.*?-->\s*/;

export interface SavedBrief {
  readonly path: string;
  readonly text: string;
  readonly isCurrent: boolean;
}

function briefPath(scorePath: string): string {
  const file = resolvePath(scorePath);
  return join(dirname(file), `${withoutVersion(basename(file, extname(file)))}.brief.md`);
}

function stamp(score: Score): string {
  return `<!-- ${score.masterBars.length} bars, ${score.tracks.length} tracks -->`;
}

export async function saveBrief(
  scorePath: string,
  score: Score,
  brief: Brief,
  replacesExisting: boolean,
): Promise<string> {
  const parts = Object.entries(BRIEF_PARTS).map(([key, title]) => `## ${title}\n\n${brief[key as keyof Brief].trim()}`);
  const text = [`# ${score.title || 'Untitled'}`, ...parts].join('\n\n');
  const existing = await loadBrief(scorePath, score);
  if (existing && existing.text !== text && !replacesExisting) {
    throw new EditError(
      'existing-brief',
      `There already is a brief, and the user may have corrected it. Keep what is still true, then save again with replacesExisting set to true.\n\n${existing.text}`,
    );
  }
  const path = briefPath(scorePath);
  await writeFile(path, `${stamp(score)}\n\n${text}\n`);
  return path;
}

export async function loadBrief(scorePath: string, score: Score): Promise<SavedBrief | undefined> {
  const path = briefPath(scorePath);
  try {
    const content = await readFile(path, 'utf8');
    const isCurrent = !STAMP.test(content) || content.startsWith(stamp(score));
    return { path, text: content.replace(STAMP, '').trim(), isCurrent };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
