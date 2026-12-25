import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { forgetHistory, historyText, readHistory, searchHistory } from '../api';
import { copyText } from '../lib/clipboard';
import { appendPage, highlightParts, historyAnchor, type HistoryItem, type HistoryMessage, type HistoryPage, type HistorySession, type HistoryStretch } from '../lib/history';
import { messageTime, messageTimeFull } from '../lib/messageActions';
import type { Project, Theme } from '../types';
import type { FollowInfo } from './ChangesView';
import { MarkdownText } from './SdkPanel';

// Model: web.History — find what was asked or answered in any Claude session:
// all of them, one project's or one session's. It reads the server's copy of
// the text, so it has what came before a compaction and what Claude Code has
// cleaned up since. A result opens beside the list, in its conversation; from
// there it can be shown in the session itself, copied, or asked again.

export type HistoryStart = { q?: string; sessionId?: string; label?: string };

function Marked({ text, q }: { text: string; q: string }) {
  return <>{highlightParts(text, q).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>;
}

const WHO = { user: 'You', assistant: 'Claude', auto: 'Automatic' } as const;

// Copy and Use again, for a message whose text may only have come in part.
function useMessageActions(onReuse: (text: string) => void) {
  const [note, setNote] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 1800);
    return () => window.clearTimeout(t);
  }, [note]);
  const whole = async (m: { id: number; text: string; cut?: boolean }) => (m.cut ? historyText(m.id) : m.text);
  const run = async (m: { id: number; text: string; cut?: boolean }, act: (text: string) => void | Promise<void>) => {
    try { await act(await whole(m)); } catch (e) { setNote({ id: m.id, text: (e as Error).message }); }
  };
  return {
    note,
    copy: (m: { id: number; text: string; cut?: boolean }) => run(m, async (t) => setNote({ id: m.id, text: (await copyText(t)) ? 'Copied ✓' : 'Copy failed' })),
    reuse: (m: { id: number; text: string; cut?: boolean }) => run(m, onReuse),
  };
}

