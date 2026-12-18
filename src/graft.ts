import { EditError } from './errors.js';
import { groupBy } from './group-by.js';
import { type Splice, type XmlElement, applySplices, attribute, child, parseXml, requiredChild } from './xml.js';

const POOLS = ['Voice', 'Beat', 'Note', 'Rhythm'] as const;
type PoolName = (typeof POOLS)[number];

const NO_VOICE = '-1';

export interface Placement {
  readonly masterBar: number;
  readonly column: number;
  readonly donorMasterBar: number;
}

interface Document {
  readonly source: string;
  readonly root: XmlElement;
  readonly barIds: readonly (readonly string[])[];
}

function open(source: string): Document {
  const root = parseXml(source);
  const barIds = requiredChild(root, 'MasterBars')
    .children.filter((c) => c.name === 'MasterBar')
    .map((masterBar) => ids(source, requiredChild(masterBar, 'Bars')));
  return { source, root, barIds };
}

function text(source: string, element: XmlElement): string {
  return source.slice(element.contentStart, element.contentEnd);
}

function ids(source: string, element: XmlElement): string[] {
  return text(source, element).trim().split(/\s+/).filter(Boolean);
}

function pool(document: Document, name: PoolName | 'Bar'): Map<string, XmlElement> {
  return new Map(requiredChild(document.root, `${name}s`).children.map((e) => [attribute(e, 'id')!, e]));
}

export function graftBars(targetSource: string, donorSource: string, placements: readonly Placement[]): string {
  const target = open(targetSource);
  const donor = open(donorSource);
  const targetBars = pool(target, 'Bar');
  const donorBars = pool(donor, 'Bar');
  const donorPools = Object.fromEntries(POOLS.map((name) => [name, pool(donor, name)])) as Record<
    PoolName,
    Map<string, XmlElement>
  >;
  const nextId = Object.fromEntries(
    POOLS.map((name) => [name, 1 + [...pool(target, name).keys()].reduce((max, id) => Math.max(max, Number(id)), -1)]),
  ) as Record<PoolName, number>;
  const added: Record<PoolName, string[]> = { Voice: [], Beat: [], Note: [], Rhythm: [] };
  const copied = new Map<string, string>();

  const copy = (name: PoolName, donorId: string): string => {
    const key = `${name}:${donorId}`;
    const known = copied.get(key);
    if (known) return known;
    const element = donorPools[name].get(donorId);
    if (!element) throw new Error(`New notation refers to missing ${name} ${donorId}`);
    const id = String(nextId[name]++);
    copied.set(key, id);
    added[name].push(
      applySplices(donorSource, [
        { start: 0, end: element.start, text: '' },
        attributeSplice(donorSource, element, 'id', id),
        ...referenceSplices(name, element),
        { start: element.end, end: donorSource.length, text: '' },
      ]),
    );
    return id;
  };

  const referenceSplices = (name: PoolName, element: XmlElement): Splice[] => {
    if (name === 'Voice') return idListSplice(element, 'Beats', 'Beat');
    if (name !== 'Beat') return [];
    const rhythm = requiredChild(element, 'Rhythm');
    return [
      ...idListSplice(element, 'Notes', 'Note'),
      attributeSplice(donorSource, rhythm, 'ref', copy('Rhythm', attribute(rhythm, 'ref')!)),
    ];
  };

  const idListSplice = (element: XmlElement, listName: string, itemPool: PoolName): Splice[] => {
    const list = child(element, listName);
    if (!list) return [];
    const copiedIds = ids(donorSource, list).map((id) => copy(itemPool, id));
    return [{ start: list.contentStart, end: list.contentEnd, text: copiedIds.join(' ') }];
  };

  const usage = groupBy(target.barIds.flat(), (id) => id);
  const barSplices = placements.flatMap(({ masterBar, column, donorMasterBar }): Splice[] => {
    const targetId = target.barIds[masterBar]?.[column];
    const targetBar = targetId === undefined ? undefined : targetBars.get(targetId);
    const donorBar = donorBars.get(donor.barIds[donorMasterBar]?.[0] ?? '');
    if (!targetBar || !donorBar) throw new Error(`No bar at position ${masterBar}, column ${column}`);
    if (usage.get(targetId!)!.length > 1) throw new EditError('unsupported-file', `Bar ${masterBar + 1} is stored together with another bar and cannot be edited alone.`);
    const voices = requiredChild(targetBar, 'Voices');
    const copiedIds = ids(donorSource, requiredChild(donorBar, 'Voices')).map((id) =>
      id === NO_VOICE ? id : copy('Voice', id),
    );
    const repeatSign = child(targetBar, 'SimileMark');
    return [
      { start: voices.contentStart, end: voices.contentEnd, text: copiedIds.join(' ') },
      ...(repeatSign ? [{ start: repeatSign.start, end: repeatSign.end, text: '' }] : []),
    ];
  });

  const poolSplices = POOLS.map((name): Splice => {
    const element = requiredChild(target.root, `${name}s`);
    const addition = added[name].map((xml) => `${xml}\n`).join('');
    const isSelfClosing = targetSource.startsWith('/>', element.end - 2);
    return isSelfClosing
      ? { start: element.start, end: element.end, text: `<${name}s>\n${addition}</${name}s>` }
      : { start: element.contentEnd, end: element.contentEnd, text: addition };
  });

  return applySplices(targetSource, [...barSplices, ...poolSplices]);
}

function attributeSplice(source: string, element: XmlElement, name: string, value: string): Splice {
  const tag = source.slice(element.start, element.contentStart);
  const match = new RegExp(`(\\s${name}\\s*=\\s*["'])([^"']*)`).exec(tag)!;
  const start = element.start + match.index + match[1]!.length;
  return { start, end: start + match[2]!.length, text: value };
}
