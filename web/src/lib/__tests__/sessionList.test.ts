import { describe, expect, it } from 'vitest';
import { NO_FILTER, bulkNotice, descendantRows, toggleSelected, childSessions, groupChildren, filterSessions, sessionsByProject, sessionsByStatus, splitEarlier, statusCounts, unreadRowKeys, EARLIER_MS, statusGroupOf, isFiltering, notFoundSessions, openSessionTabs, sessionRowKey, sessionStatus, timeAgo, unstartedElsewhere, type SessionRow } from '../sessionList';
import { alertKey } from '../sessionAlerts';

function row(over: Partial<SessionRow> = {}): SessionRow {
  return { kind: 'claude', sessionId: 's1', projectId: 'p1', title: 'Fix rounding', updatedAt: 1000, live: null, state: null, archived: false, ...over };
}
const none = new Set<string>();

describe('filterSessions', () => {
  const rows = [
    row(),
    row({ sessionId: 's2', title: 'Landing page copy', state: 'running', live: 'sdk' }),
    row({ kind: 'devin', sessionId: 'purrfect-opinion', title: 'Review comments' }),
    row({ sessionId: 's3', title: 'Old experiment', archived: true }),
  ];
  it('hides archived sessions unless asked for them', () => {
    expect(filterSessions(rows, NO_FILTER, none).map((r) => r.sessionId)).toEqual(['s1', 's2', 'purrfect-opinion']);
    expect(filterSessions(rows, { ...NO_FILTER, archived: true }, none).map((r) => r.sessionId)).toEqual(['s3']);
  });
  it('filters by kind', () => {
    expect(filterSessions(rows, { ...NO_FILTER, kind: 'devin' }, none)).toHaveLength(1);
  });
  it('keeps one status group, and counts them all whatever is picked or searched', () => {
    const unread = new Set([sessionRowKey(rows[0])]);
    expect(filterSessions(rows, { ...NO_FILTER, status: 'working' }, unread).map((r) => r.sessionId)).toEqual(['s2']);
    expect(filterSessions(rows, { ...NO_FILTER, status: 'ready' }, unread).map((r) => r.sessionId)).toEqual(['s1']);
    expect(filterSessions(rows, { ...NO_FILTER, status: 'ready' }, none)).toEqual([]);
    expect(statusCounts(rows, { ...NO_FILTER, status: 'ready', query: 'zzz' }, unread, 2000)).toEqual({ 'needs-you': 0, working: 1, ready: 1, other: 1 });
    expect(statusCounts(rows, { ...NO_FILTER, kind: 'devin' }, unread, 2000)).toEqual({ 'needs-you': 0, working: 0, ready: 0, other: 1 });
  });
  it('searches titles (any case) and session id prefixes', () => {
    expect(filterSessions(rows, { ...NO_FILTER, query: 'LANDING' }, none).map((r) => r.sessionId)).toEqual(['s2']);
    expect(filterSessions(rows, { ...NO_FILTER, query: 'purr' }, none).map((r) => r.sessionId)).toEqual(['purrfect-opinion']);
  });
  it('knows when a filter (not a search) is on', () => {
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(isFiltering({ ...NO_FILTER, query: 'x' })).toBe(false);
    expect(isFiltering({ ...NO_FILTER, kind: 'claude' })).toBe(true);
  });
});

describe('sessionRowKey', () => {
  it('matches the key of an alert for the same session', () => {
    const ev = { id: 'e', kind: 'done' as const, projectId: 'p1', sessionId: 's1', title: null, at: 1 };
    expect(alertKey({ ...ev, tabType: 'claude-sdk' })).toBe(sessionRowKey(row()));
    expect(alertKey({ ...ev, tabType: 'session' })).toBe(sessionRowKey(row()));
    expect(alertKey({ ...ev, tabType: 'devin' })).toBe(sessionRowKey(row({ kind: 'devin' })));
  });
});

