import * as alphaTab from '@coderline/alphatab';
import { writeVoice } from './notation.js';
import type { Staff } from './score.js';

const ANY_DRUM_BAR = '\\track \\instrument percussion \\staff {score} \\articulation defaults "Kick (hit)".1';

export function listDrumSounds(staff: Staff): string[] {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(ANY_DRUM_BAR, new alphaTab.Settings());
  const track = importer.readScore().tracks[0]!;
  const bar = track.staves[0]!.bars[0]!;
  const voice = bar.voices[0]!;
  const note = voice.beats[0]!.notes[0]!;
  track.percussionArticulations = staff.track.percussionArticulations;
  const names = track.percussionArticulations.flatMap((_, i) => {
    note.percussionArticulation = i;
    return /"([^"]+)"/.exec(writeVoice(bar, voice))?.[1] ?? [];
  });
  return [...new Set(names)];
}
