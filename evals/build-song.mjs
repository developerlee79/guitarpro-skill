import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as alphaTab from '@coderline/alphatab';

const repeat = (bars, times) => Array.from({ length: times }, () => bars).flat();

const RIFF = [
  ':8 0.6{pm} 0.6{pm} 7.5 0.6{pm} 5.5 0.6{pm} 3.5 2.5',
  ':8 0.6{pm} 0.6{pm} 7.5 0.6{pm} 5.5 3.5 :4 2.5',
  ':8 0.6{pm} 0.6{pm} 7.5 0.6{pm} 5.5 0.6{pm} 3.5 2.5',
  ':4 (0.6 2.5 2.4) :8 3.6 5.6 :2 (0.6 2.5 2.4)',
];
const CHORUS = [':1 (0.6 2.5 2.4)', ':1 (3.6 5.5 5.4)', ':1 (5.6 7.5 7.4)', ':1 (3.6 5.5 5.4)'];
const BASS_RIFF = [':8 0.4 0.4 0.4 0.4 0.4 0.4 3.4 2.3', ':8 0.4 0.4 0.4 0.4 0.4 3.4 :4 2.3', ':8 0.4 0.4 0.4 0.4 0.4 0.4 3.4 2.3', ':4 0.4 :8 3.4 5.4 :2 0.4'];
const BASS_CHORUS = [':1 0.4', ':1 3.4', ':1 5.4', ':1 3.4'];
const BEAT = ':4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)"';
const SILENT = ':1 r';

const track = (bars) => bars.join(' |\n');

const NOTATION = `
\\title "Eval Song" \\tempo 120
\\track "Guitar" \\staff {tabs} \\tuning (E4 B3 G3 D3 A2 E2) \\instrument distortionguitar
\\ts (4 4)
${track([...repeat(RIFF, 3), ...CHORUS])}
\\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument electricbasspick
${track([...repeat(BASS_RIFF, 3), ...BASS_CHORUS])}
\\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults
${track([...repeat([SILENT], 4), ...repeat([BEAT], 12)])}
`;

const folder = process.argv[2];
if (!folder) {
  console.error('Usage: node evals/build-song.mjs <folder>');
  process.exit(1);
}
const importer = new alphaTab.importer.AlphaTexImporter();
importer.initFromString(NOTATION, new alphaTab.Settings());
const song = new alphaTab.exporter.Gp7Exporter().export(importer.readScore(), new alphaTab.Settings());
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'song.gp'), song);
console.log(join(folder, 'song.gp'));
