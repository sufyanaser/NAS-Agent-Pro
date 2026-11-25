/**
 * A small, safe reader for the YAML frontmatter of a SKILL.md file (Claude Code style skills). It understands the subset that skill
 * manifests use: `key: value` pairs, quoted and plain scalars (also continued over several lines), `|` and `>` block scalars, block
 * (`- item`) and flow (`[a, b]`) sequences, flow maps on one line and nested maps a few levels deep. Anchors, aliases, tags and
 * duplicate keys are refused rather than guessed, so a manifest never means something other than what it shows. A byte-order mark
 * and Windows line endings are accepted; any Unicode text (Arabic included) passes through unchanged.
 */

export type FmValue = string | boolean | null | FmValue[] | { [key: string]: FmValue };

export const MANIFEST_LIMIT = 256 * 1024;
export const FRONTMATTER_LIMIT = 32 * 1024;
const MAX_DEPTH = 4;

export interface ManifestFields {
  name: string;
  description: string;
  version: string | null;
  category: string | null;
  tags: string[];
  /** Declared tools (`allowed-tools`, `allowed_tools`, `allowedTools`, `tools`, and `requires.tools`), in order, without duplicates. */
  tools: string[];
  /** Everything else listed under `requires`, flattened to text. */
  requires: string[];
  warnings: string[];
}

export type ManifestResult =
  | { ok: true; frontmatter: Record<string, FmValue>; fields: ManifestFields; body: string; lineEnding: 'crlf' | 'lf' }
  | { ok: false; reason: string; lineEnding: 'crlf' | 'lf' };

class FmError extends Error {}

interface Line { indent: number; text: string; no: number }

const KEY = /^([A-Za-z0-9_][A-Za-z0-9_.-]*|"[^"]*"|'[^']*')\s*:(?:\s+|$)(.*)$/;

function unquoteKey(key: string): string { return /^["']/.test(key) ? key.slice(1, -1) : key; }

function stripComment(value: string): string {
  // A comment starts at " #" outside quotes; plain scalars are rarely quoted halfway, so a simple scan is enough.
  let quote = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { if (i === 0 || /[\s[{,]/.test(value[i - 1]!)) quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(value[i - 1]!))) return value.slice(0, i).trimEnd();
  }
  return value.trimEnd();
}

function doubleQuoted(raw: string, no: number): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== '\\') { out += ch; continue; }
    const next = raw[i + 1];
    i += 1;
    switch (next) {
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case 'r': out += '\r'; break;
      case '"': out += '"'; break;
      case '\\': out += '\\'; break;
      case '/': out += '/'; break;
      case '0': out += '\0'; break;
      case ' ': out += ' '; break;
      case 'u': {
        const hex = raw.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new FmError(`line ${no}: invalid \\u escape`);
        out += String.fromCharCode(parseInt(hex, 16)); i += 4; break;
      }
      default: throw new FmError(`line ${no}: unsupported escape \\${next ?? ''}`);
    }
  }
  return out;
}

/** A complete quoted scalar starting at value[0]; returns the text and what follows the closing quote. */
function quoted(value: string, no: number): { text: string; rest: string } | undefined {
  const q = value[0]!;
  for (let i = 1; i < value.length; i += 1) {
    if (q === "'" && value[i] === "'" && value[i + 1] === "'") { i += 1; continue; }
    if (q === '"' && value[i] === '\\') { i += 1; continue; }
    if (value[i] === q) {
      const body = value.slice(1, i);
      return { text: q === "'" ? body.replace(/''/g, "'") : doubleQuoted(body, no), rest: value.slice(i + 1).trim() };
    }
  }
  return undefined;
}

function plainScalar(value: string, no: number): FmValue {
  if (/^[&*!]/.test(value)) throw new FmError(`line ${no}: YAML anchors, aliases and tags are not supported`);
  if (/^[|>]/.test(value)) throw new FmError(`line ${no}: block scalar indicator in an unexpected place`);
  if (value === 'true' || value === 'True' || value === 'TRUE') return true;
  if (value === 'false' || value === 'False' || value === 'FALSE') return false;
  if (value === 'null' || value === '~' || value === 'Null' || value === 'NULL') return null;
  return value;
}

