import net from 'node:net';
import { getShownPages, listUserIds, putShownPages, type ShownPage, type ShownPages } from './store.js';

// Model: web.PreviewView — the pages each session's agent has open in the
// user's side panel (show_preview), one per port, however many. Kept so a user
// who wasn't looking still gets them all, and so they go away by themselves:
// once a page's server has stopped, its record is dropped and the viewers are
// told, which closes its tab.

// A server is looked for every PROBE_EVERY_MS and taken as stopped after
// MISSES_TO_STOP misses in a row (45 to 60 s), so one that only restarts keeps
// its tab.
export const PROBE_EVERY_MS = 15_000;
export const MISSES_TO_STOP = 4;

// Read once per user, then changed in place: whoever reads it gets the latest.
const byUser = new Map<string, Promise<ShownPages>>();
function pagesOfUser(uid: string): Promise<ShownPages> {
  let p = byUser.get(uid);
  if (!p) {
    p = getShownPages(uid).catch((e) => { console.error('[shown-pages] load failed:', e); return {}; });
    byUser.set(uid, p);
  }
  return p;
}
function save(uid: string, all: ShownPages): Promise<void> {
  return putShownPages(uid, all).catch((e) => console.error('[shown-pages] save failed:', e));
}

export async function shownPagesOf(uid: string, sid: string): Promise<ShownPage[]> {
  return (await pagesOfUser(uid))[sid] ?? [];
}
export async function allShownPages(uid: string): Promise<ShownPages> {
  return pagesOfUser(uid);
}

// The agent opened a page: the port's record moves to the end (the newest).
// `at` only ever grows within a session: a viewer opens what is newer than the
// last page it opened.
export async function rememberShownPage(uid: string, sid: string, page: { port: number; path: string }, now = Date.now()): Promise<ShownPage> {
  const all = await pagesOfUser(uid);
  const had = all[sid] ?? [];
  const shown = { ...page, at: Math.max(now, (had.at(-1)?.at ?? 0) + 1) };
  all[sid] = [...had.filter((p) => p.port !== page.port), shown];
  misses.delete(page.port);
  await save(uid, all);
  return shown;
}

// claude gave the session a new id.
export async function moveShownPages(uid: string, oldId: string, newId: string): Promise<void> {
  const all = await pagesOfUser(uid);
  if (!all[oldId] || oldId === newId) return;
  all[newId] = all[oldId];
  delete all[oldId];
  await save(uid, all);
}
export async function forgetShownPages(uid: string, sid: string): Promise<void> {
  const all = await pagesOfUser(uid);
  if (!all[sid]) return;
  delete all[sid];
  await save(uid, all);
}

// Is something listening on this port of this machine? Only a refusal says
// no: a server too busy to answer is still there.
export function portIsUp(port: number, timeoutMs = 1500): Promise<boolean> {
  const listening = (host: string) => new Promise<boolean>((resolve) => {
    const s = net.connect({ host, port });
    const done = (up: boolean) => { s.destroy(); resolve(up); };
    s.setTimeout(timeoutMs, () => done(true));
    s.on('connect', () => done(true));
    // EADDRNOTAVAIL & co.: this machine has no IPv6 loopback.
    s.on('error', (e: NodeJS.ErrnoException) => done(host === '127.0.0.1' && e.code !== 'ECONNREFUSED'));
  });
  return Promise.all([listening('127.0.0.1'), listening('::1')]).then((r) => r.some(Boolean));
}

// Misses in a row, by port.
const misses = new Map<number, number>();

// One look at every page's server. Returns the sessions that lost a page.
export async function sweepShownPages(isUp: (port: number) => Promise<boolean> = portIsUp): Promise<Array<{ uid: string; sid: string }>> {
  const users = await Promise.all([...byUser].map(async ([uid, p]) => ({ uid, all: await p })));
  const ports = new Set(users.flatMap((u) => Object.values(u.all).flat().map((p) => p.port)));
  for (const port of misses.keys()) if (!ports.has(port)) misses.delete(port);
  const stopped = new Set<number>();
  await Promise.all([...ports].map(async (port) => {
    if (await isUp(port)) { misses.delete(port); return; }
    const n = (misses.get(port) ?? 0) + 1;
    misses.set(port, n);
    if (n >= MISSES_TO_STOP) stopped.add(port);
  }));
  const changed: Array<{ uid: string; sid: string }> = [];
  for (const { uid, all } of users) {
    let any = false;
    for (const [sid, pages] of Object.entries(all)) {
      // misses: shown again since it was found stopped.
      const kept = pages.filter((p) => !stopped.has(p.port) || !misses.has(p.port));
      if (kept.length === pages.length) continue;
      if (kept.length) all[sid] = kept; else delete all[sid];
      changed.push({ uid, sid });
      any = true;
    }
    if (any) await save(uid, all);
  }
  return changed;
}

// Read every user's pages before anything is served: the first read also takes
// over what an earlier version kept in the session meta.
export async function loadShownPages(): Promise<void> {
  await Promise.all((await listUserIds()).map(pagesOfUser));
}

export function startShownPagesSweep(onChange: (uid: string, sid: string) => void): void {
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    void sweepShownPages()
      .then((changed) => { for (const c of changed) onChange(c.uid, c.sid); })
      .catch((e) => console.error('[shown-pages] sweep failed:', e))
      .finally(() => { running = false; });
  }, PROBE_EVERY_MS).unref();
}