describe('sessionStatus', () => {
  const now = 1000 + 3 * 3600_000;
  it('ranks waiting over running over not looked at over done', () => {
    expect(sessionStatus(row({ state: 'awaiting' }), true, now)).toEqual({ tone: 'awaiting', label: 'Needs your input' });
    expect(sessionStatus(row({ state: 'running' }), true, now)).toEqual({ tone: 'running', label: 'Running…' });
    expect(sessionStatus(row({ state: 'idle' }), true, now)).toEqual({ tone: 'unread', label: 'Finished · 3 hours ago' });
    expect(sessionStatus(row(), false, now)).toEqual({ tone: 'done', label: '3 hours ago' });
  });
  it('a deliverable is done once looked at and keeps its phrase; a question stays', () => {
    const pr = row({ status: { tone: 'ready', label: 'PR is ready' } });
    expect(sessionStatus(pr, true, now)).toEqual({ tone: 'ready', label: 'PR is ready' });
    expect(sessionStatus(pr, false, now)).toEqual({ tone: 'done', label: 'PR is ready · 3 hours ago' });
    expect(sessionStatus(row({ status: { tone: 'needs-you', label: 'Confirm scope' } }), false, now)).toEqual({ tone: 'awaiting', label: 'Confirm scope' });
    // Looked at, but it goes on by itself: not done.
    expect(sessionStatus({ ...pr, watches: [{ id: 'w', label: 'PR #1 merged' }] }, false, now)).toEqual({ tone: 'watching', label: 'PR is ready · ⏳ PR #1 merged' });
  });
  it('says so when the turn is over but background commands still run', () => {
    expect(sessionStatus(row({ state: 'idle', background: 1 }), false, now)).toEqual({ tone: 'background', label: '1 background task running' });
    // Not "Finished", even with an older alert unread.
    expect(sessionStatus(row({ state: 'idle', background: 2 }), true, now)).toEqual({ tone: 'background', label: '2 background tasks running' });
    // A running turn, a question and what the agent left all outrank it.
    expect(sessionStatus(row({ state: 'running', background: 1 }), false, now).tone).toBe('running');
    expect(sessionStatus(row({ state: 'awaiting', background: 1 }), false, now).tone).toBe('awaiting');
    expect(sessionStatus(row({ state: 'idle', background: 1, status: { tone: 'ready', label: 'PR is ready' } }), true, now)).toEqual({ tone: 'ready', label: 'PR is ready' });
    expect(statusGroupOf('background')).toBe('working');
    expect(filterSessions([row({ state: 'idle', background: 1 })], { ...NO_FILTER, status: 'working' }, none)).toHaveLength(1);
  });
});

describe('timeAgo', () => {
  const now = Date.UTC(2026, 10, 17, 12);
  const ago = (ms: number) => timeAgo(now - ms, now);
  it('words recent times', () => {
    expect(ago(20_000)).toBe('just now');
    expect(ago(5 * 60_000)).toBe('5 min ago');
    expect(ago(3600_000)).toBe('1 hour ago');
    expect(ago(3 * 3600_000)).toBe('3 hours ago');
    expect(ago(30 * 3600_000)).toBe('yesterday');
    expect(ago(7 * 86400_000)).toBe('7 days ago');
    expect(ago(40 * 86400_000)).toBe('last month');
    expect(ago(100 * 86400_000)).toBe('3 months ago');
  });
  it('is empty for an unknown time and never negative', () => {
    expect(timeAgo(0, now)).toBe('');
    expect(timeAgo(now + 5000, now)).toBe('just now');
  });
});

describe('openSessionTabs', () => {
  const rows = [
    row({ sessionId: 'a', title: 'Usage badge', state: 'running', live: 'sdk' }),
    row({ sessionId: 'b', title: 'PR review' }),
    row({ kind: 'devin', sessionId: 'd1', title: 'Docs' }),
    row({ sessionId: 'old', title: 'Dir picker' }),
  ];
  const tabs = [
    { id: 't1', type: 'claude-sdk', resumeId: 'a' },
    { id: 't2', type: 'file' },
    { id: 't3', type: 'session', resumeId: 'b' },
    { id: 't4', type: 'devin', resumeId: 'd1' },
    { id: 't5', type: 'claude-sdk', title: 'Fresh' },
    { id: 't6', type: 'session', resumeId: 'not-listed-yet', title: 'Just started' },
    { id: 't7', type: 'claude-sdk', resumeId: 'a' }, // a second tab on the same session
  ];

  it('maps each listed session to its first open tab', () => {
    const { tabOf } = openSessionTabs({ projectId: 'p1', allRows: rows, tabs });
    expect([...tabOf]).toEqual([
      [sessionRowKey(rows[0]), 't1'],
      [sessionRowKey(rows[1]), 't3'],
      [sessionRowKey(rows[2]), 't4'],
    ]);
  });

  it('lists session tabs with no listed session as pending, in tab order', () => {
    const { pending } = openSessionTabs({ projectId: 'p1', allRows: rows, tabs });
    expect(pending).toEqual([
      { tabId: 't5', kind: 'claude', title: 'Fresh' },
      { tabId: 't6', kind: 'claude', title: 'Just started', sessionId: 'not-listed-yet' },
    ]);
  });

  it('does not confuse a Devin tab with a Claude session of the same id', () => {
    const { tabOf, pending } = openSessionTabs({ projectId: 'p1', allRows: rows, tabs: [{ id: 'x', type: 'devin', resumeId: 'a' }] });
    expect(tabOf.size).toBe(0);
    expect(pending.map((p) => p.tabId)).toEqual(['x']);
  });
});

