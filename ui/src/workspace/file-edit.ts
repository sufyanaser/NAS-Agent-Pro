import type { FileText } from '../../shared/api-workbench';

/** How a file that was read whole is written back exactly: its line ending and whether it ended with one. */
export interface FileShape { eol: '\r\n' | '\n'; trailing: boolean }

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * fs_read gives the text with "\n" between lines and no final line ending. A file can be edited as a whole only when the read covered
 * all of it and putting the line endings back reproduces its exact size; otherwise (mixed line endings, a partial or cut read) the window
 * offers only an exact text replacement through fs_edit, which keeps the file's own line endings.
 */
export function wholeFileShape(file: FileText): FileShape | null {
  if (file.truncated || file.startLine !== 1 || file.endLine < file.lineCount) return null;
  const eol = file.lineEnding === 'crlf' ? '\r\n' : '\n';
  const body = file.text.split('\n').join(eol);
  if (bytes(body) === file.bytes) return { eol, trailing: false };
  if (bytes(body + eol) === file.bytes) return { eol, trailing: true };
  return null;
}

/** The content to send to fs_write for an edited whole file: the file's own line endings, and its final line ending kept. */
export function contentFor(edited: string, shape: FileShape): string {
  const body = edited.replace(/\r?\n/g, shape.eol);
  return shape.trailing && body.length > 0 && !body.endsWith(shape.eol) ? body + shape.eol : body;
}

/** Joins a folder from fs_list ("." for the workspace itself) and an entry name into a workspace-relative path. */
export const joinPath = (folder: string, name: string): string => (folder === '.' || folder === '' ? name : `${folder.replace(/[\\/]+$/, '')}/${name}`);

/** The breadcrumb of a workspace-relative folder: each step with the path that opens it. */
export function crumbs(folder: string): { name: string; path: string }[] {
  if (folder === '.' || folder === '') return [];
  const parts = folder.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
}

export const parentOf = (path: string): string => { const parts = path.split(/[\\/]/).filter(Boolean); parts.pop(); return parts.length > 0 ? parts.join('/') : '.'; };

/** One argument per line, as typed; empty lines are dropped. Arguments go to the program without a shell. */
export const argsFromText = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);

/** Permitted workspace roots for session_open: a folder must be inside a read root and a write root, so only write roots inside a read root qualify. */
export function workspaceRoots(readRoots: string[], writeRoots: string[]): string[] {
  const norm = (path: string): string => path.replace(/[\\/]+$/, '').toLowerCase();
  const inside = (path: string, root: string): boolean => norm(path) === norm(root) || norm(path).startsWith(`${norm(root)}\\`) || norm(path).startsWith(`${norm(root)}/`);
  return writeRoots.filter((root) => readRoots.some((read) => inside(root, read)));
}
