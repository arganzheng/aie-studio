import { describe, expect, it } from 'vitest';
import { FOLLOW, ROOT, activate, activeTab, addLauncher, closeTab, defaultSideState, openTab, parseSideState, ownWant, pick, remember, closeGone, mergePages, parseShownPages, syncPages, tabOwner, visibleTabs, withoutFolderTabs, type SideState } from '../sidePanel';

const ids = () => { let n = 0; return () => `t${++n}`; };

describe('side panel tabs', () => {
  it('starts with Changes following the session, plus Review when it is on', () => {
    expect(defaultSideState(false, ids())).toEqual({ tabs: [{ id: 't1', kind: 'changes', target: FOLLOW }], active: 't1' });
    expect(defaultSideState(true, ids()).tabs.map((t) => t.kind)).toEqual(['changes', 'review']);
  });

  it('hides Review tabs while Review is off', () => {
    const s = { ...defaultSideState(true, ids()), active: 't2' };
    expect(visibleTabs(s, false).map((t) => t.id)).toEqual(['t1']);
    expect(activeTab(s, false)?.id).toBe('t1');
    expect(activeTab(s, true)?.id).toBe('t2');
  });

  it('openTab focuses an existing tab or adds one after the active tab', () => {
    const next = ids();
    let s = defaultSideState(true, next);
    s = openTab(s, { kind: 'review' }, next);
    expect(s.active).toBe('t2');
    s = activate(s, 't1');
    s = openTab(s, { kind: 'changes', target: 'wt-a' }, next);
    expect(s.tabs.map((t) => t.id)).toEqual(['t1', 't3', 't2']);
    expect(s.active).toBe('t3');
    expect(openTab(s, { kind: 'changes', target: 'wt-a' }, next).tabs).toHaveLength(3);
  });

  it('a launcher becomes the tool picked from it, or yields to an open one', () => {
    const next = ids();
    let s = addLauncher(defaultSideState(false, next), next);
    expect(s.active).toBe('t2');
    const picked = pick(s, 't2', { kind: 'changes', target: ROOT });
    expect(picked.tabs[1]).toEqual({ id: 't2', kind: 'changes', target: ROOT });
    const dup = pick(s, 't2', { kind: 'changes', target: FOLLOW });
    expect(dup).toEqual({ tabs: [{ id: 't1', kind: 'changes', target: FOLLOW }], active: 't1' });
  });

  it('closing the active tab activates its right neighbour, else the left', () => {
    const next = ids();
    let s = addLauncher(addLauncher(defaultSideState(false, next), next), next);
    s = activate(s, 't2');
    expect(closeTab(s, 't2').active).toBe('t3');
    expect(closeTab(s, 't3').active).toBe('t2');
    expect(closeTab(closeTab(closeTab(s, 't1'), 't2'), 't3')).toEqual({ tabs: [], active: null });
  });

  it('reads stored state and drops what it does not know', () => {
    const raw = JSON.stringify({ tabs: [{ id: 'a', kind: 'changes', target: 'x' }, { id: 'b', kind: 'weird' }, { id: 'c', kind: 'review' }], active: 'c' });
    expect(parseSideState(raw, true)).toEqual({ tabs: [{ id: 'a', kind: 'changes', target: 'x' }, { id: 'c', kind: 'review' }], active: 'c' });
    expect(parseSideState('nope', false).tabs.map((t) => t.kind)).toEqual(['changes']);
  });
});

describe('tabs that belong to a session', () => {
  // Changes (shared) + A's preview + a side chat about B.
  const base = (): SideState => ({
    tabs: [
      { id: 'c', kind: 'changes', target: FOLLOW },
      { id: 'pa', kind: 'preview', port: 5000, path: '/', owner: 'A' },
      { id: 'bb', kind: 'btw', sessionId: 'B', label: 'B' },
      { id: 'pu', kind: 'preview', port: 6000, path: '/' },
    ],
    active: 'pa',
  });
  it("show only in their session; shared ones everywhere", () => {
    expect(visibleTabs(base(), false, false, 'A').map((t) => t.id)).toEqual(['c', 'pa', 'pu']);
    expect(visibleTabs(base(), false, false, 'B').map((t) => t.id)).toEqual(['c', 'bb', 'pu']);
    expect(visibleTabs(base(), false, false, null).map((t) => t.id)).toEqual(['c', 'pu']);
    expect(tabOwner(base().tabs[1])).toBe('A');
  });
  it("another session's tab in front falls back to a shared one", () => {
    expect(activeTab(base(), false, false, 'A')?.id).toBe('pa');
    expect(activeTab(base(), false, false, 'B')?.id).toBe('c');
  });
  it('each session comes back to the tab it had in front', () => {
    let s = remember(base(), 'A');
    s = remember(activate(s, 'bb'), 'B');
    expect(s.activeBy).toEqual({ A: 'pa', B: 'bb' });
    expect(activeTab(s, false, false, 'A')?.id).toBe('pa');
    expect(activeTab(s, false, false, 'B')?.id).toBe('bb');
    // A session never remembers a tab it cannot see.
    expect(remember(activate(s, 'bb'), 'A').activeBy?.A).toBe('pa');
  });
  it('the same port shown by two sessions is two tabs', () => {
    const s = openTab(base(), { kind: 'preview', port: 5000, path: '/', owner: 'B' }, () => 'pb');
    expect(s.tabs.map((t) => t.id)).toContain('pb');
    expect(openTab(s, { kind: 'preview', port: 5000, path: '/x', owner: 'A' }).active).toBe('pa');
  });
  it('keeps owner and activeBy across a reload, dropping stale entries', () => {
    const raw = JSON.stringify({ ...base(), activeBy: { A: 'pa', B: 'gone' } });
    const s = parseSideState(raw, false);
    expect(s.tabs[1]).toEqual({ id: 'pa', kind: 'preview', port: 5000, path: '/', owner: 'A' });
    expect(s.activeBy).toEqual({ A: 'pa' });
  });
  it('a preview opened from "+" belongs to the session in front', () => {
    expect(ownWant({ kind: 'preview', port: 7000, path: '/' }, 'B')).toEqual({ kind: 'preview', port: 7000, path: '/', owner: 'B' });
    expect(ownWant({ kind: 'preview', port: 7000, path: '/' }, null)).toEqual({ kind: 'preview', port: 7000, path: '/' });
    expect(ownWant({ kind: 'files' }, 'B')).toEqual({ kind: 'files' });
  });
  it('closing a tab keeps what the sessions remembered', () => {
    const s = closeTab(remember(base(), 'A'), 'pu');
    expect(s.activeBy).toEqual({ A: 'pa' });
  });
});

