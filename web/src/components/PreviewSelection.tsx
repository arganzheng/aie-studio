import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ADD_TO_CHAT, SelectionActions, barHeight, selectedText } from './CommentComposer';
import { cleanSelection, type ChatQuote } from '../lib/addToChat';
import { barPoint } from '../lib/frameSelection';

// Model: web.AddToChat in the Preview — text selected in the previewed page
// floats the same "Add to chat" button. Picking it puts the quote card above
// the prompt input at once, and opens a small box to say something about the
// passage; saving updates that card. The page is same-origin (server/src/
// preview.ts), so its selection is read directly; only its text is used.

type Point = { x: number; y: number };
type Picked = { id: string; quote: string; source: string; at: Point };
const POPOVER_WIDTH = 320;

export function PreviewSelection({ frameRef, source, onAddToChat }: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  // Names the page the frame shows right now.
  source: () => string;
  // false: there was no session to add it to (the user was told).
  onAddToChat: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
}) {
  const [sel, setSel] = useState<{ quote: string; at: Point } | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [text, setText] = useState('');
  const pickedRef = useRef(false);
  pickedRef.current = !!picked;

  const finish = useCallback((save: boolean) => {
    if (!picked) return;
    const comment = text.trim();
    if (save && comment) onAddToChat({ id: picked.id, quote: picked.quote, source: { path: picked.source }, comment }, { quiet: true });
    setPicked(null);
    setText('');
  }, [picked, text, onAddToChat]);
  const finishRef = useRef(finish);
  finishRef.current = finish;

  // Listen inside the page. Every full load brings a new document: pick it up
  // on load, and by polling (load waits for every image of the page).
  useEffect(() => {
    let doc: Document | null = null;
    const update = () => {
      if (pickedRef.current) return;
      const frame = frameRef.current;
      const s = doc?.getSelection();
      if (!frame || !s || s.isCollapsed || s.rangeCount === 0) { setSel(null); return; }
      const range = s.getRangeAt(0);
      const quote = cleanSelection(selectedText(s, range));
      const r = range.getBoundingClientRect();
      if (!quote || (r.width === 0 && r.height === 0)) { setSel(null); return; }
      const at = barPoint(frame.getBoundingClientRect(), r, barHeight());
      setSel(at && { quote, at });
    };
    // Pressing in the page is a press outside the comment box.
    const onDown = () => finishRef.current(true);
    const detach = () => {
      if (!doc) return;
      doc.removeEventListener('selectionchange', update);
      doc.removeEventListener('scroll', update, { capture: true });
      doc.removeEventListener('pointerdown', onDown, { capture: true });
      doc = null;
    };
    const attach = () => {
      let now: Document | null = null;
      try { now = frameRef.current?.contentDocument ?? null; } catch { /* the app went to another origin */ }
      if (now === doc) return;
      detach();
      setSel(null);
      doc = now;
      if (!doc) return;
      doc.addEventListener('selectionchange', update);
      doc.addEventListener('scroll', update, { capture: true, passive: true });
      doc.addEventListener('pointerdown', onDown, { capture: true });
    };
    attach();
    const t = window.setInterval(attach, 500);
    window.addEventListener('resize', update);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('resize', update);
      detach();
    };
  }, [frameRef]);

  // A press anywhere else keeps what was typed.
  useEffect(() => {
    if (!picked) return;
    const onDown = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('.comment-popover')) finishRef.current(true);
    };
    // From the next event on: the press that opened the box is still bubbling.
    const t = window.setTimeout(() => document.addEventListener('pointerdown', onDown), 0);
    return () => { window.clearTimeout(t); document.removeEventListener('pointerdown', onDown); };
  }, [picked]);

  if (picked) {
    const left = Math.max(8, Math.min(picked.at.x - POPOVER_WIDTH / 2, window.innerWidth - POPOVER_WIDTH - 8));
    return (
      <div className="comment-popover" style={{ left, top: Math.min(picked.at.y, window.innerHeight - 230), width: POPOVER_WIDTH }}>
        <div className="comment-popover-quote">{picked.quote}</div>
        <textarea
          autoFocus
          className="review-editor-input"
          aria-label="Comment on this passage"
          placeholder={`Added to chat. Comment on it? (optional${window.matchMedia('(hover: none)').matches ? '' : ', ⌘/Ctrl+Enter to save'})`}
          value={text}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); finish(true); }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
          }}
        />
        <div className="review-editor-actions">
          <button type="button" className="review-editor-cancel" onClick={() => finish(false)}>No comment</button>
          <button type="button" className="review-editor-save" onClick={() => finish(true)} disabled={!text.trim()}>Save</button>
        </div>
      </div>
    );
  }
  if (!sel) return null;
  return (
    <SelectionActions
      at={sel.at}
      actions={[{
        ...ADD_TO_CHAT,
        onPick: () => {
          const p = { id: `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, quote: sel.quote, source: source(), at: sel.at };
          // On a phone the box is a bottom sheet, where the toast would cover its buttons.
          const quiet = window.matchMedia('(max-width: 768px)').matches;
          if (!onAddToChat({ id: p.id, quote: p.quote, source: { path: p.source } }, { quiet })) return;
          try { frameRef.current?.contentDocument?.getSelection()?.removeAllRanges(); } catch { /* gone */ }
          setText('');
          setPicked(p);
          setSel(null);
        },
      }]}
    />
  );
}
