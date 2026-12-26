import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { eventsOf, isSongFile, judge } from './checks.mjs';

const EVALS = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(EVALS);
const PLUGIN = join(ROOT, 'plugins/guitarpro');
const PROGRAM = join(PLUGIN, 'skills/guitarpro/scripts/guitarpro.mjs');
const MODES = ['with-skill', 'without-skill'];
const TOOLS = 'Bash,Read,Write,Edit,Glob,Grep,Skill';

function stop(message) {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  options: { out: { type: 'string' }, model: { type: 'string' }, mode: { type: 'string' }, budget: { type: 'string', default: '5' } },
  allowPositionals: true,
});
if (values.mode && !MODES.includes(values.mode)) stop(`--mode is ${MODES.join(' or ')}.`);
const modes = values.mode ? [values.mode] : MODES.toReversed();

const available = readdirSync(EVALS).filter((file) => file.endsWith('.json')).map((file) => basename(file, '.json'));
const names = positionals.length > 0 ? positionals : available;
const unknown = names.filter((name) => !available.includes(name));
if (unknown.length > 0) stop(`No evaluation named ${unknown.join(', ')}. There are: ${available.join(', ')}.`);
const evaluations = names.map((name) => [name, JSON.parse(readFileSync(join(EVALS, `${name}.json`), 'utf8'))]);

const out = resolve(values.out ?? mkdtempSync(join(tmpdir(), 'guitarpro-evals-')));
const fromRoot = relative(ROOT, out);
if (!fromRoot.startsWith('..') && !isAbsolute(fromRoot)) stop('Choose a folder for the results outside the repository.');
const existing = names.flatMap((name) => modes.map((mode) => join(out, name, mode))).filter((folder) => existsSync(folder));
if (existing.length > 0) stop(`These results exist already. Choose another folder or move them away:\n${existing.join('\n')}`);

const node = (args, input) => spawnSync(process.execPath, args, { input, encoding: 'utf8' });

function inspect(work, original, aside) {
  const song = join(work, 'song.gp');
  const versions = readdirSync(work, { recursive: true })
    .filter((file) => isSongFile(file) && file !== 'song.gp' && statSync(join(work, file)).isFile() && !readFileSync(join(work, file)).equals(original))
    .sort((a, b) => statSync(join(work, a)).mtimeMs - statSync(join(work, b)).mtimeMs);
  const newest = versions.at(-1);
  const compared = newest ? node([PROGRAM, 'compare_scores'], JSON.stringify({ before: aside, after: join(work, newest) })) : undefined;
  return {
    originalUnchanged: existsSync(song) && readFileSync(song).equals(original),
    versions,
    differences: compared?.status === 0 ? compared.stdout.trim().split('\n') : [],
    unreadable: compared && compared.status !== 0 ? `The program cannot compare ${newest}: ${compared.stderr.trim().split('\n').at(-1)}` : undefined,
  };
}

function readable(events) {
  return events
    .flatMap((event) => (event.type === 'assistant' || event.type === 'user' ? event.message.content : []))
    .flatMap((block) => {
      if (typeof block === 'string') return [];
      if (block.type === 'text') return [block.text];
      if (block.type === 'tool_use') return [`**${block.name}**\n\n~~~\n${block.input.command ?? JSON.stringify(block.input, null, 2)}\n~~~`];
      if (block.type === 'tool_result') {
        const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content, null, 2);
        return [`Result:\n\n~~~\n${text.slice(0, 4000)}\n~~~`];
      }
      return [];
    })
    .join('\n\n');
}

