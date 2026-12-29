/** Minimal XML parser used for LandXML import. It is intentionally small and handles the subset needed by the civil-engineering importers. */

export interface XmlNode {
  type: 'element';
  name: string;
  attributes: Record<string, string>;
  children: (XmlNode | { type: 'text'; text: string })[];
}

export interface XmlParseResult {
  root: XmlNode | null;
  errors: string[];
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function parseXml(text: string): XmlParseResult {
  const errors: string[] = [];
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  // Strip XML declaration and comments.
  const cleaned = text.replace(/<\?xml[^>]*\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const tagRegex = /<\/?([A-Za-z_][\w:.-]*)([^>]*?)\/?>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(cleaned)) !== null) {
    const full = match[0];
    const tagName = match[1];
    const attrs = match[2];
    const textNode = match[3];
    if (textNode !== undefined) {
      const t = textNode.trim();
      if (t) {
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push({ type: 'text', text: decodeEntities(t) });
      }
      continue;
    }
    if (!tagName) continue;
    const isClosing = full.startsWith('</');
    const isSelfClosing = full.endsWith('/>');
    if (isClosing) {
      if (stack.length && stack[stack.length - 1].name === tagName) {
        const popped = stack.pop()!;
        if (!stack.length && !root) root = popped;
      } else {
        errors.push(`Mismatched closing tag </${tagName}>.`);
      }
      continue;
    }
    const node: XmlNode = { type: 'element', name: tagName, attributes: {}, children: [] };
    // Parse attributes.
    const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let am: RegExpExecArray | null;
    while ((am = attrRegex.exec(attrs)) !== null) {
      const value = am[3] !== undefined ? am[3] : am[4];
      node.attributes[am[1]] = decodeEntities(value ?? '');
    }
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (!root) root = node;
    if (!isSelfClosing) stack.push(node);
  }
  if (stack.length) errors.push(`Unclosed tag <${stack[stack.length - 1].name}>.`);
  return { root, errors };
}

export function findChild(node: XmlNode | null | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  return node.children.find((c): c is XmlNode => c.type === 'element' && c.name === name);
}

export function findChildren(node: XmlNode | null | undefined, name: string): XmlNode[] {
  if (!node) return [];
  return node.children.filter((c): c is XmlNode => c.type === 'element' && c.name === name);
}

export function attr(node: XmlNode | null | undefined, name: string): string | undefined {
  return node?.attributes[name];
}

export function attrNumber(node: XmlNode | null | undefined, name: string): number | undefined {
  const v = attr(node, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}