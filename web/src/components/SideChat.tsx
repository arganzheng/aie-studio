import { useCallback, useEffect, useRef, useState } from 'react';
import { openDuplex, type DuplexSocket } from '../lib/duplex';
import type { Theme } from '../types';
import { MarkdownText } from './SdkPanel';
import { AddToChatSelection } from './CommentComposer';
import { addQuotes, composeQuotedPrompt, quoteCardLabel, quoteCardPreview, type ChatQuote } from '../lib/addToChat';
import { questionAbout, type SideFocus } from '../lib/messageActions';
import { SIGNED_OUT_NOTE, afterFailedConnect, probeServer, reconnectDelay } from '../lib/reconnect';
import { sideTranscript, unanswered, withoutRestartNotes, type SideLine } from '../lib/sideChat';

// Model: SideChat (/btw) — a side panel tab for questions about a Claude
// session without interrupting it (server/src/side-chat.ts): a read-only
// fork of the session's conversation that is never saved. Type `/btw …` in
// the session, or pick "Side chat" from "+". Questions go out one at a time;
// those asked before the fork is up, or during an answer, wait their turn.
//
// The fork lives only as long as its connection, the side conversation longer:
// a dropped connection is opened again by the next question (at once when an
// answer was under way), and the first question on a new one carries what was
// said here before. So a new fork is nothing the user has to know about.

// As in the session panels: a connection nothing passes over is cut on the
// way to the server after a minute or so.
const PING_INTERVAL_MS = 25_000;
const HEARTBEAT_DEAD_MS = 60_000;

// What each side chat showed, kept for this browser tab (sessionStorage): the
// panel can be remounted (another project and back) or the page reloaded.
const shownKey = (sessionId: string) => `remote-ide:btw:${sessionId}`;
const shown = {
  get(sessionId: string): SideLine[] {
    try { const v = JSON.parse(sessionStorage.getItem(shownKey(sessionId)) || '[]'); return Array.isArray(v) ? withoutRestartNotes(v).slice(-200) : []; } catch { return []; }
  },
  set(sessionId: string, lines: SideLine[]) {
    try { sessionStorage.setItem(shownKey(sessionId), JSON.stringify(lines.slice(-200))); } catch {}
  },
};

