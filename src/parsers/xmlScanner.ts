/**
 * Small DOM-free XML scanner for VOTable files. Builds a plain element tree
 * with local names, unescapes standard/numeric entities, and skips comments,
 * processing instructions and DOCTYPE declarations. Zero DOM APIs.
 */
export interface XmlNode {
  /** Qualified name as written, e.g. "vot:TABLE". */
  qname: string;
  /** Local name with any namespace prefix removed, e.g. "TABLE". */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Direct text/CDATA content (child element text is not included). */
  text: string;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
};

function fail(source: string, pos: number, message: string): never {
  let line = 1, lineStart = 0;
  for (let i = 0; i < pos && i < source.length; i++) {
    if (source[i] === "\n") { line++; lineStart = i + 1; }
  }
  throw new Error(`Invalid XML at line ${line}, column ${pos - lineStart + 1}: ${message}`);
}

const isNameStart = (ch: string): boolean => /[A-Za-z_:]/.test(ch) || ch.charCodeAt(0) >= 0x80;
const isNameChar = (ch: string): boolean => isNameStart(ch) || /[0-9.-]/.test(ch);
const validCodePoint = (cp: number): boolean =>
  cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) ||
  (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
const emptyAttrs = (): Record<string, string> => Object.create(null) as Record<string, string>;

function unescape(source: string, raw: string, basePos: number): string {
  if (!raw.includes("&")) return raw;
  let out = "", pos = 0;
  while (pos < raw.length) {
    const amp = raw.indexOf("&", pos);
    if (amp === -1) { out += raw.slice(pos); break; }
    out += raw.slice(pos, amp);
    const semi = raw.indexOf(";", amp + 1);
    if (semi === -1) fail(source, basePos + amp, "unterminated entity reference (missing ';')");
    const body = raw.slice(amp + 1, semi);
    let decoded: string;
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const hex = body.slice(2);
      if (!/^[0-9a-fA-F]+$/.test(hex)) fail(source, basePos + amp, `invalid hexadecimal entity &${body};`);
      const cp = Number.parseInt(hex, 16);
      if (!validCodePoint(cp)) fail(source, basePos + amp, `entity &${body}; is not a valid XML character`);
      decoded = String.fromCodePoint(cp);
    } else if (body.startsWith("#")) {
      const digits = body.slice(1);
      if (!/^[0-9]+$/.test(digits)) fail(source, basePos + amp, `invalid numeric entity &${body};`);
      const cp = Number.parseInt(digits, 10);
      if (!validCodePoint(cp)) fail(source, basePos + amp, `entity &${body}; is not a valid XML character`);
      decoded = String.fromCodePoint(cp);
    } else {
      const named = NAMED_ENTITIES[body];
      if (named === undefined) {
        fail(source, basePos + amp,
          `unsupported entity &${body}; (only standard and numeric entities are supported)`);
      }
      decoded = named;
    }
    out += decoded;
    pos = semi + 1;
  }
  return out;
}