function splitFlow(inner: string, no: number): string[] {
  const parts: string[] = [];
  let depth = 0; let quote = ''; let start = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (quote) { if (ch === '\\' && quote === '"') { i += 1; continue; } if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) { parts.push(inner.slice(start, i).trim()); start = i + 1; }
    if (depth < 0) throw new FmError(`line ${no}: unbalanced brackets`);
  }
  if (quote || depth !== 0) throw new FmError(`line ${no}: unterminated flow collection`);
  const last = inner.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

function flowValue(value: string, no: number, depth: number): FmValue {
  if (depth > MAX_DEPTH) throw new FmError(`line ${no}: nested too deeply`);
  if (value.startsWith('"') || value.startsWith("'")) {
    const q = quoted(value, no);
    if (!q || q.rest) throw new FmError(`line ${no}: invalid quoted text`);
    return q.text;
  }
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) throw new FmError(`line ${no}: a flow sequence must close on the same line`);
    return splitFlow(value.slice(1, -1), no).map((item) => flowValue(item, no, depth + 1));
  }
  if (value.startsWith('{')) {
    if (!value.endsWith('}')) throw new FmError(`line ${no}: a flow map must close on the same line`);
    const out: Record<string, FmValue> = {};
    for (const item of splitFlow(value.slice(1, -1), no)) {
      const match = /^([^:]+?)\s*:\s*(.*)$/.exec(item);
      if (!match) throw new FmError(`line ${no}: invalid entry in a flow map`);
      const key = unquoteKey(match[1]!.trim());
      if (Object.hasOwn(out, key)) throw new FmError(`line ${no}: duplicate key "${key}"`);
      out[key] = match[2] === '' ? null : flowValue(match[2]!, no, depth + 1);
    }
    return out;
  }
  return plainScalar(value, no);
}

class Parser {
  private pos = 0;
  constructor(private readonly lines: Line[]) {}