describe('syncPages (show_preview, live or replayed)', () => {
  let n = 0;
  const id = () => `t${n++}`;
  const base = (): SideState => ({ tabs: [{ id: 'c', kind: 'changes', target: FOLLOW }], active: 'c' });
  const page = (port: number, at: number, path = '/') => ({ port, path, at });
  const all = (...pages: ReturnType<typeof page>[]) => ({ pages, full: true });
  const ports = (s: SideState) => s.tabs.flatMap((t) => (t.kind === 'preview' ? [t.port] : []));

  it('opens a page once per showing; the same list again changes nothing', () => {
    const a = syncPages(base(), 's1', all(page(5001, 100)), id)!;
    const tab = a.tabs.find((t) => t.kind === 'preview')!;
    expect(tab).toMatchObject({ port: 5001, owner: 's1', byClaude: true });
    expect(a.active).toBe(tab.id);
    expect(a.shownBy).toEqual({ s1: 100 });
    expect(syncPages(a, 's1', all(page(5001, 100)), id)).toBeNull();
  });

  it('gives each port a tab of its own, the last one shown in front', () => {
    const a = syncPages(base(), 's1', all(page(5001, 100)), id)!;
    const b = syncPages(a, 's1', all(page(5001, 100), page(5002, 200, '/x')), id)!;
    expect(ports(b)).toEqual([5001, 5002]);
    expect(b.tabs.find((t) => t.id === b.active)).toMatchObject({ port: 5002, path: '/x' });
  });

  it('opens all the pages shown while away, whatever their order, the newest in front', () => {
    const many = Array.from({ length: 12 }, (_, i) => page(5000 + i, 100 + i));
    const a = syncPages(base(), 's1', all(...[...many].reverse()), id)!;
    expect(ports(a)).toEqual(many.map((p) => p.port));
    expect(a.tabs.find((t) => t.id === a.active)).toMatchObject({ port: 5011 });
    expect(a.shownBy).toEqual({ s1: 111 });
  });

  it('reuses the tab of a port shown again, at the new path', () => {
    const a = syncPages(base(), 's1', all(page(5001, 100), page(5002, 200)), id)!;
    const b = syncPages(a, 's1', all(page(5002, 200), page(5001, 300, '/new')), id)!;
    expect(ports(b)).toEqual([5001, 5002]);
    expect(b.tabs.find((t) => t.id === b.active)).toMatchObject({ port: 5001, path: '/new' });
  });

  it('a tab the user closed stays closed on a replay and when another page is shown', () => {
    const a = syncPages(base(), 's1', all(page(5001, 100), page(5002, 200)), id)!;
    const closed = closeTab(a, a.tabs.find((t) => t.kind === 'preview' && t.port === 5001)!.id);
    expect(syncPages(closed, 's1', all(page(5001, 100), page(5002, 200)), id)).toBeNull();
    expect(ports(syncPages(closed, 's1', all(page(5001, 100), page(5002, 200), page(5003, 300)), id)!)).toEqual([5002, 5003]);
    // Also after a reload of the app.
    expect(syncPages(parseSideState(JSON.stringify(closed), false), 's1', all(page(5001, 100), page(5002, 200)), id)).toBeNull();
  });

  it("closes Claude's tabs whose server stopped; not the user's, nor another session's", () => {
    const s: SideState = { tabs: [
      { id: 'u', kind: 'preview', port: 3000, path: '/', owner: 's1' },
      { id: 'a', kind: 'preview', port: 5001, path: '/', owner: 's1', byClaude: true },
      { id: 'b', kind: 'preview', port: 5002, path: '/', owner: 's1', byClaude: true },
      { id: 'o', kind: 'preview', port: 5001, path: '/', owner: 's2', byClaude: true },
    ], active: 'a', shownBy: { s1: 200 } };
    expect(syncPages(s, 's1', all(page(5002, 200)), id)!.tabs.map((t) => t.id)).toEqual(['u', 'b', 'o']);
    expect(syncPages(s, 's1', all(), id)!.tabs.map((t) => t.id)).toEqual(['u', 'o']);
    // Only part of the list: nothing is known to be gone.
    expect(syncPages(s, 's1', { pages: [], full: false }, id)).toBeNull();
  });

  it("showing a page on a port the user has open focuses the user's tab, which stays theirs", () => {
    const s: SideState = { tabs: [{ id: 'u', kind: 'preview', port: 3000, path: '/', owner: 's1' }], active: null };
    const b = syncPages(s, 's1', all(page(3000, 1, '/a')), id)!;
    expect(b).toMatchObject({ active: 'u', tabs: [{ path: '/a' }] });
    expect(syncPages(b, 's1', all(), id)).toBeNull();
  });

  it('a page of Claude\'s the user picks from "+" becomes theirs and no longer closes', () => {
    const a = addLauncher(syncPages(base(), 's1', all(page(5001, 100)), id)!, () => 'L');
    const mine = pick(a, 'L', ownWant({ kind: 'preview', port: 5001, path: '/' }, 's1'));
    expect(ports(mine)).toEqual([5001]);
    expect(syncPages(mine, 's1', all(), id)).toBeNull();
    expect(syncPages(openTab(a, ownWant({ kind: 'preview', port: 5001, path: '/' }, 's1')), 's1', all(), id)).toBeNull();
  });

  it('closeGone drops what sessions left behind, and leaves sessions not known alone', () => {
    const s: SideState = { tabs: ['s1', 's2', 's3'].map((owner) => ({ id: owner, kind: 'preview' as const, port: 5001, path: '/', owner, byClaude: true })), active: 's1' };
    const known: Record<string, ReturnType<typeof page>[] | null> = { s1: [], s2: [page(5001, 1)], s3: null };
    expect(closeGone(s, (o) => known[o]).tabs.map((t) => t.id)).toEqual(['s2', 's3']);
  });

  it('keeps shownBy across a reload', () => {
    const a = syncPages(base(), 's1', all(page(5001, 100)), id)!;
    expect(parseSideState(JSON.stringify(a), false).shownBy).toEqual({ s1: 100 });
  });

  it('mergePages: a full list replaces, one page is added or updated', () => {
    const had = all(page(5001, 1), page(5002, 2));
    expect(mergePages(had, all(page(5002, 2)))).toEqual(all(page(5002, 2)));
    expect(mergePages(had, { pages: [page(5001, 3, '/n')], full: false })).toEqual(all(page(5002, 2), page(5001, 3, '/n')));
    expect(mergePages(undefined, { pages: [page(5001, 3)], full: false })).toEqual({ pages: [page(5001, 3)], full: false });
  });

  it('parseShownPages drops malformed pages', () => {
    expect(parseShownPages([page(5001, 1), page(80, 1), { port: 5002, path: 'x', at: 1 }, { port: 5003, path: '/' }, null])).toEqual([page(5001, 1)]);
    expect(parseShownPages(undefined)).toEqual([]);
  });
});

