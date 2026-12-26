import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { buildSong } from './fixture.js';
import { MEASURE_NAMES } from '../src/intent.js';
import { OPERATIONS, explain } from '../src/operations.js';

const COMMANDS = [
  'list_scores',
  'inspect_score',
  'analyze_song',
  'save_song_brief',
  'read_bars',
  'replace_bars',
  'set_time_signature',
  'compare_scores',
  'study_reference',
  'save_style_sheet',
  'suggest_directions',
  'add_track',
];
const LONG_TEXT = 'A sufficiently long description of the song for the brief.';

let entries: Record<string, Uint8Array>;
let skillMd: string;
let scriptSource: Uint8Array;
let tmp: string;
let song: string;

const run = (args: string[], input?: unknown) =>
  spawnSync(process.execPath, [join(tmp, 'guitarpro.mjs'), ...args], {
    input: input === undefined ? '' : typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  });

const brief = () => ({
  path: song,
  form: LONG_TEXT,
  feel: LONG_TEXT,
  roles: LONG_TEXT,
  harmony: LONG_TEXT,
  style: LONG_TEXT,
});

const skillExample = () => JSON.parse(skillMd.split("replace_bars <<'JSON'\n")[1]!.split('\nJSON')[0]!);

const withPath = (change = 'up') => ({
  path: song,
  edits: [{ track: 3, from: 2, bars: [':4 "Kick (hit)" r "Snare (hit)" r'] }],
  intent: {
    request: 'half-time in bar two',
    basis: 'request_is_concrete',
    plan: 'The snare lands once instead of twice, so the bar feels half as fast.',
    expect: [{ measure: 'snare_spacing', change }],
  },
});

const songFiles = () => readdirSync(tmp).filter((f) => f.endsWith('.gp'));

beforeAll(() => {
  entries = unzipSync(new Uint8Array(readFileSync('dist/guitarpro.zip')));
  const skillKey = Object.keys(entries).find((k) => k.endsWith('/SKILL.md'))!;
  skillMd = strFromU8(entries[skillKey]!);
  scriptSource = entries[Object.keys(entries).find((k) => k.endsWith('/scripts/guitarpro.mjs'))!]!;
});

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'gp-skill-'));
  writeFileSync(join(tmp, 'guitarpro.mjs'), scriptSource);
  song = join(tmp, 'song.gp');
  writeFileSync(song, buildSong());
});

afterEach(() => {
  chmodSync(tmp, 0o755);
  rmSync(tmp, { recursive: true, force: true });
});

describe('packaged ZIP', () => {
  test('puts every entry under one folder named like the skill', () => {
    const name = skillMd.match(/^name:\s*["']?([^"'\n]+?)["']?\s*$/m)![1]!;
    expect(Object.keys(entries).length).toBeGreaterThan(0);
    for (const file of Object.keys(entries)) expect(file.startsWith(`${name}/`)).toBe(true);
  });

  test.each([
    '.claude-plugin/plugin.json',
    '.claude-plugin/icon.png',
    'skills/guitarpro/SKILL.md',
    'skills/guitarpro/LICENSE',
    'skills/guitarpro/NOTICE.md',
    'skills/guitarpro/scripts/guitarpro.mjs',
  ])('contains %s', (file) => {
    const found = Object.keys(entries).filter((k) => k.split('/').slice(1).join('/') === file);
    expect(found).toHaveLength(1);
  });

  test.each([['alphaTab'], ['Mozilla Public License'], ['fflate'], ['zod']])('NOTICE.md mentions %s', (term) => {
    const key = Object.keys(entries).find((k) => k.endsWith('/NOTICE.md'))!;
    expect(strFromU8(entries[key]!).toLowerCase()).toContain(term.toLowerCase());
  });
});

describe('SKILL.md', () => {
  const frontmatter = () => skillMd.match(/^---\r?\n([\s\S]*?)\r?\n---/)![1]!;

  test('has a valid skill name', () => {
    const name = frontmatter().match(/^name:\s*["']?([^"'\n]+?)["']?\s*$/m)![1]!;
    expect(name).toMatch(/^[a-z0-9-]{1,64}$/);
    expect(name).not.toContain('claude');
    expect(name).not.toContain('anthropic');
  });

  test('has a description of at most 1024 characters without XML tags', () => {
    const lines = frontmatter().split('\n');
    const start = lines.findIndex((l) => l.startsWith('description:'));
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^\w[\w-]*:/.test(l));
    const text = [lines[start]!.replace('description:', ''), ...(end < 0 ? rest : rest.slice(0, end))].join(' ').trim();
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(1024);
    expect(text).not.toMatch(/<[^>]+>/);
  });

  test.each(COMMANDS)('mentions command %s', (command) => {
    expect(skillMd).toContain(command);
  });

  test('mentions every measure of an expectation', () => {
    expect(MEASURE_NAMES.length).toBeGreaterThan(0);
    for (const measure of MEASURE_NAMES) expect(skillMd).toContain(measure);
  });

  test('leaves no template placeholder', () => {
    expect(skillMd).not.toMatch(/\{\{.*?\}\}/);
  });

  test('contains a replace_bars example that is valid input for the command', () => {
    const schema = OPERATIONS.find((op) => op.name === 'replace_bars')!.schema;
    const result = schema.safeParse({ ...skillExample(), path: song });
    expect(result.success).toBe(true);
  });
});

