// Model: web.SdkPanel history — two things fill the panel from the stored
// conversation: a refetch of the latest page (on open, on reconnect, after a
// compaction) and "load older" (scrolling up). They must not overlap:
//  - an older page that lands while a refetch is under way is not in what
//    the panel showed when the refetch began, so the merge takes it for
//    messages that just arrived and puts it AFTER the latest page — the
//    conversation then ends in the middle of an old turn;
//  - an older page asked for before a refetch belongs to the window the
//    refetch replaces: prepending it leaves a gap or a repeat.
// So: no older page is asked for during a refetch, one that was already on
// its way is dropped, and of two refetches only the later one counts.

export type HistoryGate = {
  // A refetch starts; the token says later whether it is still the latest.
  beginRefetch(): number;
  endRefetch(): void;
  isLatestRefetch(token: number): boolean;
  // May an older page be asked for now? Null: not during a refetch.
  beginOlder(): number | null;
  // Is the older page asked for with `token` still for the window shown?
  olderStillFits(token: number): boolean;
};

export function createHistoryGate(): HistoryGate {
  let generation = 0;
  let refetching = 0;
  return {
    beginRefetch() { refetching++; return ++generation; },
    endRefetch() { refetching = Math.max(0, refetching - 1); },
    isLatestRefetch: (token) => token === generation,
    beginOlder: () => (refetching > 0 ? null : generation),
    olderStillFits: (token) => token === generation && refetching === 0,
  };
}
