import { unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { openArchive, saveArchive } from '../src/container.js';
import { EditError, readBars, replaceBars } from '../src/index.js';
import { AUDIO, NOTATION, buildSong, changedCells, exportNotation } from './fixture.js';

const song = buildSong();
const GUITAR = 1;
const BASS = 2;
const DRUMS = 3;

function failure(run: () => unknown): EditError {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error;
    throw error;
  }
  throw new Error('Expected an EditError');
}

function read(bytes: Uint8Array, track: number, bar: number): string {
  return readBars(bytes, { track, from: bar, to: bar })[0]!.voices[0]!;
}

describe('what stays untouched', () => {
  const edits = [
    { track: GUITAR, from: 2, bars: [':8 (0.6 0.5 0.4) 0.6{pm} r 0.6{pm} (1.6 1.5 1.4) r x.6 x.6'] },
    { track: BASS, from: 2, bars: [':8 0.4 0.4 r 0.4 1.4 r 0.4 0.4'] },
    { track: DRUMS, from: 2, bars: [':8 ("Kick (hit)" "Crash high (hit)") "Kick (hit)" r "Kick (hit)" "Snare (hit)" r r r'] },
  ];
  const { bytes } = replaceBars(song, edits);

  test('changes only the requested bars on guitar, bass and drums', () => {
    expect(changedCells(song, bytes)).toEqual([
      'track 1 staff 1 bar 2',
      'track 2 staff 1 bar 2',
      'track 3 staff 1 bar 2',
    ]);
  });

  test('keeps every other archive entry byte for byte', () => {
    const { 'Content/score.gpif': _before, ...before } = unzipSync(song);
    const { 'Content/score.gpif': _after, ...after } = unzipSync(bytes);
    expect(after).toEqual(before);
    expect(after['Content/Assets/backing.mp3']).toEqual(AUDIO);
  });

  test('keeps the effect chain', () => {
    expect(openArchive(bytes).gpif).toContain('<Effect id="A05_DistorsionFuzz"><Parameters>0.8 0.5</Parameters></Effect>');
  });

  test('keeps a bar that shared its notes with the replaced bar', () => {
    expect(read(song, GUITAR, 1)).toBe(read(song, GUITAR, 2));
    expect(read(bytes, GUITAR, 1)).toBe(read(song, GUITAR, 1));
  });

  test('does not modify the input', () => {
    const input = buildSong();
    const copy = input.slice();
    replaceBars(input, edits);
    expect(input).toEqual(copy);
  });
});

