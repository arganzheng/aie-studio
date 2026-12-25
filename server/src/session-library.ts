import { DatabaseSync } from 'node:sqlite';
import nodeFs from 'node:fs';
import nodePath from 'node:path';

// Model: server.SessionLibrary — what was asked and answered in every Claude
// session, kept in SQLite. Claude Code deletes a transcript some weeks after
// its last use, and it is far too big to search (images, tool output). The
// words alone are a fraction of a percent of it, so they are kept: searchable
// across sessions, and still readable once the transcript is gone.
//
// Import only adds. A transcript that disappears leaves its text here; only
// the user deleting the session (or its text) removes it.
//
// Search is a plain scan with LIKE: at this size it takes milliseconds, and
// it finds one- and two-character Chinese words, which SQLite's full-text
// tokenizers do not.

// auto: put into the conversation for the user by aie-studio (a child session's
// brief or report, a watch, a quota note).
export type Role = 'user' | 'assistant' | 'auto';
// block: which content block of the record the text is (the chat's anchors
// name it). copyOf: in a duplicated session, the message this one repeats.
export type Said = { uuid: string; role: Role; at: number; text: string; block: number; copyOf: string | null };

// ----- what counts as said -------------------------------------------------

const AUTO = /^\s*(\[(Child session "|Watch "|Background work interrupted\]|Quota guard\])|You are a child session of ")/;
const INTERRUPTED = /^\s*\[Request interrupted by user[^\]]*\]\s*$/;
// Slash commands that only change a setting.
const SETTING = /^\/(model|effort|fast|config|rename|permissions)$/;
const PARENT_CONTEXT = /^\[Context from parent session "[^"\n]*"\]\n[\s\S]*?\n\[End of context from parent session\]\n*/;
const WORKTREE_PREFACE = /^You are working in your own git worktree at [^\n]*\n\n/;
const NOTE_TAGS = /<(system-reminder|task-notification|local-command-caveat|local-command-stdout|local-command-stderr|command-message|bash-input|bash-stdout|bash-stderr)>[\s\S]*?<\/\1>/g;
const COMMAND = /<command-name>([\s\S]*?)<\/command-name>/g;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/g;

// Pure: the part of a user message the user wrote, or ''. A slash command
// counts when something was written after it.
export function typedText(raw: string): string {
  if (INTERRUPTED.test(raw)) return '';
  let text = raw.replace(PARENT_CONTEXT, '').replace(WORKTREE_PREFACE, '');
  let command = '';
  if (text.includes('<command-name>')) {
    const name = [...text.matchAll(COMMAND)][0]?.[1].trim() ?? '';
    const args = [...text.matchAll(COMMAND_ARGS)][0]?.[1].trim() ?? '';
    if (name && args && !SETTING.test(name)) command = `${name} ${args}`;
    text = text.replace(COMMAND, '').replace(COMMAND_ARGS, '');
  }
  text = text.replace(NOTE_TAGS, '').trim();
  return [command, text].filter(Boolean).join('\n\n');
}

const roleOf = (text: string): Role => (AUTO.test(text) ? 'auto' : 'user');

function byUser(origin: unknown): boolean {
  const kind = (origin as { kind?: unknown } | null | undefined)?.kind;
  return kind === undefined || kind === 'human';
}

function userText(content: unknown): string {
  if (typeof content === 'string') return typedText(content);
  if (!Array.isArray(content) || content.some((b) => b?.type === 'tool_result')) return '';
  const text = content.map((b) => (b?.type === 'text' ? typedText(String(b.text ?? '')) : '')).filter(Boolean).join('\n');
  return text || (content.some((b) => b?.type === 'image') ? '[Image]' : '');
}

// Pure: what a transcript record says, or null.
export function saidIn(o: any): Said | null {
  if (typeof o?.uuid !== 'string' || o.isSidechain === true || o.isMeta === true || o.isCompactSummary === true) return null;
  const at = Date.parse(o.timestamp) || 0;
  const copyOf = typeof o.forkedFrom?.messageUuid === 'string' ? o.forkedFrom.messageUuid : null;
  if (o.type === 'user') {
    if (!byUser(o.origin) || o.promptSource === 'system') return null;
    const text = userText(o.message?.content);
    return text ? { uuid: o.uuid, role: roleOf(text), at, text, block: 0, copyOf } : null;
  }
  // Sent while Claude worked: kept as an attachment (full-transcript.ts asMessage).
  if (o.type === 'attachment') {
    const a = o.attachment;
    if (a?.type !== 'queued_command' || a.isMeta === true || (a.commandMode !== undefined && a.commandMode !== 'prompt') || !byUser(a.origin)) return null;
    const text = userText(a.prompt);
    return text ? { uuid: typeof a.source_uuid === 'string' ? a.source_uuid : o.uuid, role: roleOf(text), at: Date.parse(a.timestamp) || at, text, block: 0, copyOf } : null;
  }
  if (o.type === 'assistant') {
    const content = o.message?.content;
    if (!Array.isArray(content) || o.message.model === '<synthetic>') return null;
    const block = content.findIndex((b: any) => b?.type === 'text' && String(b.text ?? '').trim());
    if (block < 0) return null;
    const text = content.filter((b: any) => b?.type === 'text').map((b: any) => String(b.text ?? '')).join('\n\n').replace(/\s*<!--status [^>]*-->\s*$/, '').trim();
    return text ? { uuid: o.uuid, role: 'assistant', at, text, block, copyOf } : null;
  }
  return null;
}

