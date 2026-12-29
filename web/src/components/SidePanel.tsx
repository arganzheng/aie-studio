import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatQuote } from '../lib/addToChat';
import type { SideFocus } from '../lib/messageActions';
import {
  FOLLOW, ROOT, targetFolder, activate, activeTab, addLauncher, closeTab, openTab, parseSideState, ownWant, pick, remember, closeGone, pagesToOpen, syncPages, updateTab, visibleTabs, withoutFolderTabs,
  type SessionPages, type SideState, type SideTab, type SideWant,
} from '../lib/sidePanel';
import { ChangesView, type FollowInfo } from './ChangesView';
import { SideLauncher } from './SideLauncher';
import { SideChat } from './SideChat';
import type { Theme } from '../types';
import { PreviewView } from './PreviewView';
import { TerminalPanel } from './TerminalPanel';
import { AgentsView, ArtifactsView, FilesView, ProgressView } from './SideSessionViews';
import { SideFileView } from './SideFileView';
import { PromptsView, type HistoryStart } from './History';
import { ObservePanel } from './ObservePanel';
import { fetchShownPages, type SubagentInfo } from '../api';
import type { SessionRow } from '../lib/sessionList';

// Model: web.SidePanel — the right-hand column (formerly only Review): its
// own strip of tabs with "+", and on the right Maximize (take over the chat
// area) and Collapse. Desktop: third grid column, resizable from its left
// edge. Mobile: right-side drawer. One set of tabs per project, on this device;
// a session's own tabs (previews opened in it, side chats about it) show only
// while it is in front.

// Asks the panel to show a tab: Review (a comment was just added) or a new
// launcher (Option+T). `seq` makes repeated asks distinct.
export type SideRequest =
  | { kind: 'review' | 'launcher'; seq: number }
  // Model: SideChat — open (or focus) the side chat about a session and ask.
  | { kind: 'btw'; sessionId: string; label: string; question: string; seq: number; focus?: SideFocus }
  // Model: web.SideFile — a file link in the conversation was clicked.
  | { kind: 'file'; path: string; line?: number; seq: number }
  // A session tool tab (the Plan strip's "open in side panel").
  | { kind: 'tool'; want: { kind: 'progress' | 'artifacts' | 'prompts' }; seq: number };

export function PanelIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
      <path d="M10 2.5v11" />
    </svg>
  );
}
function MaximizeIcon({ on }: { on: boolean }) {
  return on ? (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
      <path d="M9.5 2.5v4h4M6.5 13.5v-4h-4M9.5 6.5l4.5-4.5M6.5 9.5L2 14" />
    </svg>
  ) : (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
      <path d="M10 2h4v4M6 14H2v-4M14 2L9 7M2 14l5-5" />
    </svg>
  );
}

function tabTitle(t: SideTab, projectName: string, reviewCount: number): string {
  if (t.kind === 'review') return reviewCount ? `Review (${reviewCount})` : 'Review';
  if (t.kind === 'launcher') return 'New tab';
  if (t.kind === 'btw') return `btw · ${t.label}`;
  if (t.kind === 'preview') return `Preview :${t.port}`;
  if (t.kind === 'progress') return 'Progress';
  if (t.kind === 'agents') return 'Agents';
  if (t.kind === 'observe') return 'Observe';
  if (t.kind === 'prompts') return 'My prompts';
  if (t.kind === 'artifacts') return 'Artifacts';
  if (t.kind === 'files') return 'Files';
  if (t.kind === 'file') return t.path.slice(t.path.lastIndexOf('/') + 1);
  if (t.kind === 'terminal') return 'Terminal';
  if (t.target === FOLLOW) return 'Changes';
  const folder = targetFolder(t.target);
  return `Changes · ${t.target === ROOT ? projectName : folder ? folder.split('/').pop() || folder : t.target}`;
}

function storageKey(prefix: string, projectId: string) { return `${prefix}side:${projectId}`; }

