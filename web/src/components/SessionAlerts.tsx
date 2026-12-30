import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  FINISHED_ALERT_MS, MAX_SHOWN_ALERTS, alertHeadline, alertsBottomInset, tucksAway, type SessionEvent,
} from '../lib/sessionAlerts';

// Model: web.SessionAlerts — the pop-up cards, in the bottom-right corner
// above the message box (phones: under the top bar). One per session, newest
// nearest the edge. A "Finished" card puts itself away after a few seconds on
// screen; the session stays unread. Any other card stays until it is opened,
// dismissed, or the user goes to that session on their own. Clicking a card
// jumps to the session.
export type SessionAlertView = { event: SessionEvent; title: string; project: string };

export function SessionAlerts({ alerts, onOpen, onDismiss, onClear }: {
  // Oldest first.
  alerts: SessionAlertView[];
  onOpen: (e: SessionEvent) => void;
  onDismiss: (e: SessionEvent) => void;
  // The cards on screen and those behind "+N more", not the ones put away.
  onClear: (events: SessionEvent[]) => void;
}) {
  // Event ids of the cards that put themselves away.
  const [tucked, setTucked] = useState<ReadonlySet<string>>(new Set());
  const tuck = useCallback((id: string) => setTucked((prev) => new Set(prev).add(id)), []);
  // Nothing goes away under the pointer.
  const [hovered, setHovered] = useState(false);
  const pageVisible = usePageVisible();
  const ref = useRef<HTMLDivElement>(null);
  const pending = alerts.filter((a) => !tucked.has(a.event.id));
  const empty = pending.length === 0;
  // A card removed under the pointer sends no mouseleave.
  useEffect(() => { if (empty) setHovered(false); }, [empty]);
  useBottomInset(ref, !empty);
  if (empty) return null;
  const shown = pending.slice(-MAX_SHOWN_ALERTS).reverse();
  const hidden = pending.length - shown.length;
  return (
    <div
      ref={ref}
      className="session-alerts"
      role="status"
      aria-live="polite"
      onMouseOver={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {shown.map((a) => (
        <AlertCard
          key={a.event.id}
          alert={a}
          paused={hovered || !pageVisible}
          onOpen={(e) => { setHovered(false); onOpen(e); }}
          onDismiss={(e) => { setHovered(false); onDismiss(e); }}
          onTuck={tuck}
        />
      ))}
      {pending.length > 1 && (
        <button type="button" className="session-alerts-clear" onClick={() => onClear(pending.map((a) => a.event))}>
          {hidden > 0 ? `+${hidden} more · ` : ''}Clear all
        </button>
      )}
    </div>
  );
}

function AlertCard({ alert: { event, title, project }, paused, onOpen, onDismiss, onTuck }: {
  alert: SessionAlertView;
  paused: boolean;
  onOpen: (e: SessionEvent) => void;
  onDismiss: (e: SessionEvent) => void;
  onTuck: (id: string) => void;
}) {
  const { id, kind } = event;
  // The full time again after a pause, so a card never vanishes the moment
  // the pointer leaves it or the user comes back to the page.
  useEffect(() => {
    if (paused || !tucksAway(kind)) return undefined;
    const t = setTimeout(() => onTuck(id), FINISHED_ALERT_MS);
    return () => clearTimeout(t);
  }, [paused, kind, id, onTuck]);
  return (
    <div
      className={`session-alert ${kind}`}
      role="button"
      tabIndex={0}
      title="Go to this session"
      onClick={() => onOpen(event)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(event); } }}
    >
      <span className="session-alert-dot" aria-hidden="true" />
      <div className="session-alert-main">
        <div className="session-alert-title">{title}</div>
        <div className="session-alert-sub">
          <span className="session-alert-kind">{alertHeadline(kind)}</span>
          {project && <span> · {project}</span>}
        </div>
      </div>
      <button
        type="button"
        className="session-alert-close"
        title="Dismiss"
        aria-label="Dismiss"
        onClick={(e) => { e.stopPropagation(); onDismiss(event); }}
      >×</button>
    </div>
  );
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

// Keeps --alerts-bottom above the message box and the status row over it (mode,
// model and effort buttons). The box can be dragged taller, and both belong to
// whichever tab is in front.
function useBottomInset(ref: React.RefObject<HTMLDivElement | null>, active: boolean) {
  // Every render: switching tabs re-renders the app and swaps the boxes.
  useLayoutEffect(() => {
    if (!active) return undefined;
    const boxes = [...document.querySelectorAll<HTMLElement>('.chat-input, .chat-status')];
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      const rects = boxes.map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
      el.style.setProperty('--alerts-bottom', `${alertsBottomInset(rects, el.getBoundingClientRect().left, window.innerHeight)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    // The neighbours too: a queued message or an attachment pushes the row up
    // without resizing it, but the message list above gives way.
    new Set(boxes.flatMap((b) => [b, ...(b.parentElement?.children ?? [])])).forEach((el) => ro.observe(el));
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  });
}