  private peek(): Line | undefined {
    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos]!;
      if (line.text === '' || line.text.startsWith('#')) { this.pos += 1; continue; }
      return line;
    }
    return undefined;
  }

  /** The first line the parser did not consume, if any. */
  rest(): Line | undefined { return this.peek(); }

  map(indent: number, depth: number): Record<string, FmValue> {
    if (depth > MAX_DEPTH) throw new FmError('frontmatter is nested too deeply');
    const out: Record<string, FmValue> = {};
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) throw new FmError(`line ${line.no}: unexpected indentation`);
      if (line.text.startsWith('- ') || line.text === '-') throw new FmError(`line ${line.no}: a list item needs a key above it`);
      const match = KEY.exec(line.text);
      if (!match) throw new FmError(`line ${line.no}: expected "key: value"`);
      const key = unquoteKey(match[1]!);
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new FmError(`line ${line.no}: reserved key "${key}"`);
      if (Object.hasOwn(out, key)) throw new FmError(`line ${line.no}: duplicate key "${key}"`);
      this.pos += 1;
      out[key] = this.value(stripComment(match[2]!.trim()), line, depth);
    }
    return out;
  }

  private sequence(indent: number, depth: number): FmValue[] {
    const out: FmValue[] = [];
    for (let line = this.peek(); line && line.indent === indent && (line.text.startsWith('- ') || line.text === '-'); line = this.peek()) {
      this.pos += 1;
      const rest = stripComment(line.text.slice(1).trim());
      if (rest === '') {
        const next = this.peek();
        out.push(next && next.indent > indent ? this.nested(next.indent, depth + 1) : null);
      } else if (KEY.test(rest) && !/^["']/.test(rest)) {
        // "- key: value" starts a map inside the list; its other keys line up with the first key.
        const inner = indent + (line.text.length - line.text.slice(1).trimStart().length);
        const match = KEY.exec(rest)!;
        const first: Record<string, FmValue> = { [unquoteKey(match[1]!)]: this.value(stripComment(match[2]!.trim()), { ...line, indent: inner }, depth + 1) };
        const more = this.peek();
        if (more && more.indent === inner && !more.text.startsWith('-')) Object.assign(first, this.map(inner, depth + 1));
        out.push(first);
      } else out.push(this.inline(rest, line, depth + 1));
    }
    return out;
  }

  private nested(indent: number, depth: number): FmValue {
    const line = this.peek()!;
    return line.text.startsWith('- ') || line.text === '-' ? this.sequence(indent, depth) : this.map(indent, depth);
  }

  private value(raw: string, line: Line, depth: number): FmValue {
    if (raw === '') {
      const next = this.peek();
      if (!next || next.indent < line.indent) return null;
      if (next.indent === line.indent) return next.text.startsWith('- ') || next.text === '-' ? this.sequence(line.indent, depth + 1) : null;
      return this.nested(next.indent, depth + 1);
    }
    if (/^[|>][+-]?$/.test(raw)) return this.block(raw, line);
    return this.inline(raw, line, depth);
  }

  /** A scalar or flow collection that may continue on more-indented lines (quoted text and plain text are folded with spaces). */
  private inline(raw: string, line: Line, depth: number): FmValue {
    if (raw.startsWith('"') || raw.startsWith("'")) {
      let text = raw;
      for (;;) {
        const done = quoted(text, line.no);
        if (done) { if (done.rest && !done.rest.startsWith('#')) throw new FmError(`line ${line.no}: unexpected text after a quoted value`); return done.text; }
        const next = this.lines[this.pos];
        if (!next || (next.text !== '' && next.indent <= line.indent)) throw new FmError(`line ${line.no}: unterminated quoted text`);
        this.pos += 1;
        text += next.text === '' ? '\n' : ` ${next.text}`;
      }
    }
    if (raw.startsWith('[') || raw.startsWith('{')) return flowValue(raw, line.no, depth);
    const parts = [raw];
    for (let next = this.lines[this.pos]; next && next.text !== '' && next.indent > line.indent && !next.text.startsWith('#'); next = this.lines[this.pos]) {
      parts.push(stripComment(next.text)); this.pos += 1;
    }
    return plainScalar(parts.join(' '), line.no);
  }

  private block(indicator: string, line: Line): string {
    const collected: { indent: number; text: string }[] = [];
    while (this.pos < this.lines.length) {
      const next = this.lines[this.pos]!;
      if (next.text !== '' && next.indent <= line.indent) break;
      collected.push({ indent: next.indent, text: next.text });
      this.pos += 1;
    }
    const content = collected.filter((entry) => entry.text !== '');
    const base = content.length ? Math.min(...content.map((entry) => entry.indent)) : 0;
    const rows = collected.map((entry) => entry.text === '' ? '' : `${' '.repeat(entry.indent - base)}${entry.text}`);
    while (rows.length && rows[rows.length - 1] === '') rows.pop();
    let text: string;
    if (indicator.startsWith('|')) text = rows.join('\n');
    else {
      // Folded: lines join with spaces, an empty line keeps a line break, more-indented lines stay as they are.
      text = '';
      rows.forEach((row, index) => {
        if (index === 0) { text = row; return; }
        const previous = rows[index - 1]!;
        if (row === '') text += '\n';
        else if (previous === '' || row.startsWith(' ') || previous.startsWith(' ')) text += (text.endsWith('\n') ? '' : '\n') + row;
        else text += ` ${row}`;
      });
    }
    if (indicator.endsWith('-')) return text;
    return text === '' ? '' : `${text}\n`;
  }
}

