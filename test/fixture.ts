import * as alphaTab from '@coderline/alphatab';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { openArchive } from '../src/container.js';
import { writeVoice } from '../src/notation.js';
import { loadScore } from '../src/score.js';
import type { Sheet } from '../src/style-sheet.js';
import { applySplices, attribute, parseXml, requiredChild } from '../src/xml.js';

export const NOTATION = `
\\title "Fixture" \\tempo 140
\\track "Guitar" \\staff {tabs} \\tuning (D4 A3 F3 C3 G2 C2) \\instrument distortionguitar
\\ts (4 4) \\ks f
:8 0.6{pm dy mf} 0.6{pm} 0.6{pm} 0.6{pm} (0.6 0.5 0.4) 3.6{pm} 5.6{pm} 3.6{pm} |
:8 0.6{pm} 0.6{pm} 0.6{pm} 0.6{pm} (0.6 0.5 0.4) 3.6{pm} 5.6{pm} 3.6{pm} |
:4 0.6 0.6 0.6 5.6{sl} |
:4 7.6 0.6 0.6 3.5 |
:4 3.5{t} 0.6 0.6 0.6 |
\\ts (3 4) :4 0.6 0.6 0.6 |
\\ts (4 4) :1 (0.6 0.5 0.4)
\\track "Bass" \\staff {tabs} \\tuning (F2 C2 G1 C1) \\instrument electricbasspick
:8 0.4 0.4 0.4 0.4 0.4 3.4 5.4 3.4 |
:8 0.4 0.4 0.4 0.4 0.4 3.4 5.4 3.4 |
:4 0.4 0.4 0.4 5.4 | :4 7.4 0.4 0.4 3.3 | :4 3.3 0.4 0.4 0.4 | :4 0.4 0.4 0.4 | :1 0.4
\\track "Drums" \\instrument percussion \\staff {score} \\articulation defaults
:4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)" |
:4 "Kick (hit)" "Snare (hit)" "Kick (hit)" "Snare (hit)" |
:4 "Kick (hit)" "Snare (hit)" "Kick (hit)" ("Snare (hit)" "Crash high (hit)") |
:1 r | :1 r | :4 r r r | :1 "Crash high (hit)"
`;

const EFFECT_CHAIN =
  '<RSE><EffectChain><Effect id="A05_DistorsionFuzz"><Parameters>0.8 0.5</Parameters></Effect></EffectChain></RSE>';

export const AUDIO = new Uint8Array(4096).map((_, i) => (i * 31) % 256);

export function exportNotation(notation: string): Uint8Array {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(notation, new alphaTab.Settings());
  return new alphaTab.exporter.Gp7Exporter().export(importer.readScore(), new alphaTab.Settings());
}

export function buildSong(notation = NOTATION): Uint8Array {
  const exported = exportNotation(notation);
  const gpif = shareIdenticalElements(openArchive(exported).gpif).replace('</Track>', `${EFFECT_CHAIN}</Track>`);
  return zipSync({
    ...unzipSync(exported),
    'Content/score.gpif': strToU8(gpif),
    'Content/Assets/backing.mp3': AUDIO,
  });
}

function shareIdenticalElements(source: string): string {
  return sharePool(sharePool(source, 'Note', 'Notes'), 'Beat', 'Beats');
}

function sharePool(source: string, name: string, listName: string): string {
  const root = parseXml(source);
  const pool = requiredChild(root, `${name}s`);
  const firstByContent = new Map<string, string>();
  const replacement = new Map<string, string>();
  const duplicates = pool.children.filter((element) => {
    const id = attribute(element, 'id')!;
    const content = source.slice(element.contentStart, element.contentEnd);
    const first = firstByContent.get(content) ?? id;
    firstByContent.set(content, first);
    replacement.set(id, first);
    return first !== id;
  });
  const owners = requiredChild(root, name === 'Note' ? 'Beats' : 'Voices').children;
  const lists = owners.flatMap((owner) => owner.children.filter((c) => c.name === listName));
  return applySplices(source, [
    ...duplicates.map(({ start, end }) => ({ start, end, text: '' })),
    ...lists.map(({ contentStart, contentEnd }) => ({
      start: contentStart,
      end: contentEnd,
      text: source
        .slice(contentStart, contentEnd)
        .trim()
        .split(/\s+/)
        .map((id) => replacement.get(id) ?? id)
        .join(' '),
    })),
  ]);
}

export function cells(bytes: Uint8Array): Map<string, string> {
  return new Map(
    loadScore(bytes).tracks.flatMap((track) =>
      track.staves.flatMap((staff) =>
        staff.bars.map((bar): [string, string] => [
          `track ${track.index + 1} staff ${staff.index + 1} bar ${bar.index + 1}`,
          bar.voices
            .map((voice) => writeVoice(bar, voice))
            .join(' / ')
            .replace(/[ /]+$/, ''),
        ]),
      ),
    ),
  );
}

export function changedCells(before: Uint8Array, after: Uint8Array): string[] {
  const updated = cells(after);
  return [...cells(before)].filter(([key, value]) => updated.get(key) !== value).map(([key]) => key);
}

const entries = (part: string) => ['first', 'second', 'third', 'fourth'].map((which) => `The ${which} example entry for ${part}`);

export const rhythms = (...grids: string[]) => grids.map((grid) => ({ grid, note: 'A note about this rhythm' }));

export const drums = (kick: string, snare: string) => ({ kick, snare, note: 'A note about this groove' });

export function sheet(changes: Partial<Sheet> = {}): Sheet {
  return {
    name: 'Own Style',
    sound: 'A sound that only exists in these tests',
    tempo: [100, 140],
    forms: entries('forms'),
    rhythms: rhythms(
      'X.x. ..x. X... ...x',
      'X... x... .... ..x. | x... .... x... ..x.',
      'xx x. xx x',
      'X..x x... x..x .... | Xxx x.x x.x xxx',
      'xxxx xxxx xxxx xxxx',
      'x. x. x. x.',
      '.x x. .x x.',
      'Xxx x.x ... ..x',
    ),
    pitches: entries('pitches'),
    textures: entries('textures'),
    drums: [
      drums('X... .... X... ....', '.... X... .... X...'),
      drums('X. .x .x ..', '.. X. .. X.'),
      drums('Xx. ..x X.. ...', '... X.. ... X..'),
    ],
    turns: entries('turns'),
    reflex: 'The cliche of this style and its replacement',
    listen: ['First Band, First Song', 'Second Band, Second Song'],
    sources: ['General knowledge for every entry'],
    ...changes,
  };
}
