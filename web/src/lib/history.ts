// Model: web.History — what was asked and answered in every Claude session,
// from the server's own copy of the text (server/src/session-library.ts).
// Pure helpers and the shapes the server answers with.

// auto: written into the conversation by aie-studio (a report, a watch …).
export type HistoryRole = 'user' | 'assistant' | 'auto';
export type HistoryMessage = { id: number; uuid: string; role: HistoryRole; at: number; block: number; text: string };
// cut: `text` is only the start of a long message.
export type HistoryItem = HistoryMessage & { sessionId: string; snippet: string; cut: boolean };
// gone: Claude Code has cleaned the transcript up; the text is what is left.
export type HistorySession = { sessionId: string; projectId: string; title: string; gone: boolean };
export type HistoryPage = {
  items: HistoryItem[];
  sessions: Record<string, HistorySession>;
  next: string | null;
  importing: { done: number; total: number } | null;
};
export type HistoryStretch = { session: HistorySession; messages: HistoryMessage[]; older: string | null; newer: string | null };

// The message as the chat anchors it (SdkPanel msgAnchor); null for one the
// chat does not show as a message.
export function historyAnchor(m: Pick<HistoryMessage, 'role' | 'uuid' | 'block'>): string | null {
  if (m.role === 'auto') return null;
  return m.role === 'user' ? `u:${m.uuid}` : `a:${m.uuid}:${m.block}`;
}

// Pure: `text` in pieces, those that match a word of the query marked.
export function highlightParts(text: string, q: string): { text: string; hit: boolean }[] {
  const terms = [...new Set(q.trim().split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (terms.length === 0 || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(re).map((part, i) => ({ text: part, hit: i % 2 === 1 })).filter((p) => p.text);
}

// Pure: a page added to what is shown; an item already there is not doubled
// (something new was said between the two requests).
export function appendPage(shown: HistoryPage, more: HistoryPage): HistoryPage {
  const have = new Set(shown.items.map((i) => i.id));
  return { ...more, items: [...shown.items, ...more.items.filter((i) => !have.has(i.id))], sessions: { ...shown.sessions, ...more.sessions } };
}
