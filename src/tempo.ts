import { openArchive, saveArchive } from './container.js';
import { EditError } from './errors.js';
import { type Score, loadScore } from './score.js';
import { type Splice, type XmlElement, applySplices, child, parseXml, requiredChild } from './xml.js';

export interface TempoChange {
  readonly bar: number;
  readonly bpm: number;
}

const QUARTER = '2';

function text(source: string, element: XmlElement | undefined): string {
  return element ? source.slice(element.contentStart, element.contentEnd).trim() : '';
}

function automationXml(bar: number, bpm: number): string {
  return `<Automation><Type>Tempo</Type><Linear>false</Linear><Bar>${bar - 1}</Bar><Position>0</Position><Visible>true</Visible><Value>${bpm} ${QUARTER}</Value></Automation>`;
}

function tempoAt(score: Score, bar: number): number {
  const start = score.masterBars[bar - 1]!.tempoAutomations.find((automation) => automation.ratioPosition === 0);
  if (start) return start.value;
  const earlier = score.masterBars
    .slice(0, bar - 1)
    .flatMap((masterBar) => masterBar.tempoAutomations)
    .at(-1);
  return earlier?.value ?? score.tempo;
}

export function setTempos(bytes: Uint8Array, changes: readonly TempoChange[]): Uint8Array {
  const before = loadScore(bytes);
  const outside = changes.filter(({ bar }) => bar > before.masterBars.length);
  if (outside.length > 0) {
    throw new EditError('invalid-target', `The score has bars 1-${before.masterBars.length}. Not valid:`, outside.map(({ bar }) => `bar ${bar}`));
  }
  const bars = changes.map(({ bar }) => bar);
  const twice = [...new Set(bars.filter((bar, i) => bars.indexOf(bar) !== i))];
  if (twice.length > 0) throw new EditError('invalid-target', 'Give each bar one tempo:', twice.map((bar) => `bar ${bar}`));

  const archive = openArchive(bytes);
  const gpif = archive.gpif;
  const master = requiredChild(parseXml(gpif), 'MasterTrack');
  const list = child(master, 'Automations');
  const automations = list?.children.filter((element) => element.name === 'Automation') ?? [];
  const typeOf = (automation: XmlElement) => text(gpif, child(automation, 'Type'));
  if (automations.some((automation) => typeOf(automation) === 'SyncPoint')) {
    throw new EditError(
      'unsupported-file',
      'This song is synchronised with an audio recording, so a new tempo would put the notes out of step with it. Change the tempo in Guitar Pro.',
    );
  }
  const tempos = automations.filter((automation) => typeOf(automation) === 'Tempo');
  const atStart = (bar: number) =>
    tempos.find((automation) => text(gpif, child(automation, 'Bar')) === String(bar - 1) && Number(text(gpif, child(automation, 'Position'))) === 0);

  const replaced: Splice[] = changes.flatMap(({ bar, bpm }) => {
    const value = atStart(bar) && child(atStart(bar)!, 'Value');
    return value ? [{ start: value.contentStart, end: value.contentEnd, text: `${bpm} ${QUARTER}` }] : [];
  });
  const added = changes.filter(({ bar }) => !atStart(bar)).toSorted((a, b) => a.bar - b.bar);
  const fresh = `<Automations>${added.map(({ bar, bpm }) => automationXml(bar, bpm)).join('')}</Automations>`;
  const insertion = (): Splice[] => {
    if (added.length === 0) return [];
    if (!list) return [{ start: master.contentEnd, end: master.contentEnd, text: fresh }];
    if (gpif.startsWith('/>', list.end - 2)) return [{ start: list.start, end: list.end, text: fresh }];
    return added.map(({ bar, bpm }) => {
      const next = automations.find((automation) => {
        const other = Number(text(gpif, child(automation, 'Bar')));
        return other > bar - 1 || (other === bar - 1 && Number(text(gpif, child(automation, 'Position'))) > 0);
      });
      const at = next?.start ?? list.contentEnd;
      return { start: at, end: at, text: automationXml(bar, bpm) };
    });
  };

  const result = saveArchive({ ...archive, gpif: applySplices(gpif, [...replaced, ...insertion()]) });
  const after = loadScore(result);
  const wrong = changes.filter(({ bar, bpm }) => tempoAt(after, bar) !== bpm);
  if (wrong.length > 0) {
    throw new EditError(
      'verification-failed',
      'The saved file does not have the requested tempo:',
      wrong.map(({ bar, bpm }) => `bar ${bar} should be ${bpm} BPM, is ${tempoAt(after, bar)}`),
    );
  }
  return result;
}
