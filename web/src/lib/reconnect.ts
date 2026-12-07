// Model: web.Reconnect — what a panel does when its connection to the
// server drops and does not come back.
//
// The panels used to give up after three connects in a row that failed,
// which a few seconds without network (0.5 s, 1 s, 2 s apart) was enough
// for: the tab then sat at "Could not reach the session — refresh the tab"
// after the network was long back (seen 2026-12-07). Giving up is meant for
// a server that answers but will not take this connection; a network that is
// down, or a server being restarted, is waited out. So after a failed
// connect, ask the server over plain HTTP what is going on:
//
//   offline       no answer, or the proxy's 502/503/504: keep trying
//   unauthorized  it answers, but we are signed out: stop, say so
//   reachable     it answers and we are signed in, yet the connection
//                 failed: count it; give up after MAX_FAILED_CONNECTS
//
// And when the network comes back (the browser's `online`) or the page is
// shown again, try at once rather than wait for the next timer.

export const MAX_FAILED_CONNECTS = 3;
const MAX_DELAY_MS = 15_000;

export type Reachability = 'offline' | 'unauthorized' | 'reachable';
export type Verdict = 'retry' | 'give-up' | 'signed-out';

// 0.5 s, 1 s, 2 s … at most 15 s apart.
export function reconnectDelay(attempt: number): number {
  return Math.min(500 * 2 ** Math.max(0, attempt), MAX_DELAY_MS);
}

export async function probeServer(fetchImpl: typeof fetch = fetch, online: boolean = typeof navigator === 'undefined' ? true : navigator.onLine): Promise<Reachability> {
  if (!online) return 'offline';
  try {
    const r = await fetchImpl('/api/auth/status', { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) return 'offline';
    const s = (await r.json()) as { required?: boolean; authenticated?: boolean };
    return s.required && !s.authenticated ? 'unauthorized' : 'reachable';
  } catch {
    return 'offline';
  }
}

// After a connect that failed: what to do, and the failure count to keep.
export function afterFailedConnect(reach: Reachability, failed: number, max = MAX_FAILED_CONNECTS): { verdict: Verdict; failed: number } {
  if (reach === 'offline') return { verdict: 'retry', failed };
  if (reach === 'unauthorized') return { verdict: 'signed-out', failed };
  const n = failed + 1;
  return { verdict: n >= max ? 'give-up' : 'retry', failed: n };
}

export const SIGNED_OUT_NOTE = 'Signed out — reload the page to sign in again.';

// Call `wake` when the network comes back or the page is shown again.
export function onNetworkBack(wake: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onOnline = () => wake();
  const onVisible = () => { if (document.visibilityState === 'visible') wake(); };
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
