import { expect, test } from 'vitest';
import { graftBars } from '../src/graft.js';
import { applySplices, attribute, child, parseXml } from '../src/xml.js';

test('ignores markup inside CDATA and comments', () => {
  const source = '<a><!-- <b> --><t><![CDATA[</t><b id="9">]]></t><b id="1" /></a>';
  const root = parseXml(source);
  expect(root.children.map((c) => c.name)).toEqual(['t', 'b']);
  expect(attribute(child(root, 'b')!, 'id')).toBe('1');
});

test('rejects mismatched tags', () => {
  expect(() => parseXml('<a><b></a>')).toThrow('Unexpected </a>');
});

test('applies splices in document order', () => {
  const splices = [
    { start: 4, end: 5, text: 'E' },
    { start: 1, end: 3, text: '-' },
  ];
  expect(applySplices('abcdef', splices)).toBe('a-dEf');
});

const score = (pools: string) =>
  `<GPIF><MasterBars><MasterBar><Bars>0 1</Bars></MasterBar></MasterBars>${pools}</GPIF>`;
const donor = score(
  '<Bars><Bar id="0"><Voices>0 -1</Voices></Bar></Bars><Voices><Voice id="0"><Beats>0</Beats></Voice></Voices>' +
    '<Beats><Beat id="0"><Rhythm ref="0" /><Notes>0</Notes></Beat></Beats><Notes><Note id="0"><Tie /></Note></Notes>' +
    '<Rhythms><Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm></Rhythms>',
);

test('fills pools that were empty in the target', () => {
  const target = score(
    '<Bars><Bar id="0"><Voices>-1 -1</Voices></Bar><Bar id="1"><Voices>-1 -1</Voices></Bar></Bars>' +
      '<Voices/><Beats/><Notes/><Rhythms/>',
  );
  const result = graftBars(target, donor, [{ masterBar: 0, column: 1, donorMasterBar: 0 }]);
  expect(result).toContain('<Bar id="0"><Voices>-1 -1</Voices></Bar><Bar id="1"><Voices>0 -1</Voices></Bar>');
  expect(result).toContain('<Notes>\n<Note id="0"><Tie /></Note>\n</Notes>');
});

test('a replaced bar no longer repeats the bar before it', () => {
  const target = score(
    '<Bars><Bar id="0"><Voices>-1 -1</Voices><SimileMark>Simple</SimileMark></Bar><Bar id="1"><Voices>-1 -1</Voices><SimileMark>Simple</SimileMark></Bar></Bars>' +
      '<Voices/><Beats/><Notes/><Rhythms/>',
  );
  const result = graftBars(target, donor, [{ masterBar: 0, column: 0, donorMasterBar: 0 }]);
  expect(result).toContain('<Bar id="0"><Voices>0 -1</Voices></Bar>');
  expect(result).toContain('<Bar id="1"><Voices>-1 -1</Voices><SimileMark>Simple</SimileMark></Bar>');
});
