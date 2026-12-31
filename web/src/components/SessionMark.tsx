import type { SessionTone } from '../lib/sessionList';

// Model: web.SessionList — the state mark at the start of every session row,
// always in the same place. States differ in shape as well as color: "!" the
// user is needed, a turning ring it works, a filled ✓ finished and not looked
// at yet, a bare ✓ finished and seen, a clock it waits for something.
const NAMES: Record<SessionTone, string> = {
  awaiting: 'Needs you',
  running: 'Working',
  background: 'Background work running',
  watching: 'Goes on by itself',
  ready: 'Finished, not looked at yet',
  unread: 'Finished, not looked at yet',
  done: 'Done: its last turn is over and you have seen it',
  idle: 'Nothing to do',
};

export function SessionMark({ tone, label }: { tone: SessionTone; label?: string }) {
  const name = label ?? NAMES[tone];
  return (
    <span className={`session-mark ${tone}`} role="img" aria-label={name} title={name}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {tone === 'awaiting' && <><circle cx="8" cy="8" r="7" fill="currentColor" stroke="none" /><path className="session-mark-in" d="M8 4.5v4M8 11.4v.1" /></>}
        {tone === 'running' && <><circle cx="8" cy="8" r="5.5" opacity="0.3" /><path className="session-mark-turn" d="M8 2.5A5.5 5.5 0 0 1 13.5 8" /></>}
        {tone === 'background' && <><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" /></>}
        {tone === 'watching' && <><circle cx="8" cy="8" r="6" strokeWidth="1.6" /><path strokeWidth="1.6" d="M8 5v3.2l2 1.3" /></>}
        {(tone === 'ready' || tone === 'unread') && <><circle cx="8" cy="8" r="7" fill="currentColor" stroke="none" /><path className="session-mark-in" d="m5 8.3 2.1 2.1L11 6" /></>}
        {tone === 'done' && <path d="m3.8 8.6 2.7 2.7 5.7-6.4" />}
        {tone === 'idle' && <circle cx="8" cy="8" r="3" strokeWidth="1.6" />}
      </svg>
    </span>
  );
}
