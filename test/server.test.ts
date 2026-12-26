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
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.js'] }));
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

async function scores() {
  return (await readdir(folder)).filter((file) => file.endsWith('.gp'));
}

const BRIEF = {
  form: 'A short fixture with seven bars and no marked sections at all.',
  feel: '140 BPM in 4/4, steady eighth notes with the snare on two and four.',
  roles: 'Guitar and bass play the same rhythm, drums keep a plain beat below.',
  harmony: 'F major, everything stays close to the low open C string.',
  style: 'Palm muted low notes with open chords. Fast leads would sound foreign.',
};

const INTENT = {
  request: 'make bar two heavier',
  basis: 'request_is_concrete',
  plan: 'One long note replaces the eighth notes so that the bar opens up.',
  expect: [{ measure: 'hit_rate', track: 1, change: 'down' }],
};

async function edit(args: Record<string, unknown>) {
  await call('save_song_brief', { path: args.path, ...BRIEF });
  return call('replace_bars', { intent: INTENT, ...args });
}

describe('tools', () => {
  test('are offered with descriptions that clients do not cut off', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_track',
      'analyze_song',
      'compare_scores',
      'inspect_score',
      'list_scores',
      'read_bars',
      'repeat_sections',
      'replace_bars',
      'save_song_brief',
      'save_song_plan',
      'save_style_sheet',
      'set_tempo',
      'set_time_signature',
      'study_reference',
      'suggest_directions',
      'suggest_forms',
    ]);
    for (const tool of tools) expect(tool.description!.length).toBeLessThan(2048);
    expect(client.getInstructions()!.length).toBeLessThan(2048);
  });

  test('only commands that write are marked as changing files', async () => {
    const { tools } = await client.listTools();
    const changing = tools.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name);
    expect(changing.sort()).toEqual(['add_track', 'repeat_sections', 'replace_bars', 'save_song_brief', 'save_song_plan', 'save_style_sheet', 'set_tempo', 'set_time_signature']);
    const destructive = tools.filter((tool) => tool.annotations?.destructiveHint).map((tool) => tool.name);
    expect(destructive.sort()).toEqual(['save_song_brief', 'save_song_plan', 'save_style_sheet']);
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
    const intent = { ...INTENT, expect: [{ measure: 'palm_mute', track: 1, change: 'down' }] };
    const { text } = await edit({ path, edits, intent });
    const saved = join(folder, 'song-v2.gp');
    expect(text).toContain(`Saved ${saved}\nTrack 1 Guitar: bars 2\nTrack 3 Drums: bars 2\n`);
    expect(new Uint8Array(await readFile(path))).toEqual(song);
    expect(changedCells(song, new Uint8Array(await readFile(saved)))).toHaveLength(2);
  });

  test('versions are numbered on and never overwritten', async () => {
    const edits = [{ track: 1, from: 2, bars: ['0.6.1'] }];
    await edit({ path, edits });
    await edit({
      path: join(folder, 'song-v2.gp'),
      edits: [{ track: 1, from: 1, bars: ['0.6.1'] }],
    });
    await edit({ path, edits });
    expect((await scores()).sort()).toEqual(['song-v2.gp', 'song-v3.gp', 'song-v4.gp', 'song.gp']);
  });

  test('parallel edits all get their own version', async () => {
    const edits = [{ track: 1, from: 2, bars: ['0.6.1'] }];
    const results = await Promise.all([1, 2, 3, 4].map(() => edit({ path, edits })));
    expect(results.filter((result) => result.isError)).toEqual([]);
    expect(await scores()).toHaveLength(5);
  });

  test('a rejected edit explains the problem and saves nothing', async () => {
    const result = await edit({ path, edits: [{ track: 1, from: 2, bars: [':4 0.6 0.6 0.6'] }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Track 1, bar 2: the notes last 3 quarter notes, but 4/4 needs 4');
    expect(await scores()).toEqual(['song.gp']);
  });

  test('compare_scores names the bars that differ', async () => {
    await edit({
      path,
      edits: [{ track: 2, from: 1, bars: ['0.4.1', '0.4.1'] }],
      intent: { ...INTENT, expect: [{ measure: 'hit_rate', track: 2, change: 'down' }] },
    });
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
    const { text } = await edit({ path, edits: [{ track: 1, from: 4, bars: ['7.6.1'] }], intent: { ...INTENT, expect: [{ measure: 'pitch', track: 1, change: 'up' }] } });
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

  test('every command refuses a field it does not know', async () => {
    const { tools } = await client.listTools();
    for (const { name } of tools) {
      const { text, isError } = await call(name, { path, folder, before: path, after: path, unknownField: 1 });
      expect(isError, name).toBe(true);
      expect(text, name).toContain('unknownField');
    }
  });

  test('a field in the wrong place of an edit is refused and nothing is saved', async () => {
    const edits = [{ track: 1, from: 2, bars: ['0.6.1'] }];
    const misplaced: [Record<string, unknown>, string][] = [
      [{ path, edits, differentFrom: [path] }, 'differentFrom'],
      [{ path, edits, intent: { ...INTENT, diferentFrom: [path] } }, 'diferentFrom'],
      [{ path, edits: [{ ...edits[0], bar: 2 }] }, '"bar"'],
      [{ path, edits, intent: { ...INTENT, expect: [{ ...INTENT.expect[0], staf: 1 }] } }, 'staf'],
      [{ path, edits, intent: { ...INTENT, direction: { code: 'any:1.1.1.1.1.1', track: 1, sheets: folder } } }, 'sheets'],
    ];
    for (const [args, field] of misplaced) {
      const { text, isError } = await edit(args);
      expect(isError, field).toBe(true);
      expect(text).toContain(field);
    }
    expect(await scores()).toEqual(['song.gp']);
  });
});

describe('understanding before editing', () => {
  const edits = [{ track: 1, from: 2, bars: ['0.6.1'] }];

  test('an edit without a brief is refused', async () => {
    const result = await call('replace_bars', { path, edits, intent: INTENT });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('save_song_brief');
    expect(await scores()).toEqual(['song.gp']);
  });

  test('the brief is shown with the song and shared by its versions', async () => {
    expect((await call('inspect_score', { path })).text).toContain('No saved brief');
    await edit({ path, edits });
    const { text } = await call('inspect_score', { path: join(folder, 'song-v2.gp') });
    expect(text).toContain('## What each instrument does\n\nGuitar and bass play the same rhythm');
  });

  test('a brief for a song with other bars or tracks is outdated', async () => {
    await call('save_song_brief', { path, ...BRIEF });
    await writeFile(path, exportNotation('\\track "Guitar" \\staff {tabs} 0.6.1 | 0.6.1'));
    expect((await call('inspect_score', { path })).text).toContain('The saved brief is outdated');
    expect((await call('replace_bars', { path, edits, intent: INTENT })).isError).toBe(true);
  });

  test('a brief the user corrected is never overwritten silently', async () => {
    await call('save_song_brief', { path, ...BRIEF });
    const file = join(folder, 'song.brief.md');
    const corrected = (await readFile(file, 'utf8')).replace('F major', 'D minor');
    await writeFile(file, corrected);
    const refused = await call('save_song_brief', { path, ...BRIEF });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('D minor');
    expect(await readFile(file, 'utf8')).toBe(corrected);
    expect((await call('save_song_brief', { path, ...BRIEF, replacesExisting: true })).isError).toBe(false);
  });

  test('an edit is refused when the notes do the opposite of the plan', async () => {
    const busier = [{ track: 1, from: 2, bars: [`:16 ${'0.6 '.repeat(16).trim()}`] }];
    const result = await edit({ path, edits: busier });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('hit_rate of track 1 in bars 2: expected down, 4.7 per second before, 9.3 per second after');
    expect(await scores()).toEqual(['song.gp']);
  });

  test('the report compares the passage and names what keeps playing', async () => {
    const { text } = await edit({ path, edits });
    expect(text).toContain('hit_rate of track 1 in bars 2: expected down, 4.7 per second before, 0.6 per second after');
    expect(text).toContain('2. Bass keeps playing unchanged, 4.7 hits/s');
    expect(text).toContain('Pulse before: snare usually every 0.86 s, in 1 of 1 bars, after: snare usually every 0.86 s, in 1 of 1 bars');
  });

  test('bars that were only sent along are not part of the measured passage', async () => {
    const { text } = await call('read_bars', { path, tracks: [1], from: 1, to: 1 });
    const unchanged = text.split(': ')[1]!;
    const result = await edit({ path, edits: [{ track: 1, from: 1, bars: [unchanged, '0.6.1'] }] });
    expect(result.text).toContain('Measured in bars 2:');
  });

  test('notes and registers that are new to the song are pointed out', async () => {
    const foreign = [{ track: 1, from: 2, bars: ['(1.6 20.1).1'] }];
    const { text } = await edit({ path, edits: foreign });
    expect(text).toContain('Notes that appear nowhere else in the song: Db');
    expect(text).toContain('1. Guitar goes up to Bb5, higher than anywhere else in the song');
  });

  test('a track number is asked for when the measure needs one', async () => {
    const intent = { ...INTENT, expect: [{ measure: 'silence', change: 'up' }] };
    expect((await edit({ path, edits, intent })).text).toContain('needs a track number');
  });
});

describe('notation guide', () => {
  test('every example can be used as written', async () => {
    await writeFile(path, exportNotation(`\\track "Guitar" \\staff {tabs} \\ts (4 4) ${'0.6.1 | '.repeat(20)} 0.6.1`));
    const bars = NOTATION_EXAMPLES.map(([notation]) => notation);
    const { text, isError } = await edit({
      path,
      edits: [{ track: 1, from: 2, bars }],
      intent: { ...INTENT, expect: [{ measure: 'hit_rate', track: 1, change: 'up' }] },
    });
    expect(isError, text).toBe(false);
  });
});
