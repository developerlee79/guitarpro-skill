import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { EditError } from './errors.js';

const SCORE_FILE = /\.(gp|gpx|gp[345])$/i;
const VERSION_SUFFIX = /-v(\d+)$/;

export function resolvePath(path: string): string {
  return resolve(/^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path);
}

export function withoutVersion(name: string): string {
  return name.replace(VERSION_SUFFIX, '');
}

export async function readScoreFile(path: string): Promise<Uint8Array> {
  const file = resolvePath(path);
  if (!SCORE_FILE.test(file)) {
    throw new EditError('unsupported-file', `${file} is not a Guitar Pro file (.gp, .gpx, .gp5, .gp4, .gp3).`);
  }
  return new Uint8Array(await readFile(file));
}

export async function saveNextVersion(sourcePath: string, bytes: Uint8Array): Promise<string> {
  const source = resolvePath(sourcePath);
  const extension = extname(source);
  const name = withoutVersion(basename(source, extension));
  const versions = (await readdir(dirname(source))).flatMap((file) => {
    const stem = basename(file, extname(file));
    const version = VERSION_SUFFIX.exec(stem);
    return version && stem.slice(0, version.index) === name ? [Number(version[1])] : [];
  });
  for (let version = Math.max(1, ...versions) + 1; ; version++) {
    const target = join(dirname(source), `${name}-v${version}${extension}`);
    try {
      await writeFile(target, bytes, { flag: 'wx' });
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

export interface ScoreFile {
  readonly path: string;
  readonly modified: Date;
}

export async function listScoreFiles(folder: string): Promise<ScoreFile[]> {
  const directory = resolvePath(folder);
  const names = (await readdir(directory)).filter((name) => SCORE_FILE.test(name));
  const found = await Promise.all(
    names.map(async (name) => {
      const path = join(directory, name);
      const info = await stat(path).catch(() => undefined);
      return info?.isFile() ? [{ path, modified: info.mtime }] : [];
    }),
  );
  const files = found.flat();
  return files.toSorted((a, b) => b.modified.getTime() - a.modified.getTime());
}