describe('what is written', () => {
  test('reading bars and writing them back changes nothing', () => {
    for (const track of [GUITAR, BASS, DRUMS]) {
      const bars = readBars(song, { track, from: 1, to: 7 }).map((b) => b.voices);
      expect(changedCells(song, replaceBars(song, [{ track, from: 1, bars }]).bytes)).toEqual([]);
    }
  });

  test('new notes continue with the dynamics of the bar before them', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 2, bars: ['0.6.1'] }]);
    expect(read(bytes, GUITAR, 2)).toBe('0.6.1{dy mf}');
  });

  test('new notes in the first bar continue with the dynamics that were there', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 1, bars: ['0.6.1'] }]);
    expect(read(bytes, GUITAR, 1)).toBe('0.6.1{dy mf}');
  });

  test('the last bar can be replaced', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 7, bars: ['3.6.1'] }]);
    expect(changedCells(song, bytes)).toEqual(['track 1 staff 1 bar 7']);
  });

  test('an empty entry makes a silent bar', () => {
    const { bytes } = replaceBars(song, [{ track: BASS, from: 2, bars: [''] }]);
    expect(read(bytes, BASS, 2)).toBe('');
    expect(changedCells(song, bytes)).toEqual(['track 2 staff 1 bar 2']);
  });

  test('a second voice is added next to the first', () => {
    const voices = [':2 0.6 0.6', ':4 r 5.4 r 5.4'];
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 2, bars: [voices] }]);
    expect(readBars(bytes, { track: GUITAR, from: 2, to: 2 })[0]!.voices).toHaveLength(2);
    expect(changedCells(song, bytes)).toEqual(['track 1 staff 1 bar 2']);
  });

  test('accidentals follow the key signature of the replaced bar', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 2, bars: ['1.6.1'] }]);
    const added = openArchive(bytes).gpif.slice(openArchive(song).gpif.lastIndexOf('</Note>'));
    expect(added).toMatch(/<Step>D<\/Step>\s*<Accidental>b<\/Accidental>/);
  });

  test('written pitches follow the transposition already used on the track', () => {
    const archive = openArchive(song);
    const transposed = saveArchive({
      ...archive,
      gpif: archive.gpif.replace(
        /(name="TransposedPitch">\s*<Pitch>\s*<Step>)C(<\/Step>\s*<Accidental><\/Accidental>\s*<Octave>4)/g,
        '$1D$2',
      ),
    });
    const { bytes } = replaceBars(transposed, [{ track: GUITAR, from: 2, bars: ['2.6.1'] }]);
    const added = openArchive(bytes).gpif.split('<Note ').at(-1);
    expect(added).toMatch(/name="TransposedPitch">\s*<Pitch>\s*<Step>E</);
  });

  test('an ottava mark does not move the written pitch', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 2, bars: ['0.6.1{ot 8va}'] }]);
    const added = openArchive(bytes).gpif.split('<Note ').at(-1);
    expect(added).toMatch(/name="TransposedPitch">\s*<Pitch>\s*<Step>C<\/Step>\s*<Accidental><\/Accidental>\s*<Octave>4</);
  });

  test('drum sounds keep their meaning whatever order they are used in', () => {
    const { bytes } = replaceBars(song, [{ track: DRUMS, from: 5, bars: [':2 "Crash high (hit)" "Kick (hit)"'] }]);
    expect(read(bytes, DRUMS, 5)).toMatch(/^"Crash high \(hit\).*"Kick \(hit\)/);
  });

  test('harmonics are marked the way Guitar Pro marks them', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 2, bars: ['5.6{ph 12}.1'] }]);
    const added = openArchive(bytes).gpif.split('<Note ').at(-1);
    expect(added).toMatch(/<Property name="Harmonic">\s*<Enable ?\/>/);
    expect(added).toMatch(/<Property name="Midi">\s*<Number>41</);
  });

  test('tuplets that do not divide evenly are accepted', () => {
    const { bytes } = replaceBars(song, [{ track: GUITAR, from: 2, bars: [':8{tu 7} 0.6 0.6 0.6 0.6 0.6 0.6 0.6 :2 0.6'] }]);
    expect(changedCells(song, bytes)).toEqual(['track 1 staff 1 bar 2']);
  });
});

