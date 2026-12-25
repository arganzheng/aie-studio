import fsp from 'node:fs/promises';
import nodeOs from 'node:os';
import nodePath from 'node:path';
import type { FastifyInstance } from 'fastify';
import { getUserId } from './auth.js';
import { claudeProjectsRoot } from './claude-paths.js';
import {
  LibraryStore, queryTerms, saidIn, snippet, worthReading, SHORT, TEXT_MAX,
  type Cursor, type Hit, type Said, type SessionRecord,
} from './session-library.js';
import { listProjects, type Project } from './store.js';
import { realPath, worktreeNameOf } from './worktrees.js';

// Model: server.SessionLibrary — keeps the library up to date with the
// transcripts and answers questions about it. A transcript is only appended
// to, so each look reads what was added since the last one.

const CHUNK = 4 * 1024 * 1024;
const EVERY_MS = 30_000;
// Asking again this soon gets what the last look found.
const FRESH_MS = 1500;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i;

export type Progress = { done: number; total: number };

export class SessionLibrary {
  progress: Progress | null = null;
  private running: Promise<void> | null = null;
  private lastLook = 0;
  // Deleted by the user while a look may be under way: not to be put back by it.
  private forgotten = new Set<string>();

  constructor(readonly store: LibraryStore, private root: string = claudeProjectsRoot(), private log: (msg: string) => void = () => {}) {}

  // Bring the library up to date; one look at a time.
  sync(): Promise<void> {
    if (this.running) return this.running;
    if (Date.now() - this.lastLook < FRESH_MS) return Promise.resolve();
    this.running = this.look().catch((e) => this.log(`session library: ${String(e)}`)).finally(() => { this.running = null; this.progress = null; this.lastLook = Date.now(); });
    return this.running;
  }

  forget(sessionId: string): void {
    this.forgotten.add(sessionId);
    this.store.forget(sessionId);
  }

  private async look(): Promise<void> {
    // Unreadable is not the same as empty: then nothing is known to be gone.
    const dirs = await fsp.readdir(this.root, { withFileTypes: true }).catch(() => null);
    if (!dirs) return;
    const known = new Map(this.store.sessions().map((s) => [s.sessionId, s]));
    const files = new Map<string, { file: string; size: number; ino: number }>();
    let unread = false;
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const names = await fsp.readdir(nodePath.join(this.root, d.name)).catch(() => { unread = true; return [] as string[]; });
      for (const n of names) {
        const id = SESSION_FILE.exec(n)?.[1];
        if (!id) continue;
        const file = nodePath.join(this.root, d.name, n);
        const st = await fsp.stat(file).catch(() => null);
        if (!st?.isFile()) continue;
        // Two with one id: the one already being read stays.
        if (!files.has(id) || known.get(id)?.file === file) files.set(id, { file, size: st.size, ino: st.ino });
      }
    }
    for (const s of known.values()) {
      const here = files.has(s.sessionId);
      if (here === s.gone && (here || !unread)) this.store.setGone(s.sessionId, !here);
    }
    const todo = [...files].filter(([id, f]) => {
      const s = known.get(id);
      return !this.forgotten.has(id) && (!s || s.file !== f.file || s.ino !== f.ino || s.end !== f.size);
    });
    // A deleted session's file is gone by the next look.
    for (const id of this.forgotten) if (!files.has(id)) this.forgotten.delete(id);
    const total = todo.reduce((n, [id, f]) => n + f.size - (known.get(id)?.file === f.file ? Math.min(known.get(id)!.end, f.size) : 0), 0);
    this.progress = { done: 0, total };
    for (const [id, f] of todo) {
      try { await this.readOn(id, f.file, known.get(id)); }
      catch (e) { this.log(`session library: ${id}: ${String(e)}`); }
    }
  }

  private async readOn(sessionId: string, file: string, was: SessionRecord | undefined): Promise<void> {
    const fh = await fsp.open(file, 'r');
    try {
      const st = await fh.stat();
      let end = was && was.file === file && was.ino === st.ino && was.end <= st.size && await endsLine(fh, was.end) ? was.end : 0;
      // From the start again (moved to another project, rewritten): where it
      // runs is read afresh. What it said is there already and is not doubled.
      let cwd = end > 0 ? was!.cwd : null;
      let rest: Buffer[] = [];
      let at = end;
      while (at < st.size) {
        const buf = Buffer.allocUnsafe(Math.min(CHUNK, st.size - at));
        const { bytesRead } = await fh.read(buf, 0, buf.length, at);
        if (bytesRead === 0) break;
        const chunk = buf.subarray(0, bytesRead);
        at += bytesRead;
        const said: Said[] = [];
        let customTitle: string | null = null;
        let aiTitle: string | null = null;
        let from = 0;
        for (let nl = chunk.indexOf(10, from); nl >= 0; nl = chunk.indexOf(10, from)) {
          const line = rest.length ? Buffer.concat([...rest, chunk.subarray(from, nl)]) : chunk.subarray(from, nl);
          rest = [];
          end += line.length + 1;
          from = nl + 1;
          if (!worthReading(line) && (cwd || !line.includes('"cwd"'))) continue;
          let o: any;
          try { o = JSON.parse(line.toString('utf8')); } catch { continue; }
          if (!cwd && typeof o?.cwd === 'string') cwd = o.cwd;
          if (o?.type === 'custom-title' && typeof o.customTitle === 'string') customTitle = o.customTitle;
          else if (o?.type === 'ai-title' && typeof o.aiTitle === 'string') aiTitle = o.aiTitle;
          else { const m = saidIn(o); if (m) said.push(m); }
        }
        // An unfinished last line is read once its end is written.
        if (from < chunk.length) rest.push(chunk.subarray(from));
        if (this.forgotten.has(sessionId)) return;
        this.store.add({ sessionId, file, ino: st.ino, end, cwd, customTitle, aiTitle }, said);
        if (this.progress) this.progress.done += bytesRead;
        // The first import reads gigabytes: let requests in between.
        await new Promise((r) => setImmediate(r));
      }
    } finally {
      await fh.close();
    }
  }
}