describe('withoutFolderTabs (server.NoProject)', () => {
  it('leaves out the tabs about a project folder, keeps the rest', () => {
    const s = { tabs: [{ id: 'a', kind: 'changes', target: '@follow' }, { id: 'b', kind: 'files' }, { id: 'c', kind: 'terminal', term: 't' }, { id: 'd', kind: 'progress' }], active: 'a' } as SideState;
    const out = withoutFolderTabs(s);
    expect(out.tabs.map((t) => t.id)).toEqual(['d']);
    expect(activeTab(out, false, true)?.id).toBe('d');
  });
});

describe('file tabs', () => {
  it('one per file and session, shown only in that session, and kept', () => {
    const next = ids();
    let s = openTab(defaultSideState(false, next), ownWant({ kind: 'file', path: 'docs/a.md' }, 's1'), next);
    s = openTab(s, ownWant({ kind: 'file', path: 'docs/a.md' }, 's1'), next);
    expect(s.tabs).toHaveLength(2);
    s = openTab(s, ownWant({ kind: 'file', path: 'docs/a.md' }, 's2'), next);
    expect(s.tabs).toHaveLength(3);
    expect(visibleTabs(s, false, false, 's1').map((t) => t.id)).toEqual(['t1', 't2']);
    expect(parseSideState(JSON.stringify(s), false).tabs).toEqual(s.tabs);
    expect(parseSideState(JSON.stringify({ tabs: [{ id: 'x', kind: 'file', path: '' }] }), false).tabs).toEqual([]);
  });
});
