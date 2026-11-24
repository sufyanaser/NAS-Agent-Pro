/** Unified-diff parsing and application, in pure TypeScript so a patch never needs an external program. */

export interface HunkLine { type: ' ' | '+' | '-'; text: string }
export interface Hunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: HunkLine[] }
export interface FilePatch { oldPath: string | null; newPath: string | null; hunks: Hunk[] }

const clean = (raw: string): string | null => {
  let path = raw.trim().replace(/\t.*$/, '');
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
};

/** Parses the file sections and hunks of a unified diff. Rejects anything that is not a plain text patch. */
export function parsePatch(text: string): FilePatch[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const files: FilePatch[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (/^(GIT binary patch|Binary files )/.test(line)) throw new Error('Binary patches are not supported');
    if (/^(rename from|rename to|copy from|copy to|old mode|new mode)/.test(line)) throw new Error('Renames, copies and mode changes are not supported; use write and delete');
    if (!line.startsWith('--- ')) { index += 1; continue; }
    const next = lines[index + 1];
    if (next === undefined || !next.startsWith('+++ ')) throw new Error('Patch is malformed: "---" without "+++"');
    const file: FilePatch = { oldPath: clean(line.slice(4)), newPath: clean(next.slice(4)), hunks: [] };
    index += 2;
    while (index < lines.length && lines[index]!.startsWith('@@')) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[index]!);
      if (!header) throw new Error('Patch is malformed: bad hunk header');
      const hunk: Hunk = { oldStart: Number(header[1]), oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]), newLines: header[4] === undefined ? 1 : Number(header[4]), lines: [] };
      index += 1;
      let oldSeen = 0; let newSeen = 0;
      while (index < lines.length && (oldSeen < hunk.oldLines || newSeen < hunk.newLines)) {
        const entry = lines[index]!;
        if (entry.startsWith('\\')) { index += 1; continue; }
        const type = entry[0];
        if (type === ' ' || type === '+' || type === '-') {
          hunk.lines.push({ type, text: entry.slice(1) });
          if (type !== '+') oldSeen += 1;
          if (type !== '-') newSeen += 1;
        } else if (entry === '') { hunk.lines.push({ type: ' ', text: '' }); oldSeen += 1; newSeen += 1; }
        else throw new Error('Patch is malformed: unexpected line inside a hunk');
        index += 1;
      }
      while (index < lines.length && lines[index]!.startsWith('\\')) index += 1;
      if (oldSeen !== hunk.oldLines || newSeen !== hunk.newLines) throw new Error('Patch is malformed: hunk length does not match its header');
      file.hunks.push(hunk);
    }
    if (file.hunks.length === 0) throw new Error('Patch is malformed: a file section has no hunks');
    files.push(file);
  }
  if (files.length === 0) throw new Error('Patch contains no file sections');
  return files;
}

/**
 * Applies hunks to text. A hunk is placed where its context and removed lines match exactly; if that is not at the
 * position it names, the nearest exact match within the file is used. Line endings and the final newline are kept.
 */
export function applyHunks(original: string, hunks: Hunk[]): string {
  const crlf = original.includes('\r\n');
  const endsWithNewline = original === '' ? true : /\r?\n$/.test(original);
  const body = original === '' ? [] : original.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  let offset = 0;
  for (const hunk of hunks) {
    const before = hunk.lines.filter((line) => line.type !== '+').map((line) => line.text);
    const after = hunk.lines.filter((line) => line.type !== '-').map((line) => line.text);
    // A hunk with no old lines inserts after line `oldStart`; any other hunk starts at line `oldStart`.
    const wanted = Math.max(0, (hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1) + offset);
    const matches = (at: number): boolean => at >= 0 && at + before.length <= body.length && before.every((text, i) => body[at + i]!.trimEnd() === text.trimEnd());
    let at = -1;
    if (before.length === 0) at = Math.min(wanted, body.length);
    else for (let distance = 0; distance <= body.length && at < 0; distance += 1) {
      if (matches(wanted - distance)) at = wanted - distance;
      else if (matches(wanted + distance)) at = wanted + distance;
    }
    if (at < 0) throw new Error(`Hunk at line ${hunk.oldStart} does not match the file; read it again and rebuild the patch`);
    body.splice(at, before.length, ...after);
    offset += after.length - before.length;
  }
  const joined = body.join(crlf ? '\r\n' : '\n');
  return body.length === 0 ? '' : endsWithNewline ? `${joined}${crlf ? '\r\n' : '\n'}` : joined;
}
