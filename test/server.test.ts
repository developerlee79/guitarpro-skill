import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { NOTATION_EXAMPLES } from '../src/guide.js';
import { buildSong, changedCells, exportNotation } from './fixture.js';

const song = buildSong();
const client = new Client({ name: 'test', version: '0.0.0' });
let folder: string;
let path: string;

beforeAll(async () => {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/cli.js'] }));
});

afterAll(() => client.close());

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'guitarpro-mcp-'));
  path = join(folder, 'song.gp');
  await writeFile(path, song);
});

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as { text: string }[];
  return { text: content!.text, isError: result.isError === true };
}

describe('tools', () => {
  test('are offered with descriptions that clients do not cut off', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'compare_scores',
      'inspect_score',
      'list_scores',
      'read_bars',
      'replace_bars',
    ]);
    for (const tool of tools) expect(tool.description!.length).toBeLessThan(2048);
    expect(client.getInstructions()!.length).toBeLessThan(2048);
  });

  test('inspect_score shows what is needed to write for each track', async () => {
    const { text } = await call('inspect_score', { path });
    expect(text).toContain('Time signature by bar: 1 4/4; 6 3/4; 7 4/4');
    expect(text).toContain('1. Guitar | distortionguitar, strings 1-6: D4 A3 F3 C3 G2 C2 | notes in bars 1-7');
    expect(text).toMatch(/3\. Drums \| drums, sounds: "Kick \(hit\).*"Crash high \(hit\)" \| notes in bars 1-3, 7/);
  });

  test('read_bars returns the whole song and shortens repeated bars', async () => {
    const { text } = await call('read_bars', { path });
    expect(text).toContain('Track 1 Guitar\n1 (4/4): 0.6{pm}.8{dy mf}');
    expect(text).toContain('\n4: r.1\n5: same as bar 4\n');
    expect(text).toContain('\n6 (3/4): ');
    expect(text).toContain('Track 3 Drums');
  });

  test('replace_bars saves a new version and leaves the original alone', async () => {
    const edits = [
      { track: 1, from: 2, bars: [':8 (0.6 0.5 0.4) 0.6{pm} r 0.6{pm} (1.6 1.5 1.4) r x.6 x.6'] },
      { track: 3, from: 2, bars: [':4 ("Kick (hit)" "Crash high (hit)") r "Snare (hit)" r'] },
    ];
    const { text } = await call('replace_bars', { path, edits });
    const saved = join(folder, 'song-v2.gp');
    expect(text).toBe(`Saved ${saved}\nTrack 1 Guitar: bars 2\nTrack 3 Drums: bars 2`);
    expect(new Uint8Array(await readFile(path))).toEqual(song);
    expect(changedCells(song, new Uint8Array(await readFile(saved)))).toHaveLength(2);
  });

  test('versions are numbered on and never overwritten', async () => {
    const edits = [{ track: 1, from: 2, bars: ['0.6.1'] }];
    await call('replace_bars', { path, edits });
    await call('replace_bars', { path: join(folder, 'song-v2.gp'), edits });
    await call('replace_bars', { path, edits });
    expect((await readdir(folder)).sort()).toEqual(['song-v2.gp', 'song-v3.gp', 'song-v4.gp', 'song.gp']);
  });

  test('parallel edits all get their own version', async () => {
    const edits = [{ track: 1, from: 2, bars: ['0.6.1'] }];
    const results = await Promise.all([1, 2, 3, 4].map(() => call('replace_bars', { path, edits })));
    expect(results.filter((result) => result.isError)).toEqual([]);
    expect(await readdir(folder)).toHaveLength(5);
  });

  test('a rejected edit explains the problem and saves nothing', async () => {
    const result = await call('replace_bars', { path, edits: [{ track: 1, from: 2, bars: [':4 0.6 0.6 0.6'] }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Track 1, bar 2: the notes last 3 quarter notes, but 4/4 needs 4');
    expect(await readdir(folder)).toEqual(['song.gp']);
  });

  test('compare_scores names the bars that differ', async () => {
    await call('replace_bars', { path, edits: [{ track: 2, from: 1, bars: ['0.4.1', '0.4.1'] }] });
    const after = join(folder, 'song-v2.gp');
    expect((await call('compare_scores', { before: path, after })).text).toBe('Track 2 Bass: bars 1-2');
    expect((await call('compare_scores', { before: path, after: path })).text).toBe('The notes are identical.');
  });

  test('compare_scores matches tracks by name when one was added', async () => {
    const before = join(folder, 'before.gp');
    const after = join(folder, 'after.gp');
    const track = (name: string) => `\\track "${name}" \\staff {tabs} 0.6.1 `;
    await writeFile(before, exportNotation(track('Rhythm')));
    await writeFile(after, exportNotation(track('Lead') + track('Rhythm')));
    expect((await call('compare_scores', { before, after })).text).toBe(
      'Tracks: 1 before, 2 after. Compared by track name.\nTrack 1 Lead: new',
    );
  });

  test('list_scores finds the files in a folder', async () => {
    await mkdir(join(folder, 'folder.gp'));
    const { text } = await call('list_scores', { folder });
    expect(text.split('\n')).toHaveLength(1);
    expect(text).toContain(path);
  });

  test('inspect_score is not confused by track names', async () => {
    const notation = '\\track "My instrument solo" \\staff {tabs} \\instrument distortionguitar 0.6.1';
    await writeFile(path, exportNotation(notation));
    expect((await call('inspect_score', { path })).text).toContain('1. My instrument solo | distortionguitar,');
  });

  test('repeats, endings and repeat signs are described', async () => {
    const notation =
      '\\track "Guitar" \\staff {tabs} \\ro 0.6.1 | \\rc 2 \\ae 1 3.6.1 | \\ae 2 5.6.1 | \\simile simple r.1 | \\simile none 0.6.1';
    await writeFile(path, exportNotation(notation));
    const overview = await call('inspect_score', { path });
    expect(overview.text).toContain(
      'Repeats by bar: 1 start; 2 only on pass 1; 2 end, played 2 times; 3 only on pass 2',
    );
    expect((await call('read_bars', { path, from: 4, to: 4 })).text).toContain(
      '4 (4/4): repeat sign, plays the bars before it again',
    );
    const { text } = await call('replace_bars', { path, edits: [{ track: 1, from: 4, bars: ['7.6.1'] }] });
    expect(text).toContain('Track 1 Guitar: bars 4');
    expect((await call('read_bars', { path: join(folder, 'song-v2.gp'), from: 4, to: 5 })).text).toBe(
      'Track 1 Guitar\n4 (4/4): 7.6.1{dy f}\n5: 0.6.1',
    );
  });

  test('a wrong path is explained', async () => {
    const missing = join(folder, 'missing.gp');
    const text = join(folder, 'notes.txt');
    expect(await call('inspect_score', { path: missing })).toEqual({
      text: `There is no file or folder at ${missing}.`,
      isError: true,
    });
    expect(await call('inspect_score', { path: text })).toEqual({
      text: `${text} is not a Guitar Pro file (.gp, .gpx, .gp5, .gp4, .gp3).`,
      isError: true,
    });
  });
});

describe('notation guide', () => {
  test('every example can be used as written', async () => {
    await writeFile(path, exportNotation(`\\track "Guitar" \\staff {tabs} \\ts (4 4) ${'0.6.1 | '.repeat(20)} 0.6.1`));
    const bars = NOTATION_EXAMPLES.map(([notation]) => notation);
    const { text, isError } = await call('replace_bars', { path, edits: [{ track: 1, from: 2, bars }] });
    expect(isError, text).toBe(false);
  });
});
