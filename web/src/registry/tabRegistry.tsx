import type { ReactNode } from 'react';
import type { Project, Settings, Tab, TabRef } from '../types';
import type { NewComment } from '../components/CommentComposer';
import type { NewBookmark } from '../components/BookmarkButton';
import type { CommentMark } from '../lib/review';

export type ExportApi = { open: () => void; canExport: boolean };

// What a session panel exposes to App. reveal (model: web.RevealMessage):
// scroll to a message anchor — resolves true once it is on screen, false if
// it isn't in this session (even after paging back through history).
// insertPrompt (model: web.InsertBatchPrompt): put a composed Batch prompt in
// the input box without sending it. addQuotes (model: web.AddToChat): show
// quoted passages as cards above the input.
import type { TabActivity } from '../lib/tabActivity';
import type { ChatQuote } from '../lib/addToChat';
import type { SessionPages } from '../lib/sidePanel';
import type { SideFocus } from '../lib/messageActions';
import type { ImageAttachment } from '../lib/imageAttachments';
import type { FileAttachment } from '../lib/fileAttachments';
export type { TabActivity };

export type SessionPanelApi = {
  reveal: (anchor: string) => Promise<boolean>;
  insertPrompt: (text: string, batchId?: string) => void;
  addQuotes: (quotes: ChatQuote[]) => void;
  // Model: web.NewSessionBar / web.KeepDraft — what the tab has that is not
  // sent yet, to carry to the tab that replaces it or to put back later.
  getDraft: () => SessionDraft;
  putDraft: (d: SessionDraft) => void;
};

// files: the uploaded files waiting to be sent (they were uploaded into the
// project, so they do not go to another one). model: the one picked in this tab, if any.
export type SessionDraft = { text: string; quotes: ChatQuote[]; images: readonly ImageAttachment[]; files: readonly FileAttachment[]; model: string | null };

// Context passed to every tab renderer. New callbacks belong here (add once,
// all registered kinds can opt into using them).
export type TabRenderContext = {
  tab: Tab;
  project: Project;
  settings: Settings;
  updateTabs: (updater: (tabs: Tab[]) => Tab[]) => void;
  // Append a new tab to the current project and activate it. Panels that
  // want to launch e.g. a Claude session with an initialPrompt go through
  // this instead of hand-rolling updateTabs + activation.
  openTab: (tab: Tab) => void;
  updateSettings: (next: Settings) => void;
  registerExportApi: (api: ExportApi | null) => void;
  // Model: web.CommentOnSelection. The panel supplies
  // text + quote + its stable message anchor (if any); App fills in the tab
  // origin and files the comment into the current Batch. Returns a short
  // status string for the panel to toast, or null when nothing needs saying.
  addComment: (c: NewComment) => string | null;
  // Anchored comments in this tab's session (model: web.HighlightQuotes), so
  // the panel can outline those messages and paint the quotes.
  commentMarks: readonly CommentMark[];
  // Model: web.BookmarkMessage. ☆ on a message: the panel supplies anchor +
  // label, App adds the tab origin and toggles the Bookmark. Returns a status
  // for the panel to toast, or null.
  toggleBookmark: (b: NewBookmark) => string | null;
  // Anchors bookmarked in this tab's session, so the panel can show ★.
  bookmarkedAnchors: ReadonlySet<string>;
  // Model: web.ViewQuoteComments. Bring this comment's row into view in the
  // Review panel (expanding the column / opening the mobile drawer).
  focusComment: (commentId: string) => void;
  // Model: web.AddToChat from a tab that has no prompt input of its own (the
  // file viewer). App adds the quote as a card to the input of the session
  // the user was last in and toasts where it went.
  addToChat: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
  // Model: web.InsertBatchPrompt. The panel reports that a prompt carrying
  // this Batch was actually sent.
  markBatchSent: (batchId: string) => void;
  // Register on mount / null on unmount so JumpToComment / SendBatch can
  // reach this tab's panel.
  registerPanelApi: (api: SessionPanelApi | null) => void;
  // Model: web.NewSessionBar — shown above a blank session's input until its
  // first message. Only given to the tab it is for.
  newSessionBar?: ReactNode;
  // Model: web.MoveSessionBar — in its place once a No Project session has begun.
  moveSessionBar?: ReactNode;
  // Model: web.ObserveTab → web.RevealMessage. Activate (or open) the session
  // tab identified by `origin` and scroll it to `anchor`, same path as
  // JumpToComment.
  revealInSession: (origin: TabRef, anchor: string) => void;
  // Model: web.TabActivityMarkers. Session panels report whether they are
  // generating / waiting on the user; null on unmount. App turns this into
  // the TabBar markers.
  reportActivity: (activity: TabActivity | null) => void;
  // Model: TabKindRegistry / web.CloseTab. Register on mount / null on
  // unmount; CloseTab asks the guard first and aborts when it returns false
  // (EditorPanel uses it to confirm discarding unsaved changes).
  registerCloseGuard: (guard: (() => boolean) | null) => void;
  // Model: SideChat (/btw) — open the side chat about a Claude session and ask.
  openSideChat?: (sessionId: string, label: string, question: string, focus?: SideFocus) => void;
  // Model: web.SidePanel — show (or focus) a session tool tab beside the chat.
  openSideTool?: (kind: 'progress' | 'artifacts') => void;
  // Model: web.SideFile — a file link in a conversation: beside the chat.
  openSideFile: (path: string, line?: number) => void;
  // Model: web.PreviewView — the pages a session's Claude has open (show_preview), beside the chat.
  showSidePages?: (projectId: string, sessionId: string, pages: SessionPages) => void;
};

// Kinds that opt into createAction get a "+ label" entry in the TabBar
// overflow menu. Kinds without it (session/devin/file — created via bespoke
// flows) stay hidden from the generic menu.
export type TabCreateAction = {
  label: string;
  create: (ctx: { project: { id: string; path: string } }) => Tab;
};

export type TabKind = {
  id: string;
  label: string;
  render: (ctx: TabRenderContext) => ReactNode;
  createAction?: TabCreateAction;
  // Model: TabKind.singleton. When true, at most one tab of this kind exists
  // per project: openTabOfKind activates the existing one instead of creating
  // another. For project-level views (e.g. aie-test) that have no per-tab state.
  singleton?: boolean;
};

const registry = new Map<string, TabKind>();

export function registerTabKind(k: TabKind) {
  registry.set(k.id, k);
}

export function getTabKind(id: string): TabKind | undefined {
  return registry.get(id);
}

export function listTabKinds(): TabKind[] {
  return [...registry.values()];
}
