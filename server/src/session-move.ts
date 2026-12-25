import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { once } from 'node:events';
import { claudeProjectDir, realPathSync } from './claude-paths.js';
import { NO_PROJECT_ID, getProject, getSessionMeta, type SessionMeta } from './store.js';

// Model: server.MoveSession — a Claude session that started in No Project
// goes on in a project. Claude Code finds a conversation by the directory it
// ran in, and the SDK says where it ran from the `cwd` on its first record:
// so its files move to the project's directory there, and the `cwd` on their
// records with them. The session id and everything said stay as they are.

// Pure: a transcript line with its record's working directory changed from
// `from` (or a folder in it) to `to`. Only the record's own field: a path
// that was talked about is left as it was said.
export function withCwd(line: string, from: string, to: string): string {
  if (!line.includes('"cwd"')) return line;
  let r: any;
  try { r = JSON.parse(line); } catch { return line; }
  if (!r || typeof r !== 'object' || typeof r.cwd !== 'string') return line;
  if (r.cwd !== from && !r.cwd.startsWith(from + path.sep)) return line;
  r.cwd = to;
  return JSON.stringify(r);
}

const exists = (p: string) => fsp.lstat(p).then(() => true, () => false);

// Line by line: a transcript with images can be very large.
async function copyWithCwd(src: string, dst: string, from: string, to: string): Promise<void> {
  const st = await fsp.stat(src);
  const out = fs.createWriteStream(dst, { mode: st.mode & 0o777, flags: 'wx' });
  let failed: unknown = null;
  out.on('error', (e) => { failed = e; });
  for await (const line of readline.createInterface({ input: fs.createReadStream(src), crlfDelay: Infinity })) {
    if (failed) throw failed;
    if (line && !out.write(withCwd(line, from, to) + '\n')) await once(out, 'drain');
  }
  await new Promise<void>((resolve, reject) => { out.on('error', reject); out.end(() => resolve()); });
  if (failed) throw failed;
  await fsp.utimes(dst, st.atime, st.mtime);
}

// A session's folder (its subagents' transcripts, saved tool output).
async function copyFolder(src: string, dst: string, from: string, to: string): Promise<void> {
  await fsp.mkdir(dst, { recursive: true, mode: 0o700 });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const a = path.join(src, e.name);
    const b = path.join(dst, e.name);
    if (e.isDirectory()) await copyFolder(a, b, from, to);
    else if (e.isFile() && e.name.endsWith('.jsonl')) await copyWithCwd(a, b, from, to);
    else await fsp.cp(a, b, { preserveTimestamps: true, verbatimSymlinks: true });
  }
}

// Move the conversations of `ids` from one directory to another: all of them
// or, when one can't be, none. Everything is copied beside its new place
// first; the originals go only once every copy is there. `commit` runs
// between the two (what remembers the move); when it throws, nothing moved.
export async function moveTranscripts(ids: readonly string[], fromCwd: string, toCwd: string, commit: () => Promise<void>, home?: string): Promise<void> {
  const from = realPathSync(fromCwd);
  const to = realPathSync(toCwd);
  const src = claudeProjectDir(fromCwd, home);
  const dst = claudeProjectDir(toCwd, home);
  if (src === dst) throw new Error('it is there already');
  await fsp.mkdir(dst, { recursive: true, mode: 0o700 });
  const tag = `.moving-${process.pid}-${Date.now()}`;
  const temps: string[] = [];
  const placed: string[] = [];
  const names: { name: string; folder: boolean }[] = [];
  try {
    for (const id of ids) {
      names.push({ name: `${id}.jsonl`, folder: false });
      if (await fsp.stat(path.join(src, id)).then((s) => s.isDirectory(), () => false)) names.push({ name: id, folder: true });
    }
    for (const { name, folder } of names) {
      if (await exists(path.join(dst, name))) throw new Error('the project already has a conversation with this id');
      const temp = path.join(dst, name + tag);
      temps.push(temp);
      await (folder ? copyFolder : copyWithCwd)(path.join(src, name), temp, from, to);
    }
    for (const { name } of names) {
      await fsp.rename(path.join(dst, name + tag), path.join(dst, name));
      placed.push(path.join(dst, name));
    }
    await commit();
  } catch (e) {
    for (const p of [...temps, ...placed]) await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  for (const { name, folder } of names) {
    const old = path.join(src, name);
    await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
    // The conversation names files in there ("output saved to …"): the old
    // path goes on leading to them.
    if (folder) await fsp.symlink(path.join(dst, name), old).catch(() => {});
  }
}

// Wait until the sessions' transcripts have stopped changing: a claude
// process that was just told to end may still write its last records.
export async function transcriptsQuiet(ids: readonly string[], cwd: string, opts: { quietMs?: number; timeoutMs?: number; home?: string } = {}): Promise<boolean> {
  const { quietMs = 1500, timeoutMs = 15_000, home } = opts;
  const dir = claudeProjectDir(cwd, home);
  const look = async () => (await Promise.all(ids.map((id) => fsp.stat(path.join(dir, `${id}.jsonl`)).then((s) => `${s.size}:${s.mtimeMs}`, () => '-')))).join('|');
  const end = Date.now() + timeoutMs;
  let last = await look();
  let since = Date.now();
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    const now = await look();
    if (now !== last) { last = now; since = Date.now(); }
    else if (Date.now() - since >= quietMs) return true;
  }
  return false;
}

// ----- where a session is now ------------------------------------------------

// Sessions being moved at this moment: whoever wants to start one waits.
const moving = new Map<string, Promise<unknown>>();

export function isMoving(ids: readonly string[]): boolean { return ids.some((id) => moving.has(id)); }

export async function whileMoving<T>(ids: readonly string[], fn: () => Promise<T>): Promise<T> {
  const p = fn();
  const settled = p.catch(() => {});
  for (const id of ids) moving.set(id, settled);
  try { return await p; } finally { for (const id of ids) moving.delete(id); }
}

// Pure: the meta that remembers these sessions went to `projectId`.
export function rememberMoved(meta: SessionMeta, ids: readonly string[], projectId: string): SessionMeta {
  return { ...meta, moved: { ...meta.moved, ...Object.fromEntries(ids.map((id) => [`claude:${id}`, projectId])) } };
}

// The project a session is asked for in, or the one it has been moved to: a
// tab still open on another device, a report on its way or an automation may
// name the old one, and starting it there would split the conversation.
export async function currentHome<T extends { id: string; path: string }>(uid: string, asked: T, sessionId: string): Promise<T | { id: string; path: string; extraPaths?: string[] }> {
  if (asked.id !== NO_PROJECT_ID) return asked;
  await moving.get(sessionId);
  const to = (await getSessionMeta(uid)).moved?.[`claude:${sessionId}`];
  return (to && await getProject(uid, to)) || asked;
}