async function endsLine(fh: fsp.FileHandle, end: number): Promise<boolean> {
  if (end === 0) return true;
  const b = Buffer.alloc(1);
  await fh.read(b, 0, 1, end - 1);
  return b[0] === 10;
}

// ----- the process-wide one --------------------------------------------------

let shared: SessionLibrary | null = null;
let openFailed = false;

export function libraryDbPath(): string {
  const dir = process.env.REMOTE_IDE_CONFIG_DIR || nodePath.join(nodeOs.homedir(), '.config', 'remote-ide');
  return nodePath.join(dir, 'session-library.db');
}

// Null if SQLite can't open the file: there is then no history to search,
// and everything else works.
export function sessionLibrary(): SessionLibrary | null {
  if (shared || openFailed) return shared;
  try { shared = new SessionLibrary(new LibraryStore(libraryDbPath()), undefined, (m) => console.warn(m)); }
  catch (e) { console.error('[library] cannot open session-library.db:', e); openFailed = true; }
  return shared;
}

// Kept up to date from the start, not only when someone looks: a transcript
// must be in before Claude Code cleans it up.
export function startSessionLibrary(): void {
  const lib = sessionLibrary();
  if (!lib) return;
  void lib.sync();
  setInterval(() => { void lib.sync(); }, EVERY_MS).unref();
}

// ----- whose sessions ------------------------------------------------------