export function SideChat({ projectId, sessionId, label, theme, ask, onAsked, onClose, onContinue }: {
  projectId: string;
  sessionId: string;
  label: string;
  theme: Theme;
  // A question sent from the session (`/btw …`); seq makes repeats distinct.
  // focus: a message or passage the side chat was opened about — the next question
  // goes out with it quoted.
  ask: { question: string; seq: number; focus?: SideFocus } | null;
  // The question was taken: it must not be handed over again to a later mount.
  onAsked?: (seq: number) => void;
  onClose?: () => void;
  // Carry on in a child session (it can change things), told what was said here.
  onContinue?: (conversation: string) => void;
}) {
  const [lines, setLines] = useState<SideLine[]>(() => shown.get(sessionId));
  // The same lines, readable at once by what runs outside a render.
  const linesRef = useRef(lines);
  const append = useCallback((...add: SideLine[]) => {
    linesRef.current = [...linesRef.current, ...add];
    setLines(linesRef.current);
    shown.set(sessionId, linesRef.current);
  }, [sessionId]);
  const [stream, setStream] = useState('');
  // idle: no connection, and none needed until the next question.
  // closed: could not be reached; "Try again" does.
  const [status, setStatus] = useState<'idle' | 'connecting' | 'ready' | 'thinking' | 'closed'>('idle');
  const [text, setText] = useState('');
  const [quotes, setQuotes] = useState<ChatQuote[]>([]);
  const [cost, setCost] = useState(0);
  const wsRef = useRef<DuplexSocket | null>(null);
  // Questions not sent yet, and the one being answered.
  const waiting = useRef<SideLine[]>([]);
  const asking = useRef<SideLine | null>(null);
  // Nothing was asked on this connection yet: the fork knows no side question.
  const fresh = useRef(true);
  const failures = useRef(0);
  const retryTimer = useRef<number | null>(null);
  const lastAsk = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The message or passage the next question is about.
  const [focus, setFocus] = useState<SideFocus | null>(null);

  // Send the next waiting question, connecting first if need be.
  const pump = useCallback(() => {
    const sendNext = (ws: DuplexSocket) => {
      if (asking.current) return;
      const next = waiting.current.shift();
      if (!next) { setStatus('ready'); return; }
      const open = [next, ...waiting.current];
      const earlier = fresh.current ? sideTranscript(linesRef.current.filter((l) => !open.includes(l))) : '';
      fresh.current = false;
      asking.current = next;
      ws.send(JSON.stringify({ type: 'ask', text: next.sent ?? next.text, ...(earlier ? { earlier } : {}) }));
      setStatus('thinking');
    };
    const connect = () => {
      setStatus('connecting');
      const ws = openDuplex('side-chat', new URLSearchParams({ project: projectId, session: sessionId }));
      wsRef.current = ws;
      fresh.current = true;
      let heardAt = Date.now();
      let beat: number | null = null;
      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        heardAt = Date.now();
        beat = window.setInterval(() => {
          if (Date.now() - heardAt > HEARTBEAT_DEAD_MS) { try { ws.close(); } catch {} return; }
          try { ws.send(JSON.stringify({ type: 'ping' })); } catch {}
        }, PING_INTERVAL_MS);
        sendNext(ws);
      };
      ws.onmessage = (ev) => {
        if (wsRef.current !== ws) return;
        heardAt = Date.now();
        let m: any;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.type === 'delta') setStream((s) => s + String(m.text ?? ''));
        else if (m.type === 'assistant') {
          setStream('');
          append(
            ...(m.text ? [{ role: 'assistant' as const, text: String(m.text) }] : []),
            ...((m.tools ?? []) as string[]).map((t) => ({ role: 'tool' as const, text: t })),
          );
        } else if (m.type === 'done') {
          setStream('');
          failures.current = 0;
          if (typeof m.costUsd === 'number') setCost(m.costUsd);
          // Always leaves the question ended (see unanswered).
          if (!m.ok) append({ role: 'note', text: m.error && m.error !== 'error_during_execution' ? `Stopped: ${m.error}` : 'Stopped.' });
          else if (asking.current && unanswered(linesRef.current) === asking.current) append({ role: 'note', text: 'No answer.' });
          asking.current = null;
          sendNext(ws);
        } else if (m.type === 'error' && asking.current) {
          // Asking the same again would fail the same way.
          asking.current = null;
          append({ role: 'note', text: String(m.message ?? 'error') });
        }
      };
      ws.onclose = () => {
        if (beat) window.clearInterval(beat);
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        setStream('');
        if (asking.current) { waiting.current.unshift(asking.current); asking.current = null; }
        if (waiting.current.length === 0) { setStatus('idle'); return; }
        setStatus('connecting');
        void probeServer().then((reach) => {
          // Unmounted, or a new question connected again meanwhile.
          if (disposed.current || wsRef.current || retryTimer.current) return;
          const { verdict, failed } = afterFailedConnect(reach, failures.current);
          failures.current = failed;
          if (verdict !== 'retry') {
            if (verdict === 'signed-out') append({ role: 'note', text: SIGNED_OUT_NOTE });
            setStatus('closed');
            return;
          }
          retryTimer.current = window.setTimeout(() => { retryTimer.current = null; pump(); }, reconnectDelay(Math.max(1, failed)));
        });
      };
    };
    if (retryTimer.current) { window.clearTimeout(retryTimer.current); retryTimer.current = null; }
    const ws = wsRef.current;
    if (!ws) connect();
    else if (ws.readyState === 1) sendNext(ws);
  }, [projectId, sessionId, append]);

  const ask1 = useCallback((q: string, about: SideFocus | null = null, quoted: ChatQuote[] = []) => {
    const t = q.trim();
    if (!t) return;
    const withQuotes = composeQuotedPrompt(quoted, t);
    const sent = about ? questionAbout(about, withQuotes) : withQuotes;
    const line: SideLine = { role: 'user', text: t, ...(quoted.length ? { quotes: quoted.map((x) => x.quote) } : {}), ...(sent !== t ? { sent } : {}) };
    append(line);
    waiting.current.push(line);
    setFocus(null);
    pump();
  }, [append, pump]);

  const disposed = useRef(false);
  useEffect(() => {
    disposed.current = false;
    // Left during an answer: ask that one again. Otherwise a side chat with
    // something in it connects when it is asked something.
    const open = unanswered(linesRef.current);
    if (open) waiting.current = [open];
    if (open || linesRef.current.length === 0) pump();
    return () => {
      disposed.current = true;
      if (retryTimer.current) { window.clearTimeout(retryTimer.current); retryTimer.current = null; }
      waiting.current = [];
      asking.current = null;
      const ws = wsRef.current;
      wsRef.current = null;
      try { ws?.close(); } catch {}
    };
  }, [pump]);

  const restart = useCallback(() => { failures.current = 0; pump(); }, [pump]);

  useEffect(() => {
    if (!ask || ask.seq === lastAsk.current) return;
    lastAsk.current = ask.seq;
    onAsked?.(ask.seq);
    if (ask.focus) {
      append({ role: 'branch', ...ask.focus });
      if (ask.question.trim()) ask1(ask.question, ask.focus);
      else { setFocus(ask.focus); window.setTimeout(() => inputRef.current?.focus(), 50); }
      return;
    }
    ask1(ask.question);
  }, [ask, ask1, append, onAsked]);

  const submit = () => {
    if (!text.trim()) return;
    ask1(text, focus, quotes);
    setText('');
    setQuotes([]);
  };

  useEffect(() => { bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight }); }, [lines, stream]);

  return (
    <div className="btw">
      <div className="btw-head" title="A read-only copy of the session's conversation: it can read files but not change anything, and is not saved. The session itself keeps working.">
        <span className="btw-mark">btw</span>
        <span className="btw-label">about <b>{label}</b> · read-only, not saved{cost > 0 ? ` · $${cost.toFixed(3)}` : ''}</span>
        {onContinue && lines.some((l) => l.role === 'assistant') && (
          <button
            type="button"
            className="btw-continue"
            title="Open a child session of this one (it can make changes) that starts from this side conversation"
            onClick={() => onContinue(sideTranscript(lines))}
          >Continue as child session</button>
        )}
        {onClose && <button type="button" className="btw-close" onClick={onClose} aria-label="Close side chat">×</button>}
      </div>
      <div className="btw-body" ref={bodyRef}>
        {lines.length === 0 && !stream && (
          <div className="btw-empty">Ask anything about this session — why it did something, what a file it read says, what is left — without interrupting it.</div>
        )}
        {lines.map((l, i) => (
          l.role === 'user' ? (
            <div key={i} className="btw-q">
              {l.quotes?.map((q, j) => <div key={j} className="btw-q-quote">{q}</div>)}
              {l.text}
            </div>
          )
            : l.role === 'tool' ? <div key={i} className="btw-tool">↳ {l.text}</div>
            : l.role === 'note' ? <div key={i} className="btw-note">{l.text}</div>
            : l.role === 'branch' ? (
              <div key={i} className="btw-branch">
                <div className="btw-branch-label">{l.passage ? 'Selected passage' : 'Branched from message'}</div>
                <div className="btw-branch-text"><MarkdownText text={l.text.length > 600 ? `${l.text.slice(0, 600)}…` : l.text} theme={theme} /></div>
              </div>
            )
            : <div key={i} className="btw-a"><MarkdownText text={l.text} theme={theme} /></div>
        ))}
        {stream && <div className="btw-a"><MarkdownText text={stream} theme={theme} /></div>}
        {status === 'thinking' && !stream && <div className="btw-note">Thinking…</div>}
        {status === 'connecting' && <div className="btw-note">Opening a copy of the session…</div>}
        {status === 'closed' && <div className="btw-note">Could not reach the session. <button type="button" onClick={restart}>Try again</button></div>}
      </div>
      {/* Model: web.AddToChat — a passage of the side chat, quoted in its next question. */}
      <AddToChatSelection
        containerRef={bodyRef}
        onAddToChat={(quote) => {
          setQuotes((prev) => addQuotes(prev, [{ quote, origin: 'Side chat' }]));
          window.setTimeout(() => inputRef.current?.focus(), 50);
        }}
      />
      {quotes.length > 0 && (
        <div className="chat-quote-cards">
          {quotes.map((q, i) => (
            <div key={`${i}:${q.quote.length}`} className="quote-card" title={q.quote}>
              <div className="quote-card-label">{quoteCardLabel(q)}</div>
              <div className="quote-card-text">“{quoteCardPreview(q)}”</div>
              <button type="button" className="quote-card-del" onClick={() => setQuotes((prev) => prev.filter((_, j) => j !== i))} title="Remove quote" aria-label="Remove quote">×</button>
            </div>
          ))}
        </div>
      )}
      <form className="btw-input" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <textarea
          ref={inputRef}
          value={text}
          rows={2}
          placeholder={quotes.length ? 'Ask about the quoted passage…' : focus ? `Ask about this ${focus.passage ? 'passage' : 'message'}…` : 'Ask a side question…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
          }}
        />
        {status === 'thinking'
          ? <button type="button" onClick={() => wsRef.current?.send(JSON.stringify({ type: 'stop' }))}>Stop</button>
          : <button type="submit" disabled={!text.trim()}>Ask</button>}
      </form>
    </div>
  );
}