describe('program', () => {
  test('answers a successful call on standard output with exit code 0', () => {
    const result = run(['inspect_score'], { path: song });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(0);
  });

  test('accepts the JSON as second argument with the same answer as standard input', () => {
    const viaStdin = run(['inspect_score'], { path: song });
    const viaArgument = run(['inspect_score', JSON.stringify({ path: song })]);
    expect(viaArgument.status).toBe(0);
    expect(viaArgument.stdout).toBe(viaStdin.stdout);
  });

  test.each([[[]], [['help']]])('lists all commands for %j', (args) => {
    const result = run(args);
    for (const command of COMMANDS) expect(result.stdout).toContain(command);
  });

  test.each(OPERATIONS.map((op) => [op.name]))('help %s names its input fields', (name) => {
    const op = OPERATIONS.find((o) => o.name === name)!;
    const result = run(['help', name]);
    expect(result.status).toBe(0);
    for (const field of Object.keys(op.schema.shape)) expect(result.stdout).toContain(field);
  });

  test('fails with exit code 1 on input that is not JSON', () => {
    const result = run(['inspect_score'], 'not json {');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test('fails naming the field when the JSON does not fit the command', () => {
    const result = run(['inspect_score'], {});
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('path');
  });

  test('fails when the song does not exist', () => {
    const result = run(['inspect_score'], { path: join(tmp, 'missing.gp') });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test('fails on an unknown command and lists the available ones', () => {
    const result = run(['no_such_command'], {});
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    for (const command of COMMANDS) expect(result.stderr).toContain(command);
  });
});

describe('save_song_brief', () => {
  test.each(['form', 'feel', 'roles', 'harmony', 'style'])('rejects a %s shorter than 40 characters', (field) => {
    const result = run(['save_song_brief'], { ...brief(), [field]: 'too short' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(field);
  });

  test('saves a brief with all texts', () => {
    expect(run(['save_song_brief'], brief()).status).toBe(0);
  });
});

describe('replace_bars', () => {
  test('refuses a song without a saved brief and creates no new file', () => {
    const result = run(['replace_bars'], withPath());
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(songFiles()).toEqual(['song.gp']);
  });

  test('writes the new version next to the original and leaves the original unchanged', () => {
    const before = readFileSync(song);
    run(['save_song_brief'], brief());
    const result = run(['replace_bars'], withPath());
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(0);
    expect(existsSync(join(tmp, 'song-v2.gp'))).toBe(true);
    expect(readFileSync(song).equals(before)).toBe(true);
  });

  test('refuses an edit whose expected effect does not happen and creates no new file', () => {
    run(['save_song_brief'], brief());
    const result = run(['replace_bars'], withPath('down'));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.length).toBeGreaterThan(0);
    expect(songFiles()).toEqual(['song.gp']);
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('folder that cannot be written to', () => {
  test.each([['save_song_brief'], ['replace_bars']])('%s tells to copy the song to a writable folder', (command) => {
    const locked = join(tmp, 'locked');
    mkdirSync(locked);
    const lockedSong = join(locked, 'song.gp');
    copyFileSync(song, lockedSong);
    if (command === 'replace_bars') run(['save_song_brief'], { ...brief(), path: lockedSong });
    chmodSync(locked, 0o555);
    try {
      const input = command === 'replace_bars' ? { ...withPath(), path: lockedSong } : { ...brief(), path: lockedSong };
      const result = run([command], input);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr.toLowerCase()).toContain('copy');
      expect(result.stderr.toLowerCase()).toContain('writable');
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});

test.each(['EACCES', 'EPERM', 'EROFS'])('a %s error tells to copy the song to a writable folder', (code) => {
  const error = Object.assign(new Error('not allowed'), { code, path: '/mnt/user-data/uploads/song-v2.gp' });
  expect(explain(error)).toMatch(/copy the song to a writable folder/i);
});

test('NOTICE.md carries the licenses of the libraries inside alphaTab', () => {
  const notice = strFromU8(unzipSync(new Uint8Array(readFileSync('dist/guitarpro.zip')))['guitarpro/skills/guitarpro/NOTICE.md']!);
  for (const name of ['TinySoundFont', 'SFZero', 'Bravura', 'SIL OPEN FONT LICENSE', 'Permission is hereby granted']) {
    expect(notice).toContain(name);
  }
});