describe('connections to neighbouring bars', () => {
  test('rejects an edit that cuts a slide from the bar before', () => {
    const error = failure(() => replaceBars(song, [{ track: GUITAR, from: 4, bars: [':4 0.5 0.6 0.6 3.5'] }]));
    expect(error.code).toBe('broken-links');
    expect(error.problems).toEqual(['Track 1, bar 3, beat 4, string 6: loses its slide to the next note']);
  });

  test('accepts the edit when the first note still catches the slide', () => {
    const { linkChanges } = replaceBars(song, [{ track: GUITAR, from: 4, bars: [':4 8.6 0.6 0.6 3.5'] }]);
    expect(linkChanges).toEqual([]);
  });

  test('rejects an edit that removes the start of a tie into the bar after', () => {
    const error = failure(() => replaceBars(song, [{ track: GUITAR, from: 4, bars: [':4 7.6 0.6 0.6 0.6'] }]));
    expect(error.problems).toEqual(['Track 1, bar 5, beat 1, string 5: loses its tie from the previous note']);
  });

  test.each([
    ['another fret', ':4 7.6 0.6 0.6 5.5'],
    ['a note that has already ended', ':4 7.6 0.6 3.5 r'],
  ])('rejects an edit that would tie the bar after to %s', (_, bar) => {
    const error = failure(() => replaceBars(song, [{ track: GUITAR, from: 4, bars: [bar] }]));
    expect(error.problems).toEqual(['Track 1, bar 5, beat 1, string 5: loses its tie from the previous note']);
  });

  test('rejects a tie from a note that was not tied before', () => {
    const error = failure(() => replaceBars(song, [{ track: GUITAR, from: 2, bars: [':4 3.6{t} 0.6 0.6 0.6'] }]));
    expect(error.problems).toEqual(['Track 1, bar 1, beat 8, string 6: would need a new tie to the next note']);
  });

  test('lets go of a slide that started inside the replaced bar', () => {
    const { linkChanges } = replaceBars(song, [{ track: GUITAR, from: 3, bars: [':4 0.6 0.6 0.6 5.6'] }]);
    expect(linkChanges).toEqual([]);
  });

  test('rejects an edit that removes the start of a hammer-on into the bar after', () => {
    const hammered = buildSong('\\track "Guitar" \\staff {tabs} \\ts (4 4) :2 0.6 5.5{h} | 7.5.1 | 0.6.1');
    const error = failure(() => replaceBars(hammered, [{ track: 1, from: 1, bars: ['0.6.1'] }]));
    expect(error.problems).toEqual([
      'Track 1, bar 2, beat 1, string 5: loses its hammer-on or pull-off from the previous note',
    ]);
  });

  test('can write back a tie that reaches across a silent bar', () => {
    const spaced = buildSong('\\track "Guitar" \\staff {tabs} \\ts (4 4) 5.6.1 | r.1 | 5.6{t}.1 | 0.6.1');
    const bars = readBars(spaced, { track: 1, from: 3, to: 3 }).map((b) => b.voices);
    expect(changedCells(spaced, replaceBars(spaced, [{ track: 1, from: 3, bars }]).bytes)).toEqual([]);
  });

  test('notices a tie that reaches across a silent bar', () => {
    const spaced = buildSong('\\track "Guitar" \\staff {tabs} \\ts (4 4) 5.6.1 | r.1 | 5.6{t}.1 | 0.6.1');
    const error = failure(() => replaceBars(spaced, [{ track: 1, from: 1, bars: ['3.5.1'] }]));
    expect(error.problems).toEqual(['Track 1, bar 3, beat 1, string 6: loses its tie from the previous note']);
  });

  test.each([
    ['a slide', ':4 0.6 0.6 0.6 5.4{sl}', ':4 7.4 0.6 0.6 0.6', '{sl}'],
    ['a tie', ':4 0.6 0.6 0.6 5.4', ':4 5.4{t} 0.6 0.6 0.6', '5.4{t}'],
  ])('keeps %s between neighbouring bars sent as separate edits', (_, first, second, expected) => {
    const { bytes } = replaceBars(song, [
      { track: GUITAR, from: 2, bars: [second] },
      { track: GUITAR, from: 1, bars: [first] },
    ]);
    expect(`${read(bytes, GUITAR, 1)} ${read(bytes, GUITAR, 2)}`).toContain(expected);
  });

  test('accepts both sides when they are replaced together', () => {
    const bars = [':4 0.6 0.6 0.6 0.6', ':4 0.6 0.6 0.6 0.6', ':4 0.6 0.6 0.6 0.6'];
    const { linkChanges } = replaceBars(song, [{ track: GUITAR, from: 3, bars }]);
    expect(linkChanges).toEqual([]);
  });

  test('saves and reports the broken connection when asked to', () => {
    const edits = [{ track: GUITAR, from: 4, bars: [':4 0.5 0.6 0.6 3.5'] }];
    const { linkChanges } = replaceBars(song, edits, { allowBrokenLinks: true });
    expect(linkChanges).toHaveLength(1);
  });
});