/** Splits a list given as YAML sequence or as text separated by commas or spaces, keeping `Bash(git log:*)` together. */
export function splitList(value: FmValue | undefined): string[] {
  if (value === undefined || value === null || value === false) return [];
  // Items of a real list are kept whole ("forms, fields" stays one tag); only a single text value is split.
  if (Array.isArray(value)) return value.flatMap((item) => typeof item === 'string' ? (item.trim() ? [item.trim()] : []) : item === null || typeof item === 'boolean' ? [] : [JSON.stringify(item)]);
  if (typeof value === 'object') return Object.keys(value);
  if (value === true) return [];
  const out: string[] = [];
  let depth = 0; let current = '';
  for (const ch of value) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) { if (current.trim()) out.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const unique = (items: string[]): string[] => {
  const seen = new Set<string>();
  return items.filter((item) => { const key = item.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
};

function text(value: FmValue | undefined): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'boolean') return String(value);
  return null;
}

function flatten(value: FmValue, prefix = ''): string[] {
  if (value === null) return prefix ? [prefix] : [];
  if (Array.isArray(value)) return value.flatMap((item) => flatten(item, prefix));
  if (typeof value === 'object') return Object.entries(value).flatMap(([key, inner]) => flatten(inner, prefix ? `${prefix}.${key}` : key));
  const item = String(value).trim();
  return item ? [prefix ? `${prefix}: ${item}` : item] : [];
}

export function manifestFields(data: Record<string, FmValue>, folder?: string): ManifestFields {
  const name = text(data.name);
  const description = text(data.description);
  if (!name) throw new FmError('the frontmatter needs a "name"');
  if (!description) throw new FmError('the frontmatter needs a "description"');
  const warnings: string[] = [];
  if (name.length > 64) warnings.push('name is longer than 64 characters');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) warnings.push('name is not lowercase letters, digits and hyphens (the Claude Code convention)');
  if (description.length > 1024) warnings.push('description is longer than 1024 characters');
  if (folder && folder.toLowerCase() !== name.toLowerCase()) warnings.push(`name "${name}" differs from the folder name "${folder}"`);
  const requires = data.requires;
  const requiredTools = requires && typeof requires === 'object' && !Array.isArray(requires) ? requires.tools : undefined;
  const tools = unique([...splitList(data['allowed-tools']), ...splitList(data.allowed_tools), ...splitList(data.allowedTools), ...splitList(data.tools), ...splitList(requiredTools)]);
  let other: string[] = [];
  if (requires !== undefined && requires !== null) {
    if (typeof requires === 'object' && !Array.isArray(requires)) other = flatten(Object.fromEntries(Object.entries(requires).filter(([key]) => key !== 'tools')));
    else other = flatten(requires);
  }
  const version = typeof data.version === 'string' ? data.version.trim() || null : null;
  return { name, description, version, category: text(data.category), tags: unique([...splitList(data.tags), ...splitList(data.keywords)]), tools, requires: unique(other), warnings };
}

/** Reads a SKILL.md. Never throws: a file that cannot be understood is reported with the reason. */
export function parseManifest(source: string, folder?: string): ManifestResult {
  const lineEnding = /\r\n/.test(source) ? 'crlf' : 'lf';
  try {
    if (source.length > MANIFEST_LIMIT) throw new FmError(`SKILL.md is larger than ${MANIFEST_LIMIT / 1024} KiB`);
    if (source.includes('\0')) throw new FmError('SKILL.md contains a NUL character (not a text file)');
    const textBody = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const all = textBody.split('\n');
    if (!/^---[ \t]*$/.test(all[0] ?? '')) throw new FmError('SKILL.md must start with a "---" line that opens the frontmatter');
    const end = all.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
    if (end < 0) throw new FmError('the frontmatter is not closed by a "---" line');
    const block = all.slice(1, end);
    if (block.join('\n').length > FRONTMATTER_LIMIT) throw new FmError(`the frontmatter is larger than ${FRONTMATTER_LIMIT / 1024} KiB`);
    const lines: Line[] = block.map((raw, index) => {
      const lead = /^[ \t]*/.exec(raw)![0];
      if (lead.includes('\t') && raw.trim() !== '') throw new FmError(`line ${index + 2}: tabs are not allowed for indentation`);
      return { indent: lead.length, text: raw.trim() === '' ? '' : raw.slice(lead.length).trimEnd(), no: index + 2 };
    });
    const parser = new Parser(lines);
    const first = lines.find((line) => line.text !== '' && !line.text.startsWith('#'));
    if (!first) throw new FmError('the frontmatter is empty');
    const data = parser.map(first.indent, 0);
    const leftover = parser.rest();
    if (leftover) throw new FmError(`line ${leftover.no}: unexpected indentation`);
    const fields = manifestFields(data, folder);
    return { ok: true, frontmatter: data, fields, body: all.slice(end + 1).join('\n'), lineEnding };
  } catch (error) {
    if (error instanceof FmError) return { ok: false, reason: error.message, lineEnding };
    return { ok: false, reason: `unreadable frontmatter: ${error instanceof Error ? error.message : String(error)}`, lineEnding };
  }
}
