import type { SessionDraft } from '../registry/tabRegistry';
import { createPanelCache } from './panelCache';

// Model: web.KeepDraft — what was typed in a session tab and not sent, kept
// while its panel is taken down (another project is opened, the tab is
// reloaded or closed) and put back when the panel is there again. Per tab, in
// memory only; the draft left longest ago goes first.

export const DRAFT_LIMIT = 50;

export type DraftStore = {
  // The panel goes away: keep what it has, if anything.
  save(tabId: string, draft: SessionDraft): void;
  // The panel is back: its draft, handed out once.
  take(tabId: string): SessionDraft | undefined;
};

// Pure: nothing in it that the user would miss.
export function isEmptyDraft(d: SessionDraft): boolean {
  return !d.text.trim() && d.quotes.length === 0 && d.images.length === 0 && d.files.length === 0 && !d.model;
}

// Pure: an upload does not report to a panel that is gone, so one still under
// way is shown as failed rather than as uploading for ever.
function settled(d: SessionDraft): SessionDraft {
  return { ...d, files: d.files.map((f) => (f.state === 'uploading' ? { ...f, state: 'failed' as const, error: 'Interrupted: add the file again' } : f)) };
}

export function createDraftStore(limit = DRAFT_LIMIT): DraftStore {
  const kept = createPanelCache<SessionDraft>(limit);
  return {
    save(tabId, draft) {
      if (isEmptyDraft(draft)) kept.drop(tabId);
      else kept.put(tabId, settled(draft));
    },
    take(tabId) {
      const draft = kept.get(tabId);
      kept.drop(tabId);
      return draft;
    },
  };
}
