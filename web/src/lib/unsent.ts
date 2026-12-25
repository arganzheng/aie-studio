// Model: web.UnsentMessages — what the user sent and the server has not said
// it has. A connection can be dead for up to a minute before the page knows;
// a message written then used to vanish with it. Each one is kept here until
// the server echoes its id, sent again on the next connection (the server
// drops repeats by id), and shown as "not delivered" when that did not help.
// Kept in sessionStorage per session, so it outlives the panel and a reload.

export type UnsentImage = { mediaType: string; data: string };
export type Unsent = {
  id: string;
  text: string;
  images: UnsentImage[];
  mode: 'now' | 'queue' | 'interrupt';
  // When the user sent it.
  at: number;
  state: 'sending' | 'failed';
};

/** On a live connection, no answer for this long means it did not arrive. */
export const ACK_TIMEOUT_MS = 20_000;
/** Older than this, the user decides: it may no longer be what they want. */
export const MAX_AUTO_RESEND_AGE_MS = 30 * 60_000;

export function newMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  let s = '';
  while (s.length < 32) s += Math.random().toString(36).slice(2);
  return s.slice(0, 32);
}

// Pure: without the messages the server has.
export function acknowledged(items: readonly Unsent[], ids: Iterable<string>): Unsent[] {
  const have = new Set(ids);
  return items.some((x) => have.has(x.id)) ? items.filter((x) => !have.has(x.id)) : (items as Unsent[]);
}

export function markFailed(items: readonly Unsent[], ids?: Iterable<string>): Unsent[] {
  const which = ids ? new Set(ids) : null;
  return items.map((x) => (x.state === 'sending' && (!which || which.has(x.id)) ? { ...x, state: 'failed' } : x));
}

// Pure: on a new connection — which to send again, and the list after it.
export function forReconnect(items: readonly Unsent[], now: number): { items: Unsent[]; resend: Unsent[] } {
  const next = items.map((x): Unsent => (x.state === 'sending' && now - x.at > MAX_AUTO_RESEND_AGE_MS ? { ...x, state: 'failed' } : x));
  return { items: next, resend: next.filter((x) => x.state === 'sending') };
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const memory = new Map<string, Unsent[]>();
const keyOf = (sessionId: string) => `aie.unsent.${sessionId}`;

function browserStore(): Store | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

function isUnsent(x: any): x is Unsent {
  return !!x && typeof x.id === 'string' && typeof x.text === 'string' && Array.isArray(x.images) && typeof x.at === 'number'
    && (x.state === 'sending' || x.state === 'failed') && (x.mode === 'now' || x.mode === 'queue' || x.mode === 'interrupt');
}

export function loadUnsent(sessionId: string, store: Store | null = browserStore()): Unsent[] {
  const kept = memory.get(sessionId);
  if (kept) return kept;
  try {
    const v = JSON.parse(store?.getItem(keyOf(sessionId)) ?? '[]');
    return Array.isArray(v) ? v.filter(isUnsent) : [];
  } catch { return []; }
}

export function saveUnsent(sessionId: string, items: Unsent[], store: Store | null = browserStore()): void {
  if (items.length) memory.set(sessionId, items); else memory.delete(sessionId);
  try {
    if (items.length) store?.setItem(keyOf(sessionId), JSON.stringify(items));
    else store?.removeItem(keyOf(sessionId));
  } catch {
    // Too big for the browser's store (images): it still outlives the panel.
    try { store?.removeItem(keyOf(sessionId)); } catch {}
  }
}

/** Test hook: forget what this page load holds, as a reload does. */
export function _forgetMemory(): void { memory.clear(); }
