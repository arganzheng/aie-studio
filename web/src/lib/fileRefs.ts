import { createContext } from 'react';
import { statFile } from '../api';
import { resolveChatLink } from './chatLinks';

// Model: web.OpenChatLink — files named in a conversation. A link says it is
// a file; `inline code` only looks like one, so it becomes a link once the
// file is known to exist.

export type FileTarget = { rel: string; line?: number };
export type OpenFile = (relPath: string, line?: number) => void;

// Where the session on screen works, relative to the project ('' = the
// project itself): the relative paths it writes start there.
export const SessionDirContext = createContext('');

const WORKTREES = '.claude/worktrees/';

// First line of "12" / "12-20".
export function firstLine(lines: string | undefined): number | undefined {
  const n = lines ? parseInt(lines, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// The places a path may mean, best first: in the session's own worktree,
// then in the project.
export function candidates(raw: string, rel: string, sessionDir: string): string[] {
  const absolute = /^(\/|file:)/i.test(raw.trim());
  if (!sessionDir || absolute || rel.startsWith(WORKTREES) || rel.startsWith('../')) return [rel];
  return [`${sessionDir}/${rel}`, rel];
}

const NO_EXT = /^(Makefile|Dockerfile|LICENSE|README|Gemfile|Procfile)$/;

// Does a piece of inline code look like a path to a file? Cheap and strict:
// each yes costs a request.
export function looksLikeFile(code: string): boolean {
  if (code.length > 300 || /[\n\r*?<>|{}$()"'`=;,\\]/.test(code) || /^\s|\s$/.test(code)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(code) || code.startsWith('~') || code.startsWith('@') || code.startsWith('-')) return false;
  const path = code.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, '');
  // A command ("node a.ts"), rather than a folder with a space in its name.
  if (/\s/.test(path) && !path.startsWith('/') && !path.startsWith('./')) return false;
  const name = path.slice(path.lastIndexOf('/') + 1);
  return NO_EXT.test(name) || /^.*[^.]\.[a-z][a-z0-9]{0,9}$/i.test(name) || (path.includes('/') && /^\.[a-z][\w.-]*$/i.test(name));
}

export function codeTarget(code: string, projectPath: string | undefined, extraPaths: readonly string[]): { rel: string; line?: number } | null {
  if (!looksLikeFile(code)) return null;
  const link = resolveChatLink(code, projectPath, extraPaths);
  return link.kind === 'file' ? { rel: link.rel, line: firstLine(link.lines) } : null;
}

// ----- does it exist? -----
// Yes is remembered; no only briefly (Claude may be about to write it). A few
// requests at a time, so a long conversation doesn't hold up the rest.
const NO_TTL = 30_000;
const MAX_ACTIVE = 3;
const known = new Map<string, { at: number; result: Promise<boolean> }>();
let active = 0;
const waiting: (() => void)[] = [];

async function limited<T>(run: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) await new Promise<void>((r) => waiting.push(r));
  else active++;
  try { return await run(); } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}

export function fileExists(projectId: string, rel: string): Promise<boolean> {
  const key = `${projectId}\u0000${rel}`;
  const hit = known.get(key);
  if (hit && Date.now() - hit.at < NO_TTL) return hit.result;
  const result = limited(() => statFile(projectId, rel).then((s) => !s.isDir, () => false));
  const entry = { at: Date.now(), result };
  known.set(key, entry);
  void result.then((found) => {
    entry.at = found ? Infinity : Date.now();
    if (found) yes.add(key);
  });
  return result;
}

// What is already known, without asking (a message drawn again while it
// streams must not lose its links for a moment).
const yes = new Set<string>();
export function knownExisting(projectId: string, rels: readonly string[]): string | null {
  return yes.has(`${projectId}\u0000${rels[0]}`) ? rels[0] : null;
}

export async function firstExisting(projectId: string, rels: readonly string[]): Promise<string | null> {
  for (const rel of rels) if (await fileExists(projectId, rel)) return rel;
  return null;
}

// ----- links inside a Markdown file -----
// Relative to that file's folder. `..` that leaves the project is kept: it
// may lead to another of the project's folders; the server decides.
export function resolveFromFile(filePath: string, href: string): string {
  const path = href.split(/[?#]/, 1)[0];
  let decoded = path;
  try { decoded = decodeURIComponent(path); } catch { /* as written */ }
  const out: string[] = [];
  const dir = filePath.split('/').slice(0, -1);
  for (const seg of [...dir, ...decoded.split('/')]) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

export function docLink(filePath: string, href: string | undefined): { kind: 'external'; href: string } | { kind: 'file'; rel: string; line?: number } | { kind: 'inert' } {
  const h = href?.trim();
  if (!h || h.startsWith('#') || h.startsWith('/') && !h.startsWith('//')) return { kind: 'inert' };
  if (/^(https?|mailto|tel):/i.test(h) || h.startsWith('//')) return { kind: 'external', href: h };
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return { kind: 'inert' };
  const rel = resolveFromFile(filePath, h);
  return rel ? { kind: 'file', rel, line: firstLine(/#L(\d+)/.exec(h)?.[1]) } : { kind: 'inert' };
}