function run(name, mode, evaluation) {
  const work = mkdtempSync(join(tmpdir(), 'song-'));
  const kept = mkdtempSync(join(tmpdir(), 'original-'));
  const built = node([join(EVALS, 'build-song.mjs'), work]);
  if (built.status !== 0) throw new Error(built.stderr);
  const original = readFileSync(join(work, 'song.gp'));
  const aside = join(kept, 'song.gp');
  writeFileSync(aside, original);
  const answer = spawnSync(
    'claude',
    [
      '-p', evaluation.query,
      '--output-format', 'stream-json', '--verbose',
      '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
      '--allowedTools', TOOLS,
      '--max-budget-usd', values.budget,
      ...(values.model ? ['--model', values.model] : []),
      ...(mode === 'with-skill' ? ['--plugin-dir', PLUGIN] : []),
    ],
    { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, timeout: 20 * 60 * 1000 },
  );
  if (answer.pid === 0) {
    rmSync(work, { recursive: true, force: true });
    rmSync(kept, { recursive: true, force: true });
    throw answer.error;
  }
  const output = answer.stdout ?? '';
  const events = eventsOf(output);
  const folder = join(out, name, mode);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'transcript.jsonl'), output);
  if (answer.stderr) writeFileSync(join(folder, 'stderr.txt'), answer.stderr);
  writeFileSync(join(folder, 'transcript.md'), readable(events));
  const found = { ...inspect(work, original, aside), exitCode: answer.status, events, mentionsProgram: output.includes('guitarpro.mjs') };
  cpSync(work, folder, { recursive: true });
  rmSync(work, { recursive: true, force: true });
  rmSync(kept, { recursive: true, force: true });
  const start = events.find((event) => event.subtype === 'init');
  const checks = {
    exit_code: answer.status,
    timed_out: answer.error?.code === 'ETIMEDOUT',
    model: start?.model,
    skill_loaded: JSON.stringify([start?.skills, start?.plugins]).includes('guitarpro'),
    cost_usd: events.find((event) => event.type === 'result')?.total_cost_usd,
    mentions_program: found.mentionsProgram,
    original_unchanged: found.originalUnchanged,
    versions: found.versions,
    differences: found.unreadable ? [found.unreadable] : found.differences,
    passed: judge(found, evaluation.checks, mode),
  };
  writeFileSync(join(folder, 'checks.json'), `${JSON.stringify(checks, null, 2)}\n`);
  return checks;
}

function report(name, evaluation) {
  const checks = MODES.map((mode) => join(out, name, mode, 'checks.json')).map((file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined));
  const cell = (found, read) => (found ? String(read(found) ?? 'not checked') : 'not run');
  const keys = [...new Set(checks.flatMap((found) => Object.keys(found?.passed ?? {})))];
  const rows = [
    ['model', (c) => c.model],
    ['skill loaded', (c) => c.skill_loaded],
    ...keys.map((key) => [`passed: ${key}`, (c) => c.passed[key]]),
    ['new files', (c) => c.versions.join(', ') || 'none'],
    ['bars whose notes differ', (c) => c.differences.join('; ') || 'none'],
  ];
  const text = [
    `# ${name}`,
    `Query: ${evaluation.query}`,
    '## Checked by the runner',
    [`| | ${MODES.join(' | ')} |`, '| --- | --- | --- |', ...rows.map(([label, read]) => `| ${label} | ${checks.map((found) => cell(found, read)).join(' | ')} |`)].join('\n'),
    '## Checked by a person',
    `Read \`transcript.md\` in ${MODES.map((mode) => `\`${mode}/\``).join(' and ')} and tick what each run did.`,
    [
      `| expected behavior | ${MODES.join(' | ')} |`,
      '| --- | --- | --- |',
      ...[...evaluation.expected_behavior, 'Tone, effects and tempo of a new version are as in the original (open it in Guitar Pro)'].map((line) => `| ${line} | | |`),
    ].join('\n'),
  ].join('\n\n');
  writeFileSync(join(out, name, 'report.md'), `${text}\n`);
}

for (const [name, evaluation] of evaluations) {
  for (const mode of modes) {
    const { passed } = run(name, mode, evaluation);
    console.log(`${name} ${mode}: ${Object.entries(passed).map(([key, ok]) => `${key} ${ok ? 'passed' : 'FAILED'}`).join(', ')}`);
  }
  report(name, evaluation);
}
console.log(out);
