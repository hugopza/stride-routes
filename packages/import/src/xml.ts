import { SaxesParser } from 'saxes';

interface Element {
  name: string;
  uri: string;
  attributes: Map<string, string>;
  children: Element[];
  text: string;
}

export function readXml(xml: string, rootName: string, namespaces: readonly string[]): Element {
  const roots: Element[] = [];
  const stack: Element[] = [];
  const parser = new SaxesParser({ xmlns: true });

  parser.on('error', error => { throw new Error(`Malformed XML: ${error.message}`); });
  parser.on('doctype', () => { throw new Error('Unsupported XML document type declaration'); });
  parser.on('opentag', tag => {
    const element: Element = {
      name: tag.local,
      uri: tag.uri,
      attributes: new Map(Object.values(tag.attributes).filter(attr => !attr.uri)
        .map(attr => [attr.local, attr.value])),
      children: [],
      text: '',
    };
    (stack.at(-1)?.children ?? roots).push(element);
    stack.push(element);
  });
  parser.on('closetag', () => { stack.pop(); });
  const appendText = (text: string) => {
    const current = stack.at(-1);
    if (current) current.text += text;
  };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.write(xml).close();

  const [root] = roots;
  if (!root || root.name !== rootName || (root.uri && !namespaces.includes(root.uri))) {
    throw new Error(`Expected an XML document with root ${rootName}`);
  }
  return root;
}

export function children(element: Element | undefined, name: string): Element[] {
  return element?.children.filter(child => child.name === name && child.uri === element.uri) ?? [];
}

export function child(element: Element | undefined, name: string): Element | undefined {
  return element?.children.find(candidate => candidate.name === name && candidate.uri === element.uri);
}

export function value(element: Element | undefined, name: string): string | undefined {
  return child(element, name)?.text.trim();
}