describe('rejected notation', () => {
  const attempt = (bar: string, track = GUITAR, from = 2) =>
    failure(() => replaceBars(song, [{ track, from, bars: [bar] }]));

  test.each([
    [':4 0.6 0.6 0.6 0.6 0.6', 2, 'Track 1, bar 2: the notes last 5 quarter notes, but 4/4 needs 4'],
    [':4 0.6 0.6 0.6', 2, 'Track 1, bar 2: the notes last 3 quarter notes, but 4/4 needs 4'],
    [':4 0.6 0.6 0.6 0.6', 6, 'Track 1, bar 6: the notes last 4 quarter notes, but 3/4 needs 3'],
  ])('reports the wrong length of "%s" in bar %i', (bar, from, problem) => {
    const error = attempt(bar, GUITAR, from);
    expect(error.code).toBe('wrong-bar-length');
    expect(error.problems).toEqual([problem]);
  });

  test.each([
    [':4 -.2 0.6 0.6 0.6', 'column 4: there is no note before it to tie to'],
    [':2 5.6 7.6{t}', 'column 8: fret 7 cannot be tied to fret 5'],
    [':4 0.6 0.6 0.6 5.2{sl}', 'column 16: the slide has no next note on the same string'],
    [':4 0.6 0.6 0.6 5.2{h}', 'column 16: the hammer-on or pull-off has no next note on the same string'],
    [':1 (0.6 3.6)', 'column 9: string 6 already has a note in this beat'],
    [':1 99.6', 'column 4: fret 99 does not exist'],
    [':1 5.6{b}', 'column 4: "5.6{b}" is incomplete or cannot be used on this track'],
    [':4 0.6 0.6*9999', 'column 8: a beat can be repeated at most 256 times'],
  ])('explains what is wrong with "%s"', (bar, problem) => {
    expect(attempt(bar).problems).toEqual([`Track 1, bar 2, ${problem}`]);
  });

  test('explains that a drum track needs drum sounds', () => {
    expect(attempt(':2 "Kick (hit)" x', DRUMS).problems).toEqual([
      'Track 3, bar 2, column 17: "x" is incomplete or cannot be used on this track',
    ]);
  });

  test('rejects ties, hammer-ons and slides on drums', () => {
    expect(attempt(':2 "Kick (hit)" "Kick (hit)"{t}', DRUMS).problems).toEqual([
      'Track 3, bar 2, column 17: ties, hammer-ons and slides cannot be written on drums',
    ]);
  });

  test('rejects a comment that would swallow the next bar or voice', () => {
    const bars = [[':1 5.6 /* low part', ':1 0.4']];
    const error = failure(() => replaceBars(song, [{ track: GUITAR, from: 2, bars }]));
    expect(error.problems).toEqual(['Track 1, bar 2: a comment or text is never closed']);
  });

  test('points at the column of an unknown effect', () => {
    expect(attempt(':1 0.6{palmmute}').problems).toEqual([
      "Track 1, bar 2, column 8: Unrecognized property 'palmmute'.",
    ]);
  });

  test('points at the column of a string the track does not have', () => {
    expect(attempt(':1 0.7').problems[0]).toMatch(/^Track 1, bar 2, column \d+: Note string is out of range/);
  });

  test.each([
    ['two bars in one entry', ':1 0.6 | 0.6'],
    ['a score tag', '\\tempo 200 :1 0.6'],
    ['a tempo change on a beat', ':1 0.6{tempo 200}'],
  ])('rejects %s', (_, bar) => {
    expect(attempt(bar).code).toBe('invalid-notation');
  });

  test('rejects a drum sound the kit does not have', () => {
    const error = attempt(':1 "Cowbell low (hit)"', DRUMS);
    expect(error.code).toBe('invalid-notation');
    expect(error.problems).toEqual(['Track 3, bar 2, column 4: the drum kit has no sound "Cowbell low (hit)"']);
  });

  test('rejects a chord diagram the track does not have', () => {
    expect(attempt(':1 0.6{ch "Cm"}').problems).toEqual([
      'Track 1, bar 2, column 4: the chord "Cm" is not defined on this track',
    ]);
  });
});

