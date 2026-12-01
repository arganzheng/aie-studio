// Model: web.SdkPanel history — what a chat panel showed when it was taken
// down (its project left, its tab closed), so that opening the session again
// shows the conversation at once and refreshes it behind, instead of a blank
// "Loading history…". In memory only; the session left longest ago goes first.

export const PANEL_CACHE_LIMIT = 12;

export type PanelCache<T> = {
  get(key: string): T | undefined;
  put(key: string, value: T): void;
  drop(key: string): void;
  size(): number;
};

export function createPanelCache<T>(limit = PANEL_CACHE_LIMIT): PanelCache<T> {
  const map = new Map<string, T>(); // oldest first
  return {
    get: (key) => map.get(key),
    put(key, value) {
      map.delete(key);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value as string);
    },
    drop(key) { map.delete(key); },
    size: () => map.size,
  };
}

export const panelCacheKey = (projectId: string, sessionId: string) => `${projectId}/${sessionId}`;

export type CachedMsg = { id: string; role: string; uuid?: string; blockIdx?: number; toolUseId?: string };

// What names a message in the stored conversation; null: nothing does.
function stableKey(m: CachedMsg): string | null {
  if (m.toolUseId) return `t:${m.toolUseId}`;
  if (m.uuid) return `${m.role}:${m.uuid}:${m.blockIdx ?? ''}`;
  return null;
}

// Pure: the latest page, just fetched, joined to the older pages the cached
// panel had loaded. `fetched` is the truth for what it covers. The older
// pages are kept only when the page's first message is among the cached ones
// (no gap between them); null `older` = show the page alone. Messages shown
// already keep their id, so an opened tool call stays open.
export function joinCached<M extends CachedMsg>(cached: readonly M[], fetched: readonly M[]): { older: M[] | null; page: M[] } {
  const at = new Map<string, number>();
  cached.forEach((m, i) => { const k = stableKey(m); if (k && !at.has(k)) at.set(k, i); });
  const firstKey = fetched.length ? stableKey(fetched[0]) : null;
  const cut = firstKey === null ? undefined : at.get(firstKey);
  const older = cut === undefined ? null : cached.slice(0, cut);
  const used = new Set(older?.map((m) => m.id) ?? []);
  const page = fetched.map((m) => {
    const k = stableKey(m);
    const i = k === null ? undefined : at.get(k);
    const id = i === undefined ? undefined : cached[i].id;
    if (id === undefined || used.has(id)) return m;
    used.add(id);
    return { ...m, id };
  });
  return { older, page };
}

type TabLike = { id: string; type: string; resumeId?: string; initialPrompt?: string };

// Pure: the tabs to keep mounted when a project is opened again. Its stored
// sessions are left for when they are clicked, so one switch does not load
// them all at once; other tabs, and sessions not stored yet, stay as they were.
export function mountedOnProjectOpen(visited: ReadonlySet<string>, tabs: readonly TabLike[]): Set<string> {
  const next = new Set(visited);
  for (const t of tabs) {
    if ((t.type === 'session' || t.type === 'claude-sdk' || t.type === 'devin') && t.resumeId && !t.initialPrompt) next.delete(t.id);
  }
  return next;
}