export function HistoryDialog({ start, projects, activeProjectId, theme, onReveal, onReuse, onClose }: {
  start: HistoryStart;
  projects: Project[];
  activeProjectId: string | null;
  theme: Theme;
  // Show the message in the session it was said in.
  onReveal: (projectId: string, sessionId: string, anchor: string) => void;
  onReuse: (text: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(start.q ?? '');
  const [who, setWho] = useState<'me' | 'all'>('me');
  // '' = everywhere, 'session', or a project id.
  const [scope, setScope] = useState(start.sessionId ? 'session' : '');
  const [short, setShort] = useState(false);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<HistoryItem | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const { note, copy, reuse } = useMessageActions(onReuse);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const ask = useCallback((before?: string) => searchHistory({
    q, who, short: who === 'all' || !!q.trim() || short,
    ...(scope === 'session' ? { session: start.sessionId } : scope ? { project: scope } : {}), before,
  }), [q, who, short, scope, start.sessionId]);
  const load = useCallback(async () => {
    const my = ++seq.current;
    setBusy(true);
    try {
      const p = await ask();
      if (my !== seq.current) return;
      setPage(p); setError(null);
      listRef.current?.scrollTo({ top: 0 });
    } catch (e) { if (my === seq.current) setError((e as Error).message); }
    finally { if (my === seq.current) setBusy(false); }
  }, [ask]);
  useEffect(() => {
    setOpen(null);
    const t = window.setTimeout(() => void load(), 180);
    return () => window.clearTimeout(t);
  }, [load]);
  // The first import is still running: look again as it goes.
  useEffect(() => {
    if (!page?.importing) return;
    const t = window.setTimeout(() => void load(), 2000);
    return () => window.clearTimeout(t);
  }, [page, load]);
  const more = async () => {
    if (!page?.next || busy) return;
    const my = ++seq.current;
    setBusy(true);
    try { const p = await ask(page.next); if (my === seq.current) setPage((was) => (was ? appendPage(was, p) : p)); }
    catch (e) { if (my === seq.current) setError((e as Error).message); }
    finally { if (my === seq.current) setBusy(false); }
  };

  const items = page?.items ?? [];
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? '?';
  const move = (dir: 1 | -1) => {
    if (!items.length) return;
    const i = open ? items.findIndex((x) => x.id === open.id) : -1;
    const next = items[Math.max(0, Math.min(items.length - 1, i + dir))];
    setOpen(next);
    listRef.current?.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const imp = page?.importing;

  return (
    <div className="history-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={(e) => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); if (open) setOpen(null); else onClose(); } }}>
      <div className={`history${open ? ' reading' : ''}`} role="dialog" aria-label="History: search what was said in every session">
        <div className="history-bar">
          <input
            ref={inputRef}
            className="history-input"
            type="search"
            value={q}
            placeholder={who === 'me' ? 'Search your prompts' : 'Search every message'}
            aria-label="Search the history"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
              else if (e.key === 'Enter' && !open) { e.preventDefault(); move(1); }
            }}
          />
          <button type="button" className="history-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="history-filters">
          <div className="history-seg" role="group" aria-label="Whose messages">
            <button type="button" className={who === 'me' ? 'on' : ''} aria-pressed={who === 'me'} onClick={() => setWho('me')}>My prompts</button>
            <button type="button" className={who === 'all' ? 'on' : ''} aria-pressed={who === 'all'} onClick={() => setWho('all')}>Everything</button>
          </div>
          <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Where to search">
            <option value="">All projects</option>
            {start.sessionId && <option value="session">This session{start.label ? `: ${start.label.slice(0, 40)}` : ''}</option>}
            {[...projects].sort((a, b) => Number(b.id === activeProjectId) - Number(a.id === activeProjectId)).map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === activeProjectId ? ' (current)' : ''}</option>)}
          </select>
          {who === 'me' && !q.trim() && (
            <label className="history-short" title="Very short ones: OK, go on, merge it …"><input type="checkbox" checked={short} onChange={(e) => setShort(e.target.checked)} /> Short replies too</label>
          )}
        </div>
        <div className="history-panes">
          <div className="history-list" ref={listRef}>
            {imp && <div className="history-note">Reading your past sessions for the first time: {Math.floor((imp.done / Math.max(1, imp.total)) * 100)}%. More results will appear.</div>}
            {error && <div className="history-note error">{error}</div>}
            {!page && !error && <div className="history-note">Loading…</div>}
            {page && !items.length && !imp && <div className="history-note">{q.trim() ? `Nothing has ${q.trim().split(/\s+/).length > 1 ? 'all of these words' : 'this'}${who === 'me' ? ' in your prompts. Try Everything.' : '.'}` : 'Nothing here yet.'}</div>}
            {items.map((m) => {
              const s = page!.sessions[m.sessionId];
              return (
                <div key={m.id} data-id={m.id} className={`history-row${open?.id === m.id ? ' active' : ''}`}>
                  <button type="button" className="history-row-main" onClick={() => setOpen(m)}>
                    <span className="history-row-meta">
                      {who === 'all' && <b className={`history-who ${m.role}`}>{WHO[m.role]}</b>}
                      <span className="history-row-session">{!scope && `${projectName(s.projectId)} · `}{s.title}</span>
                      {s.gone && <span className="history-gone" title="Claude Code has cleaned this session up. Its text is kept here.">text only</span>}
                      <time title={messageTimeFull(m.at)}>{messageTime(m.at)}</time>
                    </span>
                    <span className="history-row-text"><Marked text={m.snippet} q={q} /></span>
                  </button>
                  <span className="history-row-actions">
                    {note?.id === m.id ? <span className="history-done">{note.text}</span> : (
                      <>
                        <button type="button" onClick={() => void copy(m)}>Copy</button>
                        {m.role === 'user' && <button type="button" onClick={() => void reuse(m)} title="Put it in the input of the session you are in, to edit and send">Use again</button>}
                      </>
                    )}
                  </span>
                </div>
              );
            })}
            {page?.next && <button type="button" className="history-more" disabled={busy} onClick={() => void more()}>{busy ? 'Loading…' : 'Show more'}</button>}
          </div>
          <div className="history-reader">
            {open
              ? <Reader key={open.id} item={open} q={q} theme={theme} projectName={projectName} onBack={() => setOpen(null)} onReveal={onReveal} onReuse={onReuse} onForgotten={() => { setOpen(null); void load(); }} />
              : <div className="history-hint">Pick a message to read it in its conversation.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ----- one conversation, around a message ------------------------------------

function Reader({ item, q, theme, projectName, onBack, onReveal, onReuse, onForgotten }: {
  item: HistoryItem;
  q: string;
  theme: Theme;
  projectName: (id: string) => string;
  onBack: () => void;
  onReveal: (projectId: string, sessionId: string, anchor: string) => void;
  onReuse: (text: string) => void;
  onForgotten: () => void;
}) {
  const [data, setData] = useState<HistoryStretch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  // Older messages came in above: stay where the reader was.
  const keep = useRef<number | null>(null);
  const loading = useRef(false);
  const { note, copy, reuse } = useMessageActions(onReuse);
  useEffect(() => {
    let off = false;
    readHistory(item.sessionId, { around: item.id }).then((d) => { if (!off) setData(d); }, (e) => { if (!off) setError((e as Error).message); });
    return () => { off = true; };
  }, [item]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !data) return;
    if (!placed.current) {
      placed.current = true;
      const at = el.querySelector<HTMLElement>('.history-msg.target');
      if (at) el.scrollTop = Math.max(0, at.offsetTop - el.offsetTop - 12);
    } else if (keep.current !== null) {
      el.scrollTop += el.scrollHeight - keep.current;
      keep.current = null;
    }
  }, [data]);
  const extend = async (dir: 'older' | 'newer') => {
    const cursor = data?.[dir];
    if (!cursor || loading.current) return;
    loading.current = true;
    try {
      const d = await readHistory(item.sessionId, dir === 'older' ? { before: cursor } : { after: cursor });
      if (dir === 'older') keep.current = scrollRef.current?.scrollHeight ?? null;
      setData((was) => was && (dir === 'older'
        ? { ...was, messages: [...d.messages, ...was.messages], older: d.older }
        : { ...was, messages: [...was.messages, ...d.messages], newer: d.newer }));
    } catch (e) { setError((e as Error).message); }
    finally { loading.current = false; }
  };
  const forget = async (s: HistorySession) => {
    if (!window.confirm(`Delete the kept text of "${s.title}"?\n\nIts transcript is already gone, so this is the last copy.`)) return;
    try { await forgetHistory(s.sessionId); onForgotten(); } catch (e) { setError((e as Error).message); }
  };
  const s = data?.session;
  const show = (m: HistoryMessage) => {
    const anchor = s && !s.gone ? historyAnchor(m) : null;
    return anchor && (() => onReveal(s!.projectId, s!.sessionId, anchor));
  };
  return (
    <>
      <div className="history-reader-head">
        <button type="button" className="history-back" onClick={onBack}>← Results</button>
        <div className="history-reader-title">
          <b>{s?.title ?? '…'}</b>
          {s && <span>{projectName(s.projectId)}{s.gone ? ' · cleaned up by Claude Code, text only' : ''}</span>}
        </div>
        {s?.gone && <button type="button" className="history-forget" onClick={() => void forget(s)}>Delete text…</button>}
      </div>
      <div className="history-reader-body" ref={scrollRef}>
        {error && <div className="history-note error">{error}</div>}
        {!data && !error && <div className="history-note">Loading…</div>}
        {data?.older && <button type="button" className="history-more" onClick={() => void extend('older')}>Earlier messages</button>}
        {data?.messages.map((m) => {
          const reveal = show(m);
          return (
            <div key={m.id} className={`history-msg ${m.role}${m.id === item.id ? ' target' : ''}`}>
              <div className="history-msg-head">
                <b className={`history-who ${m.role}`}>{WHO[m.role]}</b>
                <time title={messageTimeFull(m.at)}>{messageTime(m.at)}</time>
                <span className="history-msg-actions">
                  {note?.id === m.id ? <span className="history-done">{note.text}</span> : (
                    <>
                      {reveal && <button type="button" onClick={reveal}>Open in session</button>}
                      <button type="button" onClick={() => void copy(m)}>Copy</button>
                      {m.role === 'user' && <button type="button" onClick={() => void reuse(m)}>Use again</button>}
                    </>
                  )}
                </span>
              </div>
              {m.role === 'assistant'
                ? <div className="history-md"><MarkdownText text={m.text} theme={theme} /></div>
                : <div className="history-plain"><Marked text={m.text} q={m.id === item.id ? q : ''} /></div>}
            </div>
          );
        })}
        {data?.newer && <button type="button" className="history-more" onClick={() => void extend('newer')}>Later messages</button>}
      </div>
    </>
  );
}

