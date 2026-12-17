export interface XmlElement {
  readonly name: string;
  readonly attributes: string;
  readonly start: number;
  readonly contentStart: number;
  contentEnd: number;
  end: number;
  readonly children: XmlElement[];
}

const TOKEN =
  /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;

export function parseXml(source: string): XmlElement {
  const document: XmlElement = {
    name: '',
    attributes: '',
    start: 0,
    contentStart: 0,
    contentEnd: source.length,
    end: source.length,
    children: [],
  };
  const open = [document];
  for (const token of source.matchAll(TOKEN)) {
    const [text, closing, opening, attributes = '', selfClosing] = token;
    const end = token.index + text.length;
    if (closing) {
      const element = open.pop();
      if (!element || element.name !== closing) {
        throw new Error(`Unexpected </${closing}> at offset ${token.index}`);
      }
      element.contentEnd = token.index;
      element.end = end;
    } else if (opening) {
      const element: XmlElement = {
        name: opening,
        attributes,
        start: token.index,
        contentStart: end,
        contentEnd: end,
        end,
        children: [],
      };
      open.at(-1)!.children.push(element);
      if (!selfClosing) open.push(element);
    }
  }
  if (open.length !== 1) throw new Error(`<${open.at(-1)!.name}> is never closed`);
  return document.children[0]!;
}

export function child(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((c) => c.name === name);
}

export function requiredChild(element: XmlElement, name: string): XmlElement {
  const found = child(element, name);
  if (!found) throw new Error(`<${element.name}> has no <${name}>`);
  return found;
}

export function attribute(element: XmlElement, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`).exec(element.attributes)?.[1];
}

export interface Splice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export function applySplices(source: string, splices: readonly Splice[]): string {
  const ordered = splices.toSorted((a, b) => a.start - b.start);
  const parts: string[] = [];
  let position = 0;
  for (const { start, end, text } of ordered) {
    parts.push(source.slice(position, start), text);
    position = end;
  }
  parts.push(source.slice(position));
  return parts.join('');
}