describe('unstartedElsewhere', () => {
  it('lists the sessions not started yet in the other projects, and only those', () => {
    const projects = [
      { projectId: 'p1', tabs: [{ id: 'here', type: 'claude-sdk' }] },
      { projectId: 'p2', tabs: [{ id: 'new', type: 'claude-sdk', title: 'SDK 10:00' }, { id: 'old', type: 'claude-sdk', resumeId: 'a' }, { id: 'f', type: 'file' }] },
      { projectId: 'p3', tabs: [{ id: 'd', type: 'devin' }] },
    ];
    expect(unstartedElsewhere('p1', projects)).toEqual([
      { projectId: 'p2', tabId: 'new', kind: 'claude', title: 'SDK 10:00' },
      { projectId: 'p3', tabId: 'd', kind: 'devin', title: 'New Devin session' },
    ]);
  });
});

describe('childSessions', () => {
  const rows = [
    row({ sessionId: 'p', title: 'Parent', updatedAt: 50 }),
    row({ sessionId: 'c2', title: 'Second child', parentId: 'p', updatedAt: 30 }),
    row({ sessionId: 'c1', title: 'First child', parentId: 'p', updatedAt: 20 }),
    row({ sessionId: 'orphan', title: 'Orphan', parentId: 'deleted' }),
    row({ kind: 'devin', sessionId: 'p', title: 'Devin with the same id' }),
    row({ sessionId: 'far', title: 'Other project child', projectId: 'p2', parentId: 'p' }),
  ];
  const tabs = [
    { id: 't1', type: 'claude-sdk', resumeId: 'c1' },
    { id: 't2', type: 'claude-sdk', title: 'Child of Parent', parentSessionId: 'p' }, // not started yet
    { id: 't3', type: 'claude-sdk', title: 'Lost', parentSessionId: 'nowhere' },
  ];
  const idx = childSessions({ projectId: 'p1', rows, tabs });

  it('files children under a listed parent, oldest first, unstarted tabs last', () => {
    expect([...idx.childrenOf.keys()]).toEqual(['p']);
    expect(idx.childrenOf.get('p')!.map((c) => [c.row?.sessionId ?? null, c.tabId, c.title])).toEqual([
      ['c1', 't1', 'First child'],
      ['c2', null, 'Second child'],
      [null, 't2', 'Child of Parent'],
    ]);
  });

  it('takes children out of the top level; orphans and other projects stay', () => {
    expect([...idx.childRowKeys].sort()).toEqual(['p1:claude:c1', 'p1:claude:c2']);
    expect([...idx.childTabIds].sort()).toEqual(['t1', 't2']);
  });
});

describe('groupChildren', () => {
  const item = (sessionId: string, over: Partial<SessionRow> = {}) => ({ row: row({ sessionId, ...over }), tabId: null, title: sessionId });
  it('nests a batch under its label where its first member stands, counting the running ones', () => {
    const nodes = groupChildren([
      item('a'),
      item('b', { group: 'Series review', state: 'running', live: 'sdk' }),
      item('c'),
      item('d', { group: 'Series review' }),
      { row: null, tabId: 't9', title: 'New child session' },
    ]);
    expect(nodes.map((n) => (n.kind === 'group' ? `${n.label}:${n.items.map((i) => i.row!.sessionId).join('+')}:${n.total - n.running}/${n.total}` : n.item.row?.sessionId ?? 'pending')))
      .toEqual(['a', 'Series review:b+d:1/2', 'c', 'pending']);
  });
  it('leaves children without a label as they are', () => {
    expect(groupChildren([item('a'), item('b')]).every((n) => n.kind === 'child')).toBe(true);
  });
});

