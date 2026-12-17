import * as alphaTab from '@coderline/alphatab';
import { EditError } from './errors.js';

export type Score = alphaTab.model.Score;
export type MasterBar = alphaTab.model.MasterBar;
export type Track = alphaTab.model.Track;
export type Staff = alphaTab.model.Staff;
export type Bar = alphaTab.model.Bar;
export type Voice = alphaTab.model.Voice;
export type Beat = alphaTab.model.Beat;
export type Note = alphaTab.model.Note;

alphaTab.Logger.logLevel = alphaTab.LogLevel.Error;

export function loadScore(bytes: Uint8Array): Score {
  try {
    return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
  } catch (cause) {
    throw new EditError('unsupported-file', `The score could not be read: ${(cause as Error).message}`);
  }
}

export function findStaff(score: Score, track: number, staff = 1): Staff {
  const found = score.tracks[track - 1]?.staves[staff - 1];
  if (!found) {
    const tracks = score.tracks.map((t, i) => `${i + 1}: ${t.name} (${t.staves.length} staves)`);
    throw new EditError('invalid-target', `There is no track ${track}, staff ${staff}. The score has:`, tracks);
  }
  return found;
}

export function columnOf(staff: Staff): number {
  return (
    staff.track.score.tracks.slice(0, staff.track.index).reduce((sum, track) => sum + track.staves.length, 0) +
    staff.index
  );
}

export function assertBarRange(staff: Staff, from: number, to: number): void {
  const last = staff.bars.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > last) {
    throw new EditError('invalid-target', `Bars ${from}-${to} are not valid. The score has bars 1-${last}.`);
  }
}