// ----- side panel: the prompts of the session the user is in -------------------

const POLL_MS = 5000;

// Model: web.SessionPrompts — every prompt of this session, those from before
// a compaction included, newest first.
export function PromptsView({ projectId, follow, active, onReveal, onReuse, onSearch }: {
  projectId: string;
  follow: FollowInfo | null;
  active: boolean;
  onReveal: (sessionId: string, anchor: string) => void;
  onReuse: (text: string) => void;
  onSearch: (start: HistoryStart) => void;
}) {
  const sid = follow?.sessionId;
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [short, setShort] = useState(false);
  const { note, copy, reuse } = useMessageActions(onReuse);
  useEffect(() => { setItems(null); setError(null); }, [sid]);
  useEffect(() => {
    if (!sid || !active) return;
    let off = false;
    const load = async () => {
      try {
        let p = await searchHistory({ who: 'me', session: sid, project: projectId, short: true, limit: 200 });
        while (p.next && !off) p = appendPage(p, await searchHistory({ who: 'me', session: sid, project: projectId, short: true, limit: 200, before: p.next }));
        if (!off) { setItems(p.items); setError(null); }
      } catch (e) { if (!off) setError((e as Error).message); }
    };
    void load();
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => { off = true; window.clearInterval(t); };
  }, [sid, projectId, active]);
  if (!sid) return <div className="side-empty">Open a Claude session to see everything you asked in it. This tab follows the session you are in.</div>;
  const shown = (items ?? []).filter((m) => short || m.text.length >= SHORT);
  const hidden = (items?.length ?? 0) - shown.length;
  return (
    <div className="side-view">
      <div className="side-view-head">
        <b>My prompts</b> <span className="side-muted prompts-label">· {follow?.label}</span>
        <button type="button" className="prompts-search" onClick={() => onSearch({ sessionId: sid, label: follow?.label })}>Search…</button>
      </div>
      {error && <div className="side-empty error">{error}</div>}
      {!items && !error && <div className="side-empty">Loading…</div>}
      {items?.length === 0 && <div className="side-empty">You have not asked anything here yet.</div>}
      {shown.map((m) => (
        <div key={m.id} className="history-row">
          <button type="button" className="history-row-main" onClick={() => onReveal(sid, historyAnchor(m)!)} title="Show it in the chat">
            <span className="history-row-meta"><time title={messageTimeFull(m.at)}>{messageTime(m.at)}</time></span>
            <span className="history-row-text">{m.snippet}</span>
          </button>
          <span className="history-row-actions">
            {note?.id === m.id ? <span className="history-done">{note.text}</span> : (
              <>
                <button type="button" onClick={() => void copy(m)}>Copy</button>
                <button type="button" onClick={() => void reuse(m)} title="Put it in this session's input">Use again</button>
              </>
            )}
          </span>
        </div>
      ))}
      {(hidden > 0 || short) && !!items?.length && (
        <button type="button" className="history-more" onClick={() => setShort((v) => !v)}>{short ? 'Hide short replies' : `Show ${hidden} short ${hidden === 1 ? 'reply' : 'replies'} (OK, go on …)`}</button>
      )}
    </div>
  );
}

// The server's session-library.ts SHORT.
const SHORT = 8;