describe('sessionsByProject', () => {
  const projects = new Map([['p1', 'Blog'], ['p2', 'Studio'], ['p3', 'Empty']]);
  const rows = [
    row({ projectId: 'p2', sessionId: 'a', state: 'running' }),
    row({ projectId: 'p1', sessionId: 'b', state: 'awaiting' }),
    row({ projectId: 'p2', sessionId: 'c' }),
    row({ projectId: 'p2', sessionId: 'd', state: 'running' }),
  ];
  it('makes one section per project, in the project list order, rows in the given order', () => {
    const out = sessionsByProject({ projects, rows, unread: none });
    expect(out.map((s) => [s.name, s.rows.map((r) => r.sessionId)])).toEqual([['Blog', ['b']], ['Studio', ['a', 'c', 'd']]]);
  });
  it('counts running, waiting and unread sessions per section', () => {
    const unread = new Set([sessionRowKey(rows[2]), sessionRowKey(rows[1])]);
    const [blog, studio] = sessionsByProject({ projects, rows, unread });
    expect([blog.running, blog.awaiting, blog.unread]).toEqual([0, 1, 1]);
    expect([studio.running, studio.awaiting, studio.unread]).toEqual([2, 0, 1]);
  });
  it('leaves out projects with no rows, except the one asked to keep', () => {
    expect(sessionsByProject({ projects, rows, unread: none, keepEmpty: ['p3'] }).map((s) => s.projectId)).toEqual(['p1', 'p2', 'p3']);
    expect(sessionsByProject({ projects, rows: [], unread: none, keepEmpty: ['p1'] }).map((s) => s.projectId)).toEqual(['p1']);
    expect(sessionsByProject({ projects, rows: [], unread: none, keepEmpty: ['p1', 'not-listed'] }).map((s) => s.projectId)).toEqual(['p1']);
  });
  it('puts rows of a project that is not listed in a section after the listed ones', () => {
    const out = sessionsByProject({ projects, rows: [row({ projectId: 'gone' }), row({ projectId: 'p1' })], unread: none });
    expect(out.map((s) => [s.projectId, s.name])).toEqual([['p1', 'Blog'], ['gone', 'Unknown project']]);
  });
});

describe('sessionsByStatus', () => {
  const now = Date.now();
  const rows = [
    row({ projectId: 'p1', sessionId: 'idle1' }),
    row({ projectId: 'p2', sessionId: 'run', state: 'running' }),
    row({ projectId: 'p1', sessionId: 'ask', state: 'awaiting' }),
    row({ projectId: 'p2', sessionId: 'q', state: 'idle', status: { tone: 'needs-you', label: 'Confirm scope' } }),
    row({ projectId: 'p1', sessionId: 'pr', status: { tone: 'ready', label: 'PR is ready' } }),
    row({ projectId: 'p2', sessionId: 'done' }),
    row({ projectId: 'p2', sessionId: 'idle2' }),
  ];
  it('puts what needs the user first, then working, ready, and the rest, keeping row order', () => {
    const unread = new Set([sessionRowKey(rows[4]), sessionRowKey(rows[5])]);
    const out = sessionsByStatus({ rows, unread, now });
    expect(out.map((s) => [s.id, s.rows.map((r) => r.sessionId)])).toEqual([
      ['needs-you', ['ask', 'q']],
      ['working', ['run']],
      ['ready', ['pr', 'done']],
      ['other', ['idle1', 'idle2']],
    ]);
  });
  it('leaves empty groups out', () => {
    expect(sessionsByStatus({ rows: [rows[0]], unread: new Set(), now }).map((s) => s.id)).toEqual(['other']);
    expect(sessionsByStatus({ rows: [], unread: new Set(), now })).toEqual([]);
  });
  it('a running session with a stale question is working, not waiting', () => {
    const r = row({ state: 'running', status: { tone: 'needs-you', label: 'Old question' } });
    expect(sessionsByStatus({ rows: [r], unread: new Set(), now })[0].id).toBe('working');
    expect(statusGroupOf('unread')).toBe('ready');
  });
});

describe('unreadRowKeys', () => {
  it('joins what the server keeps with the alerts this page just got', () => {
    const out = unreadRowKeys([row({ unread: true }), row({ sessionId: 's2' })], new Set(['p1:claude:s3']));
    expect([...out].sort()).toEqual(['p1:claude:s1', 'p1:claude:s3']);
  });
});

describe('splitEarlier', () => {
  const now = 10 * EARLIER_MS;
  const old = (sessionId: string, over: Partial<SessionRow> = {}) => row({ sessionId, updatedAt: now - EARLIER_MS, ...over });
  const run = (rows: SessionRow[], o: Partial<Parameters<typeof splitEarlier>[1]> = {}) => {
    const r = splitEarlier(rows, { unread: none, now, keep: none, ...o });
    return [r.recent.map((x) => x.sessionId), r.earlier.map((x) => x.sessionId)];
  };
  it('folds only finished, seen sessions that are old enough', () => {
    const ask = old('ask', { status: { tone: 'needs-you', label: 'Confirm scope' } });
    const rows = [old('new', { updatedAt: now - EARLIER_MS + 1 }), old('a'), ask, old('run', { state: 'running' }), old('watch', { watches: [{ id: 'w', label: 'x' }] }), old('pr', { status: { tone: 'ready', label: 'PR is ready' } }), old('unseen'), old('open')];
    expect(run(rows, { unread: new Set([sessionRowKey(rows[6])]), keep: new Set([sessionRowKey(rows[7])]) }))
      .toEqual([['new', 'ask', 'run', 'watch', 'unseen', 'open'], ['a', 'pr']]);
  });
  it('keeps a parent while a session under it has to stay', () => {
    const kid = old('kid', { state: 'running' });
    expect(run([old('p')], { under: () => [kid] })).toEqual([['p'], []]);
    expect(run([old('p')], { under: () => [old('k2')] })).toEqual([[], ['p']]);
  });
});

