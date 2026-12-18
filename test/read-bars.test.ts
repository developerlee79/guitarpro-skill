import { expect, test } from 'vitest';
import { EditError, readBars } from '../src/index.js';
import { NOTATION, buildSong } from './fixture.js';

const song = buildSong();

test('reads the requested bars with their time signature', () => {
  expect(readBars(song, { track: 1, from: 5, to: 6 })).toEqual([
    { bar: 5, timeSignature: '4/4', voices: ['3.5{t}.4{dy mf} 0.6.4 0.6.4 0.6.4'] },
    { bar: 6, timeSignature: '3/4', voices: ['0.6.4{dy mf} 0.6.4 0.6.4'] },
  ]);
});

test('reads every hit of a drum bar', () => {
  const [bar] = readBars(song, { track: 3, from: 2, to: 2 });
  expect(bar!.voices[0]!.match(/"[^"]+"/g)).toHaveLength(4);
});

test('emoji in names do not shift the notes', () => {
  const guitar = String.fromCodePoint(0x1f3b8);
  const decorated = buildSong(NOTATION.replace('"Fixture"', `"${guitar} ${guitar}"`));
  const range = { track: 1, from: 3, to: 3 };
  expect(readBars(decorated, range)).toEqual(readBars(song, range));
});

test.each([
  ['a missing track', { track: 9, from: 1, to: 1 }],
  ['a bar past the end', { track: 1, from: 7, to: 8 }],
  ['a reversed range', { track: 1, from: 3, to: 2 }],
])('rejects %s', (_, range) => {
  expect(() => readBars(song, range)).toThrow(EditError);
});