// Pure: whether a line can hold any of that, without parsing it. Most of a
// transcript is tool output and images.
export function worthReading(line: Buffer): boolean {
  if (line.includes('"tool_use_id"')) return false;
  return line.includes('"user"') || line.includes('"text"') || line.includes('"queued_command"') || line.includes('-title"');
}

// ----- the store -----------------------------------------------------------

export type SessionRecord = {
  sessionId: string; cwd: string | null; file: string; ino: number; end: number;
  customTitle: string | null; aiTitle: string | null; gone: boolean;
};
export type Hit = { id: number; sessionId: string; uuid: string; role: Role; at: number; text: string; block: number };
export type Cursor = { at: number; id: number };

export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// Pure: the words of a query; every one must be in a message.
export function queryTerms(q: string): string[] {
  return [...new Set(q.trim().split(/\s+/).filter(Boolean))].slice(0, 8);
}

type SessionRow = { session_id: string; cwd: string | null; file: string; ino: number; end: number; custom_title: string | null; ai_title: string | null; gone: number };
const toSession = (r: SessionRow): SessionRecord => ({
  sessionId: r.session_id, cwd: r.cwd, file: r.file, ino: Number(r.ino), end: Number(r.end), customTitle: r.custom_title, aiTitle: r.ai_title, gone: r.gone === 1,
});
type HitRow = { id: number; session_id: string; uuid: string; role: Role; at: number; text: string; block: number };
const toHit = (r: HitRow): Hit => ({ id: Number(r.id), sessionId: r.session_id, uuid: r.uuid, role: r.role, at: Number(r.at), text: r.text, block: Number(r.block) });
const HIT = 'm.id, m.session_id, m.uuid, m.role, m.at, m.text, m.block';

