import { describe, expect, test } from 'vitest';
import {
  dealDirections,
  describeDirection,
  readCode,
  rhythmOfDirection,
  settingAt,
  writeCode,
  type Direction,
} from '../src/directions.js';
import { EditError } from '../src/errors.js';
import { atDoubleSpeed, atHalfSpeed, readGrid } from '../src/grid.js';
import { loadScore } from '../src/score.js';
import type { Style } from '../src/style-sheet.js';
import { exportNotation } from './fixture.js';

const PARTS = ['forms', 'rhythms', 'pitches', 'textures', 'drums', 'turns'] as const;
const FOUR_FOUR = 3840;
const SEVEN_EIGHT = 3360;
const SETTING = { tempo: 120, barLength: FOUR_FOUR };
const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);

const numbered = (text: string, count = 4) => Array.from({ length: count }, (_, i) => `${text} ${i + 1}`);
const rhythm = (grid: string) => ({ grid, note: `rhythm ${grid}` });
const drums = (kick: string, snare: string) => ({ kick, snare, note: `drums ${kick}` });

function style(id: string, changes: Partial<Style> = {}): Style {
  return {
    id,
    path: `/styles/${id}.style.json`,
    name: `Name of ${id}`,
    sound: `sound of ${id}`,
    tempo: [100, 140],
    forms: numbered('form'),
    rhythms: ['X... x... x... x...', 'X.x. x.x. x.x. x.x.', 'Xx x. xx .x', 'Xxx x.x xxx x..'].map(rhythm),
    pitches: numbered('pitch'),
    textures: numbered('texture'),
    drums: [
      drums('X... .... X... ....', '.... X... .... X...'),
      drums('X..x .... X.x. ....', '.... .... X... ....'),
      drums('X. .x .x ..', '.. X. .. X.'),
      drums('Xx. ..x X.. ...', '... X.. ... X..'),
    ],
    turns: numbered('turn'),
    reflex: `reflex of ${id}`,
    listen: ['a record'],
    sources: ['a page'],
    ...changes,
  };
}