describe('a session whose worktree was removed, and a tab whose session is not listed', () => {
  const base: SessionRow = { kind: 'claude', sessionId: 's1', projectId: 'p', title: 'T', updatedAt: 0, live: null, state: null, archived: false };

  it('says the worktree was removed, whatever status the session last set', () => {
    const now = 3 * 24 * 3600_000 + 1000;
    const row: SessionRow = { ...base, updatedAt: 1000, worktree: 'old', worktreeGone: true, status: { tone: 'needs-you', label: 'Confirm scope' } as SessionRow['status'] };
    expect(sessionStatus(row, true, now)).toEqual({ tone: 'idle', label: 'Worktree removed · 3 days ago' });
    expect(sessionStatus({ ...row, updatedAt: 0 }, false, now).label).toBe('Worktree removed');
  });

  it('carries the session id of a tab the list has no row for', () => {
    const { pending } = openSessionTabs({ projectId: 'p', allRows: [base], tabs: [
      { id: 't1', type: 'claude-sdk', resumeId: 's1' },
      { id: 't2', type: 'claude-sdk', resumeId: 'gone', title: 'Old' },
      { id: 't3', type: 'claude-sdk' },
    ] });
    expect(pending).toEqual([
      { tabId: 't2', kind: 'claude', title: 'Old', sessionId: 'gone' },
      { tabId: 't3', kind: 'claude', title: 'New session' },
    ]);
  });

  it('calls it not found only after two more fetches of the list', () => {
    const since = new Map<string, number>();
    const pending = [{ tabId: 't2', kind: 'claude' as const, title: 'Old', sessionId: 'gone' }, { tabId: 't3', kind: 'claude' as const, title: 'New session' }];
    expect([...notFoundSessions(pending, 5, since)]).toEqual([]);
    expect([...notFoundSessions(pending, 6, since)]).toEqual([]);
    expect([...notFoundSessions(pending, 7, since)]).toEqual(['gone']);
    // Listed in between (a session that had just started): the count starts again.
    expect([...notFoundSessions([], 8, since)]).toEqual([]);
    expect([...notFoundSessions(pending, 9, since)]).toEqual([]);
  });
});

describe('select mode', () => {
  const r = (sessionId: string, over: Partial<SessionRow> = {}): SessionRow => ({ kind: 'claude', sessionId, projectId: 'p', title: sessionId, updatedAt: 1, live: null, state: null, archived: false, ...over });
  const all = [r('a'), r('b', { parentId: 'a' }), r('c', { parentId: 'b' }), r('d'), r('e', { parentId: 'a', projectId: 'other' }), r('f', { kind: 'devin', parentId: 'a' })];
  const ids = (s: ReadonlySet<string>) => [...s].map((k) => k.split(':').pop()).sort();

  it('finds every session under one, in its own project', () => {
    expect(descendantRows(all, all[0]).map((x) => x.sessionId)).toEqual(['b', 'c']);
    expect(descendantRows(all, all[3])).toEqual([]);
  });

  it('ticks and unticks a session together with the children under it', () => {
    const on = toggleSelected(new Set(), all, all[0]);
    expect(ids(on)).toEqual(['a', 'b', 'c']);
    // A child can then be changed on its own.
    const less = toggleSelected(on, all, all[2]);
    expect(ids(less)).toEqual(['a', 'b']);
    // Unticking the parent unticks what is under it.
    expect(ids(toggleSelected(less, all, all[0]))).toEqual([]);
  });

  it('says what was done and what was skipped, by reason', () => {
    const t = { projectId: 'p', kind: 'claude' as const, sessionId: 'x' };
    expect(bulkNotice('archive', { done: [t], skipped: [] })).toBe('Archived 1 session.');
    expect(bulkNotice('delete', { done: [t, t], skipped: [{ ...t, reason: 'it is running' }, { ...t, reason: 'it is running' }, { ...t, reason: 'not found' }] }))
      .toBe('Deleted 2 sessions. Skipped 3: 2 it is running, 1 not found.');
  });
});