/** Parse an XML document string and return its single root element. */
export function parseXml(input: string): XmlNode {
  const source = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const len = source.length;
  const doc: XmlNode = { qname: "#document", name: "#document", attrs: emptyAttrs(), children: [], text: "" };
  const stack: XmlNode[] = [doc];
  let pos = 0;
  const current = (): XmlNode => stack[stack.length - 1];

  const appendText = (raw: string, basePos: number): void => {
    const value = unescape(source, raw, basePos);
    if (stack.length === 1) {
      if (value.trim() !== "") fail(source, basePos, "text is not allowed outside the root element");
      return;
    }
    current().text += value;
  };
  const skipUntil = (start: number, marker: string, what: string): number => {
    const end = source.indexOf(marker, start);
    if (end === -1) fail(source, pos, `unclosed ${what} (missing '${marker}')`);
    return end + marker.length;
  };
  const skipDoctype = (): void => {
    const start = pos;
    let i = pos + 9, depth = 0, quote = "";
    while (i < len) {
      const ch = source[i];
      if (quote !== "") { if (ch === quote) quote = ""; i++; }
      else if (source.startsWith("<!--", i)) {
        const end = source.indexOf("-->", i + 4);
        if (end === -1) fail(source, i, "unclosed comment inside DOCTYPE");
        i = end + 3;
      } else if (ch === '"' || ch === "'") { quote = ch; i++; }
      else if (ch === "[") { depth++; i++; }
      else if (ch === "]") { depth = Math.max(0, depth - 1); i++; }
      else if (ch === ">" && depth === 0) { pos = i + 1; return; }
      else i++;
    }
    fail(source, start, "unclosed <!DOCTYPE> declaration");
  };
  const parseNameAt = (): string => {
    const start = pos;
    if (pos >= len || !isNameStart(source[pos])) fail(source, pos, "expected an XML name");
    pos++;
    while (pos < len && isNameChar(source[pos])) pos++;
    return source.slice(start, pos);
  };
  const skipWs = (): boolean => {
    const start = pos;
    while (pos < len && /\s/.test(source[pos])) pos++;
    return pos > start;
  };

  while (pos < len) {
    const lt = source.indexOf("<", pos);
    if (lt === -1) { appendText(source.slice(pos), pos); pos = len; break; }
    if (lt > pos) appendText(source.slice(pos, lt), pos);
    pos = lt;
    if (source.startsWith("<!--", pos)) {
      pos = skipUntil(pos + 4, "-->", "comment");
    } else if (source.startsWith("<![CDATA[", pos)) {
      if (stack.length === 1) fail(source, pos, "CDATA is not allowed outside the root element");
      const end = source.indexOf("]]>", pos + 9);
      if (end === -1) fail(source, pos, "unclosed CDATA section (missing ']]>')");
      current().text += source.slice(pos + 9, end);
      pos = end + 3;
    } else if (source.startsWith("<?", pos)) {
      pos = skipUntil(pos + 2, "?>", "processing instruction");
    } else if (source.startsWith("<!DOCTYPE", pos)) {
      skipDoctype();
    } else if (source.startsWith("<!", pos)) {
      fail(source, pos, "unsupported XML declaration (only DOCTYPE, comments and CDATA are accepted)");
    } else if (source.startsWith("</", pos)) {
      const closePos = pos;
      pos += 2;
      skipWs();
      const name = parseNameAt();
      skipWs();
      if (source[pos] !== ">") fail(source, pos, `expected '>' to finish closing tag </${name}>`);
      pos++;
      const open = stack.pop();
      if (open === undefined || open === doc) {
        fail(source, closePos, `unexpected closing tag </${name}> with no matching open tag`);
      }
      if (open.qname !== name) fail(source, closePos, `mismatched closing tag </${name}>; expected </${open.qname}>`);
    } else {
      const openPos = pos;
      pos++;
      const qname = parseNameAt();
      const attrs = emptyAttrs();
      let selfClosing = false;
      for (;;) {
        const hadSpace = skipWs();
        if (pos >= len) fail(source, openPos, `unclosed start tag <${qname}>`);
        if (source[pos] === ">") { pos++; break; }
        if (source.startsWith("/>", pos)) { selfClosing = true; pos += 2; break; }
        if (!hadSpace) fail(source, pos, `expected whitespace before the next attribute in <${qname}>`);
        const attrName = parseNameAt();
        skipWs();
        if (source[pos] !== "=") fail(source, pos, `expected '=' after attribute ${attrName}`);
        pos++;
        skipWs();
        const quote = source[pos];
        if (quote !== '"' && quote !== "'") {
          fail(source, pos, `attribute ${attrName} must have a single- or double-quoted value`);
        }
        const valueStart = pos + 1;
        const valueEnd = source.indexOf(quote, valueStart);
        if (valueEnd === -1) fail(source, pos, `unclosed value for attribute ${attrName}`);
        if (Object.prototype.hasOwnProperty.call(attrs, attrName)) {
          fail(source, pos, `duplicate attribute ${attrName} on <${qname}>`);
        }
        attrs[attrName] = unescape(source, source.slice(valueStart, valueEnd), valueStart);
        pos = valueEnd + 1;
      }
      const node: XmlNode = { qname, name: qname.slice(qname.lastIndexOf(":") + 1), attrs, children: [], text: "" };
      const parent = current();
      if (parent === doc && parent.children.length > 0) {
        fail(source, openPos, `multiple root elements; unexpected <${qname}> after <${parent.children[0].qname}>`);
      }
      parent.children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  if (stack.length > 1) {
    const open = stack[stack.length - 1];
    fail(source, len, `unclosed <${open.qname}> element (missing </${open.qname}>)`);
  }
  const root = doc.children[0];
  if (root === undefined) fail(source, 0, "no root element found");
  return root;
}

/** Attribute lookup by exact qualified name, then by local name. */
export function attr(node: XmlNode, name: string): string | undefined {
  const exact = node.attrs[name];
  if (exact !== undefined) return exact;
  for (const key of Object.keys(node.attrs)) {
    if (key.slice(key.lastIndexOf(":") + 1) === name) return node.attrs[key];
  }
  return undefined;
}
