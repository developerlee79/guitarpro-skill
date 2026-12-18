import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { readBars, replaceBars } from '../src/index.js';
import { loadScore } from '../src/score.js';
import { changedCells } from './fixture.js';

const directory = process.env.GP_CORPUS;
const files = directory ? readdirSync(directory).filter((file) => file.endsWith('.gp')) : [];

describe.skipIf(files.length === 0)('local songs in GP_CORPUS', () => {
  test.each(files)('%s survives reading and rewriting every track', { timeout: 120_000 }, (file) => {
    const bytes = new Uint8Array(readFileSync(join(directory!, file)));
    const score = loadScore(bytes);
    const edits = score.tracks.flatMap((track) =>
      track.staves.map((staff) => {
        const range = { track: track.index + 1, staff: staff.index + 1, from: 1 };
        const bars = readBars(bytes, { ...range, to: score.masterBars.length }).map((bar) => bar.voices);
        return { ...range, bars };
      }),
    );
    const { bytes: result, linkChanges } = replaceBars(bytes, edits);
    expect(linkChanges).toEqual([]);
    expect(changedCells(bytes, result)).toEqual([]);
  });
});