export class LibraryStore {
  private db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') {
      nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
      // Conversations: for the owner only, as Claude Code keeps them.
      nodeFs.closeSync(nodeFs.openSync(file, 'a', 0o600));
      nodeFs.chmodSync(file, 0o600);
    }
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS sessions (
        session_id   TEXT PRIMARY KEY,
        cwd          TEXT,
        file         TEXT NOT NULL,
        ino          INTEGER NOT NULL,
        end          INTEGER NOT NULL,
        custom_title TEXT,
        ai_title     TEXT,
        gone         INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS messages (
        id         INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL,
        uuid       TEXT NOT NULL,
        role       TEXT NOT NULL,
        at         INTEGER NOT NULL,
        block      INTEGER NOT NULL,
        copy_of    TEXT,
        text       TEXT NOT NULL,
        UNIQUE (session_id, uuid)
      );
      CREATE INDEX IF NOT EXISTS messages_by_time ON messages (at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS messages_by_session ON messages (session_id, at, id);
      CREATE INDEX IF NOT EXISTS messages_by_uuid ON messages (uuid);
    `);
  }

  sessions(): SessionRecord[] {
    return (this.db.prepare('SELECT * FROM sessions').all() as unknown as SessionRow[]).map(toSession);
  }

  // One stretch of a transcript, all or nothing: what it says and how far it
  // has been read go in together, so a crash never skips or repeats a part.
  add(s: { sessionId: string; file: string; ino: number; end: number; cwd: string | null; customTitle: string | null; aiTitle: string | null }, said: readonly Said[]): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`
        INSERT INTO sessions (session_id, cwd, file, ino, end, custom_title, ai_title, gone) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT (session_id) DO UPDATE SET
          cwd = COALESCE(excluded.cwd, cwd), file = excluded.file, ino = excluded.ino, end = excluded.end,
          custom_title = COALESCE(excluded.custom_title, custom_title), ai_title = COALESCE(excluded.ai_title, ai_title), gone = 0
      `).run(s.sessionId, s.cwd, s.file, s.ino, s.end, s.customTitle, s.aiTitle);
      const ins = this.db.prepare('INSERT INTO messages (session_id, uuid, role, at, block, copy_of, text) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (session_id, uuid) DO NOTHING');
      for (const m of said) ins.run(s.sessionId, m.uuid, m.role, m.at, m.block, m.copyOf, m.text);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  setGone(sessionId: string, gone: boolean): void {
    this.db.prepare('UPDATE sessions SET gone = ? WHERE session_id = ?').run(gone ? 1 : 0, sessionId);
  }

  forget(sessionId: string): void {
    this.db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId);
  }

  // Newest first, in `sessionIds` only. A message a duplicated
  // session repeats is given once, where it was said — unless `repeats`: one
  // session is asked about, which then has all of its own.
  search(o: { sessionIds: readonly string[]; terms?: readonly string[]; role?: Role; before?: Cursor; limit: number; minLength?: number; repeats?: boolean }): Hit[] {
    const terms = o.terms ?? [];
    const where = ['m.session_id IN (SELECT value FROM json_each(?))'];
    const args: (string | number)[] = [JSON.stringify(o.sessionIds)];
    if (o.role) { where.push('m.role = ?'); args.push(o.role); }
    if (o.before) { where.push('(m.at < ? OR (m.at = ? AND m.id < ?))'); args.push(o.before.at, o.before.at, o.before.id); }
    for (const t of terms) { where.push("m.text LIKE ? ESCAPE '\\'"); args.push(likePattern(t)); }
    if (!o.repeats) where.push('(m.copy_of IS NULL OR NOT EXISTS (SELECT 1 FROM messages o WHERE o.uuid = m.copy_of))');
    if (o.minLength) { where.push('length(m.text) >= ?'); args.push(o.minLength); }
    return (this.db.prepare(`SELECT ${HIT} FROM messages m WHERE ${where.join(' AND ')} ORDER BY m.at DESC, m.id DESC LIMIT ?`).all(...args, o.limit) as unknown as HitRow[]).map(toHit);
  }

  message(id: number): Hit | null {
    const r = this.db.prepare(`SELECT ${HIT} FROM messages m WHERE m.id = ?`).get(id) as unknown as HitRow | undefined;
    return r ? toHit(r) : null;
  }

  // A stretch of one conversation, oldest first: up to `limit` messages
  // before `cursor`, or from it on.
  read(sessionId: string, cursor: Cursor, dir: 'before' | 'from', limit: number): Hit[] {
    const sql = dir === 'before'
      ? `SELECT ${HIT} FROM messages m WHERE m.session_id = ? AND (m.at < ? OR (m.at = ? AND m.id < ?)) ORDER BY m.at DESC, m.id DESC LIMIT ?`
      : `SELECT ${HIT} FROM messages m WHERE m.session_id = ? AND (m.at > ? OR (m.at = ? AND m.id >= ?)) ORDER BY m.at, m.id LIMIT ?`;
    const rows = (this.db.prepare(sql).all(sessionId, cursor.at, cursor.at, cursor.id, limit) as unknown as HitRow[]).map(toHit);
    return dir === 'before' ? rows.reverse() : rows;
  }

  // For a session without a title: what it was first asked.
  firstAsks(sessionIds: readonly string[]): Map<string, string> {
    const one = this.db.prepare("SELECT substr(text, 1, 200) AS t FROM messages WHERE session_id = ? AND role != 'assistant' ORDER BY at, id LIMIT 1");
    const out = new Map<string, string>();
    for (const id of sessionIds) {
      const r = one.get(id) as { t: string } | undefined;
      if (r) out.set(id, r.t);
    }
    return out;
  }

  close(): void { this.db.close(); }
}

// ----- what a list shows ---------------------------------------------------

export const TEXT_MAX = 8000;
// "OK", "go on", "合并吧": answers, not questions one looks for.
export const SHORT = 8;
const LEAD = 60;

// Pure: a stretch of `text` for a list row, on one line, starting shortly
// before the first match.
export function snippet(text: string, terms: readonly string[], max = 280): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const low = flat.toLowerCase();
  const at = terms.map((t) => low.indexOf(t.toLowerCase())).filter((i) => i >= 0);
  const hit = at.length ? Math.min(...at) : 0;
  const from = hit > LEAD * 2 ? hit - LEAD : 0;
  const part = flat.slice(from, from + max);
  return `${from > 0 ? '…' : ''}${part}${from + max < flat.length ? '…' : ''}`;
}