function seeded(seed: number): () => number {
  let state = seed * 7919;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

const styleIds = (directions: readonly Direction[]) => directions.map((direction) => direction.style.id);

describe('rhythm grid', () => {
  test.each([
    ['sixteenths', 'X..x .... X... ....', [{ length: 3840, hits: [0, 720, 1920] }]],
    ['eighths', 'x. .x .. xx', [{ length: 3840, hits: [0, 1440, 2880, 3360] }]],
    ['eighth triplets', 'Xxx x.x ... ..x', [{ length: 3840, hits: [0, 320, 640, 960, 1600, 3520] }]],
    ['a 7/8 bar of eighths', 'xx xx xx x', [{ length: 3360, hits: [0, 480, 960, 1440, 1920, 2400, 2880] }]],
    ['a 7/8 bar of sixteenths', 'X... .... .... .x', [{ length: 3360, hits: [0, 3120] }]],
    ['a 5/4 bar', 'x. .. .. .. .x', [{ length: 4800, hits: [0, 4320] }]],
    ['a bar without hits', '.... .... .... ....', [{ length: 3840, hits: [] }]],
    [
      'bars with their own step sizes',
      'X... .... .... ...x | .xx ... ... ... | xx x',
      [
        { length: 3840, hits: [0, 3600] },
        { length: 3840, hits: [320, 640] },
        { length: 1440, hits: [0, 480, 960] },
      ],
    ],
  ])('reads %s', (_, grid, bars) => {
    expect(readGrid(grid)).toEqual(bars);
  });
});

describe('a grid at half speed', () => {
  test.each([
    ['sixteenths', 'X.x. ..x. X... ...x', 3840, [[0, 960, 2880], [0, 3360]]],
    ['quarters', 'x x . x', 3840, [[0, 1920], [1920]]],
    ['triplets', 'Xxx x.x ... ..x', 3840, [[0, 640, 1280, 1920, 3200], [3200]]],
    ['7/8 in eighths', 'xx xx xx x', 3360, [[0, 960, 1920, 2880], [480, 1440, 2400]]],
    ['7/8 in sixteenths', 'X... .x.. .... .x', 3360, [[0, 2400], [2880]]],
    ['bars with other step sizes', 'X... .... ..x. .... | Xxx ... ... ...', 3840, [[0], [960], [0, 640, 1280], []]],
  ])('spreads every bar of %s over two', (_, grid, length, hits) => {
    expect(readGrid(atHalfSpeed(grid))).toEqual(hits.map((bar) => ({ length, hits: bar })));
  });
});

describe('a grid at double speed', () => {
  test.each([
    ['two bars in one', 'X... x... .... ..x. | x... .... x... ....', 3840, [[0, 480, 1680, 1920, 2880]]],
    ['a single bar twice', 'X.x. .... x... ....', 3840, [[0, 240, 960, 1920, 2160, 2880]]],
    ['three bars twice', 'x. .. .. .. | .. x. .. .. | .. .. .. x.', 3840, [[0, 2400], [1440, 1920], [480, 3360]]],
    ['a 7/8 bar twice', 'x. xx .. x', 3360, [[0, 480, 720, 1440, 1680, 2160, 2400, 3120]]],
    ['two 7/8 bars in one', 'xx .. .. . | .x .. .. x', 3360, [[0, 240, 1920, 3120]]],
    ['bars with other step sizes in one', 'xxxx .... .... .... | xxx ... ... ...', 3840, [[0, 120, 240, 360, 1920, 2080, 2240]]],
  ])('plays %s', (_, grid, length, hits) => {
    expect(readGrid(atDoubleSpeed(grid))).toEqual(hits.map((bar) => ({ length, hits: bar })));
  });
});

describe('dealing', () => {
  const four = ['alpha', 'beta', 'gamma', 'delta'].map((id) => style(id));

  test.each([2, 3, 4])('%i directions come from as many styles', (count) => {
    for (const seed of SEEDS) {
      const dealt = styleIds(dealDirections(four, count, SETTING, seeded(seed)));
      expect(dealt).toHaveLength(count);
      expect(new Set(dealt).size).toBe(count);
    }
  });

  test('directions of one style differ in every part', () => {
    for (const seed of SEEDS) {
      const dealt = dealDirections([style('alpha')], 4, SETTING, seeded(seed));
      for (const part of PARTS) expect(new Set(dealt.map(({ choice }) => choice[part])).size, part).toBe(4);
    }
  });

  test('directions of one style still differ when only some bars fit the song', () => {
    const mixed = style('alpha', {
      rhythms: ['xx xx xx x', 'X... x... x... x...', 'x. x. x. x', 'xx xx xx'].map(rhythm),
      drums: [drums('x. x. x. x', '.. .. x. .'), drums('x. .. x. ..', '.. x. .. x.'), drums('x. .. ..', '.. x. ..')],
    });
    for (const seed of SEEDS) {
      const dealt = dealDirections([mixed], 3, SETTING, seeded(seed));
      for (const part of PARTS) expect(new Set(dealt.map(({ choice }) => choice[part])).size, part).toBe(3);
    }
  });

  test.each([
    ['too few styles', [style('alpha'), style('beta')]],
    [
      'too few entries',
      [
        style('alpha', {
          forms: ['form'],
          rhythms: [rhythm('x. x. x. x.')],
          pitches: ['pitch'],
          textures: ['texture'],
          drums: [drums('x. .. x. ..', '.. x. .. x.')],
          turns: ['turn'],
        }),
      ],
    ],
  ])('the count is kept with %s', (_, styles) => {
    expect(dealDirections(styles, 4, SETTING, seeded(1))).toHaveLength(4);
  });

  test.each([
    ['the tempo', 120, [110, 130]],
    ['the tempo as the lower end', 120, [120, 130]],
    ['the tempo as the upper end', 120, [110, 120]],
    ['half the tempo', 180, [80, 100]],
    ['twice the tempo', 75, [140, 160]],
  ] as const)('styles whose range contains %s come first', (_, tempo, range) => {
    const styles = [style('far', { tempo: [300, 320] }), style('fits', { tempo: [...range] }), style('farther', { tempo: [20, 25] })];
    for (const seed of SEEDS) {
      const dealt = styleIds(dealDirections(styles, 3, { ...SETTING, tempo }, seeded(seed)));
      expect(dealt[0]).toBe('fits');
      expect([...dealt].sort()).toEqual(['far', 'farther', 'fits']);
    }
  });

  test.each([
    ['7/8', SEVEN_EIGHT, 'xx xx xx x'],
    ['two bars of 4/4', FOUR_FOUR, 'X... x... x... x... | x... .... x... ....'],
  ])('rhythms and drums in %s come first in such a song', (_, barLength, fitting) => {
    const others = ['xx xx xx', 'xx xx xx xx xx', 'x. x. x.'];
    const mixed = style('alpha', {
      rhythms: [...others, fitting].map(rhythm),
      drums: [...others, fitting].map((grid) => drums(grid, grid)),
    });
    for (const seed of SEEDS) {
      const [first] = dealDirections([mixed], 1, { tempo: 120, barLength }, seeded(seed));
      expect(mixed.rhythms[first!.choice.rhythms]!.grid).toBe(fitting);
      expect(mixed.drums[first!.choice.drums]!.kick).toBe(fitting);
    }
  });

  const STRAIGHT = ['X... x... x... x...', 'x. x. x. x.', 'xx x. xx x.', 'X.x. x.xx x... x...'];
  const TRIPLET = ['Xxx x.x xxx x..', 'x.x x.x x.x x.x', 'X.x.x. x..... X.x.x. x.....', 'x.. x.. xxx x..'];
  const SHORT_TRIPLET = 'x.. x.x x..';

  test.each([
    ['both feels in rhythms and drums', [...STRAIGHT.slice(0, 2), ...TRIPLET.slice(1, 3)], [...TRIPLET.slice(0, 2), ...STRAIGHT.slice(2)]],
    ['a single triplet groove for all triplet rhythms', TRIPLET, [...STRAIGHT.slice(1), TRIPLET[1]!]],
    ['a single straight groove for all straight rhythms', STRAIGHT, [...TRIPLET.slice(1), STRAIGHT[1]!]],
    ['triplet drums only in another bar length', TRIPLET, [...STRAIGHT.slice(1), SHORT_TRIPLET]],
  ])('drums have the feel of the rhythm with %s', (_, rhythms, grooves) => {
    const mixed = style('alpha', { rhythms: rhythms.map(rhythm), drums: grooves.map((grid) => drums(grid, grid)) });
    const inTriplets = (grid: string) => grid.split(' ')[0]!.length % 3 === 0;
    for (const seed of SEEDS) {
      for (const { choice } of dealDirections([mixed], 4, SETTING, seeded(seed))) {
        const { grid } = mixed.rhythms[choice.rhythms]!;
        const { kick } = mixed.drums[choice.drums]!;
        expect(inTriplets(kick), `${grid} with ${kick}`).toBe(inTriplets(grid));
      }
    }
  });

  test('triplet rhythms are still dealt when the style has only straight drums', () => {
    const mixed = style('alpha', { rhythms: TRIPLET.map(rhythm), drums: STRAIGHT.map((grid) => drums(grid, grid)) });
    expect(dealDirections([mixed], 4, SETTING, seeded(1))).toHaveLength(4);
  });

  test('other random numbers lead to other directions', () => {
    const dealt = SEEDS.map((seed) => dealDirections(four, 2, SETTING, seeded(seed)).map(writeCode).join());
    expect(new Set(dealt).size).toBeGreaterThan(SEEDS.length / 2);
  });

  test.each([0, 1 - Number.EPSILON])('the random number %d leads to usable directions', (number) => {
    const dealt = dealDirections(four, 4, SETTING, () => number);
    expect(dealt.map((direction) => readCode(four, writeCode(direction)))).toEqual(dealt);
  });
});

describe('codes', () => {
  const many = style('alpha', {
    forms: numbered('form', 12),
    rhythms: Array.from({ length: 12 }, () => rhythm('x. x. x. x.')),
    pitches: numbered('pitch', 12),
    textures: numbered('texture', 12),
    drums: Array.from({ length: 12 }, () => drums('x. .. x. ..', '.. x. .. x.')),
    turns: numbered('turn', 12),
  });
  const styles = [many, style('post-rock'), style('y2k-3'), style('한국-펑크')];

  test.each(styles.map((entry) => [entry.id, entry] as const))('of %s lead back to their directions', (_, entry) => {
    const dealt = dealDirections([entry], entry.forms.length, SETTING, seeded(3));
    expect(dealt.map((direction) => readCode(styles, writeCode(direction)))).toEqual(dealt);
  });

  test.each([
    ['code', 'NFC', 'NFD'],
    ['sheet', 'NFD', 'NFC'],
  ])('lead back with a decomposed name of the %s', (_, ofSheet, ofCode) => {
    const entry = style('한국-펑크'.normalize(ofSheet));
    const [direction] = dealDirections([entry], 1, SETTING, seeded(1));
    expect(readCode([entry], writeCode(direction!).normalize(ofCode))).toEqual(direction);
  });

  const code = writeCode(dealDirections([many], 1, SETTING, seeded(1))[0]!);
  const [, start, separator] = /^(.*)(\D)\d+$/.exec(code)!;

  test.each([
    ['an unknown style', code.replace('alpha', 'nobody')],
    ['no style', code.replace('alpha', '')],
    ['a missing number', start!],
    ['an extra number', `${code}${separator}1`],
    ['a number out of range', `${start}${separator}13`],
    ['a zero', `${start}${separator}0`],
    ['text in place of a number', `${start}${separator}x`],
    ['text after the numbers', `${code}x`],
    ['only a style', 'alpha'],
    ['a leading zero', `${start}${separator}01`],
    ['a plus sign', `${start}${separator}+1`],
    ['a space in front', ` ${code}`],
    ['a line break behind', `${code}\n`],
    ['capital letters', code.toUpperCase()],
    ['the name of the style', code.replace('alpha', 'Name of alpha')],
    ['plain text', 'something heavy'],
    ['nothing', ''],
  ])('with %s are refused', (_, wrong) => {
    expect(() => readCode(styles, wrong)).toThrow(EditError);
  });
});

describe('text', () => {
  const [direction] = dealDirections([style('alpha')], 1, SETTING, seeded(2));
  const text = describeDirection(direction!, SETTING);

  test('contains the code, the grids and the chosen text of every part', () => {
    const { style: from, choice } = direction!;
    const groove = from.drums[choice.drums]!;
    const chosen = from.rhythms[choice.rhythms]!;
    const expected = [
      writeCode(direction!),
      chosen.grid,
      chosen.note,
      groove.kick,
      groove.snare,
      groove.note,
      from.forms[choice.forms]!,
      from.pitches[choice.pitches]!,
      from.textures[choice.textures]!,
      from.turns[choice.turns]!,
    ];
    for (const part of expected) expect(text).toContain(part);
  });

  test.each([
    ['half', 'faster', 240],
    ['double', 'slower', 60],
  ])('says that the beat is felt at %s speed in a %s song', (speed, _, tempo) => {
    expect(describeDirection(direction!, { ...SETTING, tempo })).toMatch(new RegExp(`${speed}[ -]speed`, 'i'));
  });

  test.each([
    ['faster', 240],
    ['slower', 60],
  ])('says that the song is %s than the style', (comparison, tempo) => {
    expect(describeDirection(direction!, { ...SETTING, tempo })).toMatch(new RegExp(comparison, 'i'));
  });

  test('says nothing about speed when the tempo fits', () => {
    expect(text).not.toMatch(/faster|slower|(half|double)[ -]speed/i);
  });

  test('says when the bars of the rhythm are not as long as those of the song', () => {
    const lines = text.split('\n');
    const added = describeDirection(direction!, { ...SETTING, barLength: SEVEN_EIGHT })
      .split('\n')
      .filter((line) => !lines.includes(line));
    expect(added.join('\n')).toMatch(/\bbars?\b/i);
  });
});

describe('the rhythm of a direction in a song', () => {
  const groove = drums('X... .... ..x. ....', '.... X... .... X...');
  const [direction] = dealDirections([style('alpha', { rhythms: [rhythm('X.x. ..x. X... ...x')], drums: [groove] })], 1, SETTING);
  const once = { length: FOUR_FOUR, hits: [0, 480, 1440, 1920, 3600] };
  const half = [{ length: FOUR_FOUR, hits: [0, 960, 2880] }, { length: FOUR_FOUR, hits: [0, 3360] }];
  const double = [{ length: FOUR_FOUR, hits: [0, 240, 720, 960, 1800, 1920, 2160, 2640, 2880, 3720] }];

  test.each([
    ['as written when the tempo fits', 120, [once]],
    ['at half speed when half the tempo fits', 240, half],
    ['at double speed when twice the tempo fits', 60, double],
    ['as written when no speed fits', 170, [once]],
  ])('is %s', (_, tempo, bars) => {
    expect(readGrid(rhythmOfDirection(direction!, { ...SETTING, tempo }))).toEqual(bars);
  });

  test.each([
    ['as written just above the range', 150, [100, 140], once.hits],
    ['at half speed just below the range', 160, [84, 130], half[0]!.hits],
    ['at double speed just above the range', 76, [100, 140], double[0]!.hits],
    ['at half speed inside the range before as written just above it', 148, [70, 140], half[0]!.hits],
  ] as const)('is %s', (_, tempo, range, first) => {
    const other = { ...direction!, style: { ...direction!.style, tempo: [...range] as [number, number] } };
    expect(readGrid(rhythmOfDirection(other, { ...SETTING, tempo }))[0]!.hits).toEqual(first);
  });

  test.each([
    ['not typical when no speed fits', 170, true],
    ['nothing of the kind just above the range', 150, false],
  ])('is described as %s', (_, tempo, untypical) => {
    expect(/typical/i.test(describeDirection(direction!, { ...SETTING, tempo }))).toBe(untypical);
  });

  test.each([
    ['as written', 120, (grid: string) => grid],
    ['at half speed', 240, atHalfSpeed],
    ['at double speed', 60, atDoubleSpeed],
    ['as written without a speed that fits', 170, (grid: string) => grid],
  ])('is described with kick and snare %s', (_, tempo, convert) => {
    const text = describeDirection(direction!, { ...SETTING, tempo });
    expect(text).toContain(rhythmOfDirection(direction!, { ...SETTING, tempo }));
    expect(text).toContain(`kick ${convert(groove.kick)}`);
    expect(text).toContain(`snare ${convert(groove.snare)}`);
  });
});

describe('the setting at a bar', () => {
  const score = loadScore(
    exportNotation(`\\track "G" \\staff {tabs} \\tempo 120 \\ts (4 4) \\ac 0.6.4 | 0.6.1 | 0.6.2 0.6.2{tempo 90} | 0.6.1 |
      \\tempo 200 \\ts (7 8) 0.6.2{d} 0.6.8 | 0.6.2{d} 0.6.8`),
  );

  test.each([
    ['a pickup bar has the length of its time signature', 1, { tempo: 120, barLength: FOUR_FOUR }],
    ['before any change', 2, { tempo: 120, barLength: FOUR_FOUR }],
    ['a change inside the bar holds at its end', 3, { tempo: 90, barLength: FOUR_FOUR }],
    ['after a change', 4, { tempo: 90, barLength: FOUR_FOUR }],
    ['at a change of both', 5, { tempo: 200, barLength: SEVEN_EIGHT }],
    ['after a change of both', 6, { tempo: 200, barLength: SEVEN_EIGHT }],
  ])('%s', (_, bar, setting) => {
    expect(settingAt(score, bar)).toEqual(setting);
  });
});
