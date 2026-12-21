import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { strToU8, zipSync } from 'fflate';
import { NOTATION_GUIDE } from '../dist/guide.js';

const PLUGIN = 'plugins/guitarpro';
const SKILL = 'skills/guitarpro';
const BUNDLED = {
  '@coderline/alphatab': 'https://github.com/CoderLine/alphaTab/tree/v{version}',
  fflate: 'https://github.com/101arrowz/fflate',
  zod: 'https://github.com/colinhacks/zod',
};

const bundle = await build({
  entryPoints: ['dist/cli.js'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  minify: true,
  legalComments: 'eof',
  write: false,
  metafile: true,
});

const bundled = new Set(
  Object.keys(bundle.metafile.inputs).flatMap((input) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1] ?? []),
);
const listed = Object.keys(BUNDLED);
if (bundled.size !== listed.length || listed.some((name) => !bundled.has(name))) {
  throw new Error(`Update BUNDLED: the bundle contains ${[...bundled].join(', ')}`);
}

const licenses = await Promise.all(
  Object.entries(BUNDLED).map(async ([name, source]) => {
    const { version } = JSON.parse(await readFile(`node_modules/${name}/package.json`, 'utf8'));
    const license = await readFile(`node_modules/${name}/LICENSE`, 'utf8');
    return `## ${name} ${version}\n\nSource code: ${source.replace('{version}', version)}\n\n${license.trim()}\n`;
  }),
);

const alphaTab = 'node_modules/@coderline/alphatab';
const integrated = [
  '## Libraries integrated in alphaTab\n',
  (await readFile(`${alphaTab}/LICENSE.header`, 'utf8')).split('\n').filter((line) => !line.includes('<%')).join('\n').trim(),
  await readFile('skill/MIT.txt', 'utf8'),
  `### SIL Open Font License 1.1 (Bravura)\n\n${(await readFile(`${alphaTab}/dist/font/Bravura-OFL.txt`, 'utf8')).trim()}\n`,
];

const files = {
  'SKILL.md': (await readFile('skill/SKILL.md', 'utf8')).replace('{{NOTATION_GUIDE}}', () => NOTATION_GUIDE),
  'references/style-sheets.md': await readFile('skill/style-sheets.md', 'utf8'),
  'NOTICE.md': [await readFile('skill/NOTICE.md', 'utf8'), ...licenses, ...integrated].join('\n'),
  LICENSE: await readFile('LICENSE', 'utf8'),
  'scripts/guitarpro.mjs': bundle.outputFiles[0].text,
};

await rm(`${PLUGIN}/${SKILL}`, { recursive: true, force: true });
for (const folder of ['scripts', 'references']) await mkdir(`${PLUGIN}/${SKILL}/${folder}`, { recursive: true });
for (const [name, content] of Object.entries(files)) await writeFile(`${PLUGIN}/${SKILL}/${name}`, content);
const manifest = '.claude-plugin/plugin.json';
const entries = [
  [`guitarpro/${manifest}`, strToU8(await readFile(`${PLUGIN}/${manifest}`, 'utf8'))],
  ['guitarpro/.claude-plugin/icon.png', new Uint8Array(await readFile(`${PLUGIN}/.claude-plugin/icon.png`))],
  ...Object.entries(files).map(([name, content]) => [`guitarpro/${SKILL}/${name}`, strToU8(content)]),
];
await writeFile('dist/guitarpro.zip', zipSync(Object.fromEntries(entries)));