// Pure: the project each session belongs to, by the directory it ran in —
// the same rule the session lists follow (worktrees.ts listProjectSessions).
// `projects` with their paths resolved. Sessions of none are left out.
export function projectOfSessions(sessions: readonly Pick<SessionRecord, 'sessionId' | 'cwd'>[], projects: readonly { id: string; path: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const byCwd = new Map<string, string | null>();
  for (const s of sessions) {
    if (!s.cwd) continue;
    let pid = byCwd.get(s.cwd);
    if (pid === undefined) {
      const cwd = s.cwd;
      pid = (projects.find((p) => p.path === cwd) ?? projects.find((p) => worktreeNameOf(p.path, cwd) !== null))?.id ?? null;
      byCwd.set(cwd, pid);
    }
    if (pid) out.set(s.sessionId, pid);
  }
  return out;
}

export function parseCursor(raw: unknown): Cursor | undefined {
  const m = /^(\d{1,16}):(\d{1,16})$/.exec(String(raw ?? ''));
  return m ? { at: Number(m[1]), id: Number(m[2]) } : undefined;
}
const cursorOf = (h: Hit) => `${h.at}:${h.id}`;

export function registerSessionLibraryRoutes(app: FastifyInstance) {
  // The caller's own sessions: nothing here answers for an id taken on faith.
  async function mine(uid: string, lib: SessionLibrary) {
    const projects = await Promise.all((await listProjects(uid)).map(async (p: Project) => ({ id: p.id, path: await realPath(p.path) })));
    const sessions = lib.store.sessions();
    const projectOf = projectOfSessions(sessions, projects);
    return { projectOf, byId: new Map(sessions.filter((s) => projectOf.has(s.sessionId)).map((s) => [s.sessionId, s])) };
  }
  type Mine = Awaited<ReturnType<typeof mine>>;

  function describe(lib: SessionLibrary, own: Mine, ids: Iterable<string>) {
    const list = [...new Set(ids)];
    const asks = lib.store.firstAsks(list.filter((id) => { const s = own.byId.get(id); return !s?.customTitle && !s?.aiTitle; }));
    return Object.fromEntries(list.map((id) => {
      const s = own.byId.get(id)!;
      return [id, { sessionId: id, projectId: own.projectOf.get(id)!, title: s.customTitle || s.aiTitle || snippet(asks.get(id) ?? '', [], 80) || id.slice(0, 8), gone: s.gone }];
    }));
  }

  const row = (h: Hit, terms: readonly string[]) => ({
    id: h.id, sessionId: h.sessionId, uuid: h.uuid, role: h.role, at: h.at, block: h.block,
    snippet: snippet(h.text, terms), text: h.text.slice(0, TEXT_MAX), cut: h.text.length > TEXT_MAX,
  });

  // Model: server.SearchHistory — messages with every word of `q`, newest
  // first; without `q`, all of them. who=me: only what the user wrote.
  // short=0: without the very short ones.
  app.get<{ Querystring: { q?: string; who?: string; short?: string; project?: string; session?: string; before?: string; limit?: string } }>('/api/library/search', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const lib = sessionLibrary();
    if (!lib) return reply.code(503).send({ error: 'the conversation history cannot be opened on this server' });
    // What was just said should be found. The first import takes longer than
    // anyone waits: answer from what is in, and say so.
    await Promise.race([lib.sync(), new Promise((r) => setTimeout(r, 1500))]);
    const own = await mine(uid, lib);
    const { project, session } = req.query;
    const ids = [...own.projectOf].filter(([id, pid]) => (!session || id === session) && (!project || pid === project)).map(([id]) => id);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const terms = queryTerms(String(req.query.q ?? '').slice(0, 500));
    const role = req.query.who === 'me' ? 'user' as const : undefined;
    const hits = lib.store.search({ sessionIds: ids, terms, role, before: parseCursor(req.query.before), limit: limit + 1, minLength: req.query.short === '0' ? SHORT : undefined, repeats: !!session });
    const page = hits.slice(0, limit);
    return {
      items: page.map((h) => row(h, terms)),
      sessions: describe(lib, own, page.map((h) => h.sessionId)),
      next: hits.length > limit ? cursorOf(page[page.length - 1]) : null,
      importing: lib.progress && lib.progress.total > CHUNK ? lib.progress : null,
    };
  });

  // Model: server.ReadHistory — a stretch of one conversation, as text.
  // around: a message id, shown with what was said before and after it.
  app.get<{ Params: { sid: string }; Querystring: { around?: string; before?: string; after?: string } }>('/api/library/sessions/:sid', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const lib = sessionLibrary();
    const own = lib && await mine(uid, lib);
    const { sid } = req.params;
    if (!lib || !own?.byId.has(sid)) return reply.code(404).send({ error: 'session not found' });
    const N = 40;
    let msgs: Hit[];
    let older = false;
    let newer = false;
    const before = parseCursor(req.query.before);
    const after = parseCursor(req.query.after);
    if (before) {
      msgs = lib.store.read(sid, before, 'before', N + 1);
      older = msgs.length > N;
      msgs = msgs.slice(-N);
    } else if (after) {
      msgs = lib.store.read(sid, { at: after.at, id: after.id + 1 }, 'from', N + 1);
      newer = msgs.length > N;
      msgs = msgs.slice(0, N);
    } else {
      const m = lib.store.message(Number(req.query.around));
      if (!m || m.sessionId !== sid) return reply.code(404).send({ error: 'message not found' });
      const head = lib.store.read(sid, m, 'before', 11);
      const tail = lib.store.read(sid, m, 'from', N + 1);
      older = head.length > 10;
      newer = tail.length > N;
      msgs = [...head.slice(-10), ...tail.slice(0, N)];
    }
    return {
      session: describe(lib, own, [sid])[sid],
      messages: msgs.map((h) => ({ id: h.id, uuid: h.uuid, role: h.role, at: h.at, block: h.block, text: h.text })),
      older: older ? cursorOf(msgs[0]) : null,
      newer: newer ? cursorOf(msgs[msgs.length - 1]) : null,
    };
  });

  // A long message in full (a list has its first TEXT_MAX characters).
  app.get<{ Params: { id: string } }>('/api/library/messages/:id', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const lib = sessionLibrary();
    const m = lib?.store.message(Number(req.params.id));
    if (!lib || !m || !(await mine(uid, lib)).byId.has(m.sessionId)) return reply.code(404).send({ error: 'message not found' });
    return { text: m.text };
  });

  // Model: server.ForgetHistory — the kept text of a session whose transcript
  // is gone. One that still has it is deleted in Sessions, text and all.
  app.post<{ Body: { sessionId?: string } }>('/api/library/forget', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const lib = sessionLibrary();
    const s = lib && (await mine(uid, lib)).byId.get(String(req.body?.sessionId ?? ''));
    if (!lib || !s) return reply.code(404).send({ error: 'session not found' });
    if (!s.gone) return reply.code(409).send({ error: 'this session still exists: delete it in Sessions' });
    lib.forget(s.sessionId);
    return { ok: true };
  });
}
