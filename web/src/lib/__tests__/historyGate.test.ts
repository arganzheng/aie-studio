import { describe, expect, it } from 'vitest';
import { createHistoryGate } from '../historyGate';

describe('history gate', () => {
  it('lets an older page through when nothing else is going on', () => {
    const g = createHistoryGate();
    const t = g.beginOlder();
    expect(t).not.toBeNull();
    expect(g.olderStillFits(t!)).toBe(true);
  });

  it('asks for no older page while the latest page is being refetched', () => {
    const g = createHistoryGate();
    g.beginRefetch();
    expect(g.beginOlder()).toBeNull();
    g.endRefetch();
    expect(g.beginOlder()).not.toBeNull();
  });

  it('drops an older page that was asked for before a refetch began', () => {
    const g = createHistoryGate();
    const older = g.beginOlder()!;
    g.beginRefetch();
    // Lands during the refetch, or after it: either way it is for the old window.
    expect(g.olderStillFits(older)).toBe(false);
    g.endRefetch();
    expect(g.olderStillFits(older)).toBe(false);
  });

  it('counts only the later of two refetches', () => {
    const g = createHistoryGate();
    const a = g.beginRefetch();
    const b = g.beginRefetch();
    expect(g.isLatestRefetch(a)).toBe(false);
    expect(g.isLatestRefetch(b)).toBe(true);
    g.endRefetch();
    // One is still under way.
    expect(g.beginOlder()).toBeNull();
    g.endRefetch();
    expect(g.beginOlder()).not.toBeNull();
  });
});