describe('names and texts with emoji', () => {
  const guitar = String.fromCodePoint(0x1f3b8);
  const decorated = buildSong(
    NOTATION.replace('"Fixture"', `"${guitar} ${guitar}"`).replace('"Guitar"', `"Lead ${guitar}"`),
  );

  test('do not shift the notes that are read', () => {
    expect(read(decorated, GUITAR, 3)).toBe(read(song, GUITAR, 3));
  });

  test('can be written as text on a beat', () => {
    const { bytes } = replaceBars(decorated, [{ track: GUITAR, from: 2, bars: [`:1 0.6{txt "${guitar}"}`] }]);
    expect(read(bytes, GUITAR, 2)).toBe(`0.6.1{txt "${guitar}" dy mf}`);
  });

  test('do not shift the reported column', () => {
    const error = failure(() =>
      replaceBars(decorated, [{ track: GUITAR, from: 2, bars: [`:2 0.6{txt "${guitar}"} 0.9`] }]),
    );
    expect(error.problems[0]).toMatch(/^Track 1, bar 2, column 19: Note string is out of range/);
  });
});

describe('special bars', () => {
  test('free time bars may have any length', () => {
    const free = buildSong('\\track "Guitar" \\staff {tabs} \\ts (4 4) \\ft :4 0.6 0.6 0.6 0.6 0.6 0.6 | \\ft 0.6.1');
    const bars = [':4 3.6 3.6 3.6 3.6 3.6'];
    expect(changedCells(free, replaceBars(free, [{ track: 1, from: 1, bars }]).bytes)).toHaveLength(1);
  });

  test('a fermata stays with its bar', () => {
    const held = buildSong('\\track "Guitar" \\staff {tabs} \\ts (4 4) 0.6.1{fermata (medium 0)} | 0.6.1');
    const { bytes } = replaceBars(held, [{ track: 1, from: 1, bars: [':2 3.6 3.6'] }]);
    expect(openArchive(bytes).gpif).toContain('<Fermata');
  });
});

describe('rejected targets', () => {
  const bars = [':1 r'];

  test.each([
    ['a missing track', [{ track: 9, from: 1, bars }]],
    ['a bar past the end', [{ track: 1, from: 8, bars }]],
    ['bar zero', [{ track: 1, from: 0, bars }]],
    ['no bars', [{ track: 1, from: 1, bars: [] }]],
    ['no edits', []],
    ['overlapping edits', [{ track: 1, from: 1, bars }, { track: 1, from: 1, bars }]],
  ])('rejects %s', (_, edits) => {
    expect(failure(() => replaceBars(song, edits)).code).toBe('invalid-target');
  });

  test('explains that tracks without strings cannot be edited', () => {
    const piano = exportNotation('\\track "Piano" \\staff {score} \\tuning piano \\ts (4 4) C4.1 | C4.1');
    const gpif = openArchive(piano).gpif.replace(/<Property name="Tuning">[\s\S]*?<\/Property>/, '');
    const bytes = saveArchive({ ...openArchive(piano), gpif });
    expect(failure(() => replaceBars(bytes, [{ track: 1, from: 1, bars }])).message).toContain('has no strings');
  });

  test('explains that older formats have to be converted first', () => {
    const error = failure(() => replaceBars(new TextEncoder().encode('FICHIER GUITAR PRO v5.10'), [{ track: 1, from: 1, bars }]));
    expect(error.code).toBe('unsupported-file');
  });

  test.each([
    ['replaceBars', (bytes: Uint8Array) => replaceBars(bytes, [{ track: 1, from: 1, bars }])],
    ['readBars', (bytes: Uint8Array) => readBars(bytes, { track: 1, from: 1, to: 1 })],
  ])('%s reports a truncated file', (_, run) => {
    expect(failure(() => run(song.slice(0, song.length / 2))).code).toBe('unsupported-file');
  });
});