export function SidePanel({
  lsPrefix, projectId, projectName, projectPath, noProject = false, theme, reviewOn, terminalOn: terminalSetting = false, reviewCount, renderReview, follow, onAddToChat,
  onOpenSession, onOpenSubagent, onOpenFileTab, onReveal, onReuse, onSearchHistory, onContinueAsChild,
  collapsed, maximized, onToggleCollapse, onToggleMax, onCloseDrawer, request, sessionPages, onPageShown,
}: {
  lsPrefix: string;
  projectId: string;
  projectName: string;
  projectPath: string;
  // Model: server.NoProject — the tools about a project's folder (Changes,
  // Files, Terminal) are not offered.
  noProject?: boolean;
  theme: Theme;
  // Agents tab: open a child session / a subagent in the main area.
  onOpenSession: (row: SessionRow) => void;
  onOpenSubagent: (row: SessionRow, s: SubagentInfo) => void;
  // File tab: open it in the main area instead.
  onOpenFileTab: (path: string) => void;
  // Observe tab: show this message of the session in its chat.
  onReveal: (sessionId: string, anchor: string) => void;
  // My prompts tab: put a prompt in the input again; search the history.
  onReuse: (text: string) => void;
  onSearchHistory: (start: HistoryStart) => void;
  // Side chat: carry on in a child session of `sessionId`, told what was said.
  onContinueAsChild: (sessionId: string, label: string, conversation: string) => void;
  reviewOn: boolean;
  // Model: web.TerminalPanel — settings.terminal.
  terminalOn?: boolean;
  reviewCount: number;
  renderReview: () => ReactNode;
  follow: FollowInfo | null;
  onAddToChat?: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
  collapsed: boolean;
  maximized: boolean;
  onToggleCollapse: () => void;
  onToggleMax: () => void;
  // Mobile drawer's ×.
  onCloseDrawer: () => void;
  // Model: web.PreviewView — by session: the pages its Claude has open.
  sessionPages: Record<string, SessionPages & { projectId: string }>;
  // A page from show_preview was opened or brought forward (not one this
  // device had shown already): the panel should come into view for it.
  onPageShown?: (owner: string | undefined) => void;
  request: SideRequest | null;
}) {
  const terminalOn = terminalSetting && !noProject;
  const load = (pid: string) => parseSideState(localStorage.getItem(storageKey(lsPrefix, pid)), reviewOn);
  const [state, setState] = useState<SideState>(() => load(projectId));
  const loadedFor = useRef(projectId);
  // Whose tabs `state` is, in the same render (loadedFor is one ahead).
  const [stateOf, setStateOf] = useState(projectId);
  useEffect(() => {
    if (loadedFor.current === projectId) return;
    loadedFor.current = projectId;
    setState(load(projectId));
    setStateOf(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  useEffect(() => {
    if (loadedFor.current !== projectId) return;
    try { localStorage.setItem(storageKey(lsPrefix, projectId), JSON.stringify(state)); } catch {}
  }, [state, projectId, lsPrefix]);

  // The session the user is in: its own tabs show, and it remembers its tab.
  const session = follow?.sessionId ?? null;
  const change = (fn: (s: SideState) => SideState) => setState((s) => remember(fn(s), session));

  // The latest /btw question, for the side chat about that session.
  // Bumped by show_preview so the Preview tab loads again.
  const [previewLoad, setPreviewLoad] = useState(0);
  const [btwAsk, setBtwAsk] = useState<{ sessionId: string; question: string; seq: number; focus?: SideFocus } | null>(null);
  // Taken by its side chat: kept, it would be asked again when that one is
  // mounted anew (another project and back).
  const btwAsked = useCallback((seq: number) => setBtwAsk((a) => (a?.seq === seq ? null : a)), []);
  // The last file asked for: read afresh, at that line.
  const [fileJump, setFileJump] = useState<{ path: string; line?: number; seq: number } | null>(null);
  const openFile = (path: string, line?: number) => {
    change((s) => openTab(s, ownWant({ kind: 'file', path }, session)));
    setFileJump((prev) => ({ path, line, seq: (prev?.seq ?? 0) + 1 }));
  };
  const lastSeq = useRef(request?.seq ?? 0);
  useEffect(() => {
    if (!request || request.seq === lastSeq.current) return;
    lastSeq.current = request.seq;
    if (request.kind === 'review' && reviewOn) change((s) => openTab(s, { kind: 'review' }));
    else if (request.kind === 'launcher') change((s) => addLauncher(s));
    else if (request.kind === 'file') openFile(request.path, request.line);
    else if (request.kind === 'tool') change((s) => openTab(s, request.want));
    else if (request.kind === 'btw') {
      setState((s) => remember(openTab(s, { kind: 'btw', sessionId: request.sessionId, label: request.label }), request.sessionId));
      if (request.question.trim() || request.focus) setBtwAsk({ sessionId: request.sessionId, question: request.question, seq: request.seq, focus: request.focus });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, reviewOn]);

  // Claude's show_preview: each session's tabs follow the pages its server
  // connection told of. A page opened now is loaded afresh (it may just have
  // been rebuilt); one opened on this device before is left alone.
  useEffect(() => {
    if (stateOf !== projectId) return;
    for (const [owner, p] of Object.entries(sessionPages)) {
      if (p.projectId !== projectId || !syncPages(state, owner, p)) continue;
      const opens = pagesToOpen(state, owner, p.pages).length > 0;
      const inFront = owner === session;
      setState((s) => {
        const n = syncPages(s, owner, p);
        if (!n || !opens) return n ?? s;
        // Another session's page waits in front there; what is in front here stays.
        return inFront ? remember(n, owner) : { ...remember(n, owner), active: s.active };
      });
      if (opens) { if (inFront) setPreviewLoad((n) => n + 1); onPageShown?.(owner); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionPages, state, stateOf, projectId]);
  // Tabs left over from sessions not opened again since their page's server
  // stopped: asked for once per project.
  const sessionPagesRef = useRef(sessionPages); sessionPagesRef.current = sessionPages;
  useEffect(() => {
    if (stateOf !== projectId || !state.tabs.some((t) => t.kind === 'preview' && t.byClaude)) return;
    let gone = false;
    void fetchShownPages().then((all) => {
      // A connected session's list is newer than this answer.
      if (!gone) setState((s) => closeGone(s, (owner) => (sessionPagesRef.current[owner]?.full ? null : all[owner] ?? [])));
    }).catch(() => {});
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateOf, projectId]);

  const usable = noProject ? withoutFolderTabs(state) : state;
  const tabs = visibleTabs(usable, reviewOn, terminalOn, session);
  const current = activeTab(usable, reviewOn, terminalOn, session);
  // Keep the active tab in view when the strip scrolls sideways.
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    stripRef.current?.querySelector('.side-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current?.id, collapsed]);

  let body: ReactNode;
  if (!current) {
    body = <SideLauncher autoFocus={false} noProject={noProject} projectId={projectId} projectName={projectName} reviewOn={reviewOn} terminalOn={terminalOn} followLabel={follow?.label ?? null} followSessionId={follow?.sessionId ?? null} onPick={(want) => change((s) => openTab(s, ownWant(want, session)))} />;
  } else if (current.kind === 'launcher') {
    body = <SideLauncher key={current.id} noProject={noProject} projectId={projectId} projectName={projectName} reviewOn={reviewOn} terminalOn={terminalOn} followLabel={follow?.label ?? null} followSessionId={follow?.sessionId ?? null} onPick={(want) => change((s) => pick(s, current.id, ownWant(want, session)))} />;
  } else if (current.kind === 'review') {
    body = renderReview();
  } else if (current.kind === 'btw' || current.kind === 'terminal') {
    body = null; // kept mounted below, so a side chat / shell survives switching tabs
  } else if (current.kind === 'progress') {
    body = <ProgressView projectId={projectId} follow={follow} active={!collapsed} />;
  } else if (current.kind === 'agents') {
    body = <AgentsView projectId={projectId} follow={follow} active={!collapsed} onOpenSession={onOpenSession} onOpenSubagent={onOpenSubagent} />;
  } else if (current.kind === 'artifacts') {
    body = <ArtifactsView projectId={projectId} follow={follow} active={!collapsed} theme={theme} onAddToChat={onAddToChat} />;
  } else if (current.kind === 'files') {
    body = <FilesView projectId={projectId} projectName={projectName} projectPath={projectPath} theme={theme} onAddToChat={onAddToChat} />;
  } else if (current.kind === 'file') {
    const { id, path } = current;
    body = (
      <SideFileView
        key={id}
        projectId={projectId}
        path={path}
        jump={fileJump?.path === path ? fileJump : null}
        theme={theme}
        onOpenFile={openFile}
        onOpenInMain={() => { change((s) => closeTab(s, id)); onOpenFileTab(path); }}
        onAddToChat={onAddToChat}
      />
    );
  } else if (current.kind === 'prompts') {
    body = <PromptsView projectId={projectId} follow={follow} active={!collapsed} onReveal={onReveal} onReuse={onReuse} onSearch={onSearchHistory} />;
  } else if (current.kind === 'observe') {
    const sid = follow?.sessionId;
    body = sid
      ? <ObservePanel key={sid} projectId={projectId} origin={{ type: 'session', key: sid }} onReveal={(anchor) => onReveal(sid, anchor)} />
      : <div className="side-empty">Open a Claude session to observe it here: its turns, tool calls and tokens. This tab follows the session you are in.</div>;
  } else if (current.kind === 'preview') {
    const id = current.id;
    body = <PreviewView key={`${id}:${previewLoad}`} port={current.port} path={current.path} onPath={(path) => setState((s) => updateTab(s, id, { path }))} onAddToChat={onAddToChat} />;
  } else {
    body = <ChangesView key={current.id} projectId={projectId} projectName={projectName} target={current.target} follow={follow} active={!collapsed} onAddToChat={onAddToChat} />;
  }

  return (
    <>
      <div className="panel-header side-head">
        {!collapsed && (
          <div className="side-tabs" role="tablist" aria-label="Side panel tabs" ref={stripRef}>
            {tabs.map((t) => (
              <div
                key={t.id}
                role="tab"
                aria-selected={t.id === current?.id}
                className={`side-tab${t.id === current?.id ? ' active' : ''}`}
                onClick={() => change((s) => activate(s, t.id))}
                title={t.kind === 'file' ? t.path : tabTitle(t, projectName, reviewCount)}
              >
                <span className="side-tab-label">{tabTitle(t, projectName, reviewCount)}</span>
                <button
                  type="button"
                  className="side-tab-close"
                  aria-label="Close tab"
                  onClick={(e) => { e.stopPropagation(); if (t.kind === 'terminal') endTerminal(t.term); change((s) => closeTab(s, t.id)); }}
                >×</button>
              </div>
            ))}
          </div>
        )}
        {/* Outside the scrolling strip, so it stays in reach however many tabs there are. */}
        {!collapsed && <button type="button" className="side-add" onClick={() => change((s) => addLauncher(s))} title="New tab (⌥T)" aria-label="New tab">+</button>}
        <div className="side-actions">
          {!collapsed && (
            <button type="button" className="side-icon side-max" onClick={onToggleMax} title={maximized ? 'Restore (show the chat again)' : 'Maximize over the chat area'} aria-label={maximized ? 'Restore' : 'Maximize'}>
              <MaximizeIcon on={maximized} />
            </button>
          )}
          <button
            type="button"
            className={`side-icon review-collapse${collapsed ? '' : ' on'}`}
            onClick={onToggleCollapse}
            title={collapsed ? 'Show the side panel' : 'Hide the side panel'}
            aria-label={collapsed ? 'Show the side panel' : 'Hide the side panel'}
          ><PanelIcon /></button>
          <button type="button" className="review-panel-close" onClick={onCloseDrawer} aria-label="Close">×</button>
        </div>
      </div>
      <div className="panel-body side-body">
        {body}
        {/* Not in the render between a project switch and its tabs being loaded: these are still the other project's. */}
        {loadedFor.current === projectId && state.tabs.filter((t): t is Extract<SideTab, { kind: 'btw' }> => t.kind === 'btw').map((t) => (
          <div key={t.id} className="side-keep" style={t.id === current?.id ? undefined : { display: 'none' }}>
            <SideChat
              projectId={projectId}
              sessionId={t.sessionId}
              label={t.label}
              theme={theme}
              ask={btwAsk && btwAsk.sessionId === t.sessionId ? { question: btwAsk.question, seq: btwAsk.seq, focus: btwAsk.focus } : null}
              onAsked={btwAsked}
              onContinue={(conversation) => onContinueAsChild(t.sessionId, t.label, conversation)}
            />
          </div>
        ))}
        {terminalOn && state.tabs.filter((t): t is Extract<SideTab, { kind: 'terminal' }> => t.kind === 'terminal').map((t) => (
          <div key={t.id} className="side-keep side-terminal" style={t.id === current?.id && !collapsed ? undefined : { display: 'none' }}>
            <TerminalPanel projectId={projectId} tabId={t.term} theme={theme} />
          </div>
        ))}
      </div>
    </>
  );
}

// Closing a Terminal tab ends its shell (server.TerminalBridge).
function endTerminal(term: string) {
  void fetch(`/api/terminal/${encodeURIComponent(term)}`, { method: 'DELETE' }).catch(() => {});
}
