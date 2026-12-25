import { Viewer } from '../components/Viewer';
import { EditorPanel } from '../components/EditorPanel';
import { ChatPanel } from '../components/ChatPanel';
import { DevinPanel } from '../components/DevinPanel';
import { SdkPanel } from '../components/SdkPanel';
import { ObservePanel } from '../components/ObservePanel';
import { SubagentPanel } from '../components/SubagentPanel';
import type { Tab, DevinTab, SessionTab, FileTab, EditorTab, ObserveTab, ClaudeSdkTab, SubagentTab } from '../types';
import { registerTabKind } from './tabRegistry';

function shortId() { return Math.random().toString(36).slice(2, 10); }

// Type-narrow helpers so each render body can trust the tab shape without
// re-checking the discriminator. Registry dispatch keys on tab.type, so if a
// mismatch ever happens it's a registration bug — assert to fail loud.
function asFile(tab: Tab): FileTab {
  if (tab.type !== 'file') throw new Error(`tabRegistry: expected file tab, got ${tab.type}`);
  return tab;
}
function asEditor(tab: Tab): EditorTab {
  if (tab.type !== 'editor') throw new Error(`tabRegistry: expected editor tab, got ${tab.type}`);
  return tab;
}
function asSession(tab: Tab): SessionTab {
  if (tab.type !== 'session') throw new Error(`tabRegistry: expected session tab, got ${tab.type}`);
  return tab;
}
function asDevin(tab: Tab): DevinTab {
  if (tab.type !== 'devin') throw new Error(`tabRegistry: expected devin tab, got ${tab.type}`);
  return tab;
}
function asClaudeSdk(tab: Tab): ClaudeSdkTab {
  if (tab.type !== 'claude-sdk') throw new Error(`tabRegistry: expected claude-sdk tab, got ${tab.type}`);
  return tab;
}
function asObserve(tab: Tab): ObserveTab {
  if (tab.type !== 'observe') throw new Error(`tabRegistry: expected observe tab, got ${tab.type}`);
  return tab;
}

registerTabKind({
  id: 'file',
  label: 'File',
  render: ({ tab, project, settings, addToChat }) => {
    const t = asFile(tab);
    return <Viewer projectId={project.id} file={{ path: t.path }} theme={settings.theme} onAddToChat={addToChat} />;
  },
});

// Model: web.EditorPanel — writable counterpart of the file kind.
registerTabKind({
  id: 'editor',
  label: 'Editor',
  render: ({ tab, project, registerCloseGuard }) => {
    const t = asEditor(tab);
    return <EditorPanel projectId={project.id} path={t.path} registerCloseGuard={registerCloseGuard} />;
  },
});

registerTabKind({
  id: 'session',
  label: 'Claude',
  render: ({ tab, project, settings, updateTabs, registerExportApi, openTab, addComment, commentMarks, toggleBookmark, bookmarkedAnchors, focusComment, markBatchSent, registerPanelApi, newSessionBar, moveSessionBar, reportActivity, openSideChat, openSideTool }) => {
    const t = asSession(tab);
    return (
      <ChatPanel
        projectId={project.id}
        projectPath={project.path}
        resumeId={t.resumeId}
        initialPrompt={t.initialPrompt}
        wire={t.wire}
        onComment={settings.review ? addComment : undefined}
        onBookmark={settings.review ? toggleBookmark : undefined}
        bookmarkedAnchors={bookmarkedAnchors}
        commentMarks={commentMarks}
        onBatchSent={markBatchSent}
        onFocusComment={focusComment}
        onPanelApi={registerPanelApi}
        newSessionBar={newSessionBar}
        moveSessionBar={moveSessionBar}
        onActivity={reportActivity}
        onBtw={openSideChat ? (question) => { if (t.resumeId) openSideChat(t.resumeId, t.title || t.resumeId.slice(0, 8), question); return !!t.resumeId; } : undefined}
        onSideChatAbout={openSideChat ? (focus, question) => { if (t.resumeId) openSideChat(t.resumeId, t.title || t.resumeId.slice(0, 8), question, focus); return !!t.resumeId; } : undefined}
        onOpenProgress={openSideTool ? () => openSideTool('progress') : undefined}
        sendKey={settings.sendKey}
        theme={settings.theme}
        showStderr={settings.showStderr}
        richCopy={settings.richCopy}
        onTitle={(title) => updateTabs((tabs) => tabs.map((x) => (x.id === t.id ? { ...x, title } : x)))}
        onSessionId={(uuid) => {
          updateTabs((tabs) => {
            const cur = tabs.find((x) => x.id === t.id);
            if (cur?.type === 'session' && cur.resumeId === uuid) return tabs;
            return tabs.map((x) => (x.id === t.id && x.type === 'session' ? { ...x, resumeId: uuid } : x));
          });
        }}
        onInitialPromptConsumed={() => {
          updateTabs((tabs) =>
            tabs.map((x) => {
              if (x.id !== t.id || x.type !== 'session' || x.initialPrompt == null) return x;
              const { initialPrompt: _consumed, ...rest } = x;
              return rest;
            }),
          );
        }}
        onExportApi={registerExportApi}
        onOpenFile={(relPath) => openTab({ id: shortId(), type: 'file', path: relPath })}
      />
    );
  },
});

// Model: web.SdkChatPanel — Claude through the Agent SDK bridge. A separate
// kind on purpose: the `session` kind and ChatPanel stay untouched.
registerTabKind({
  id: 'claude-sdk',
  label: 'Claude (SDK)',
  render: ({ tab, project, settings, updateTabs, registerExportApi, openTab, addComment, commentMarks, toggleBookmark, bookmarkedAnchors, focusComment, markBatchSent, registerPanelApi, newSessionBar, moveSessionBar, reportActivity, openSideChat, openSideTool, openSidePreview }) => {
    const t = asClaudeSdk(tab);
    return (
      <SdkPanel
        projectId={project.id}
        projectPath={project.path}
        resumeId={t.resumeId}
        wire={t.wire}
        parentSessionId={t.parentSessionId}
        worktree={t.worktree}
        initialPrompt={t.initialPrompt}
        sendKey={settings.sendKey}
        theme={settings.theme}
        showStderr={settings.showStderr}
        richCopy={settings.richCopy}
        onComment={settings.review ? addComment : undefined}
        onBookmark={settings.review ? toggleBookmark : undefined}
        bookmarkedAnchors={bookmarkedAnchors}
        commentMarks={commentMarks}
        onBatchSent={markBatchSent}
        onFocusComment={focusComment}
        onPanelApi={registerPanelApi}
        newSessionBar={newSessionBar}
        moveSessionBar={moveSessionBar}
        onExportApi={registerExportApi}
        onInitialPromptConsumed={() => {
          updateTabs((tabs) =>
            tabs.map((x) => {
              if (x.id !== t.id || x.type !== 'claude-sdk' || x.initialPrompt == null) return x;
              const { initialPrompt: _consumed, ...rest } = x;
              return rest;
            }),
          );
        }}
        onActivity={reportActivity}
        onBtw={openSideChat ? (question) => { if (t.resumeId) openSideChat(t.resumeId, t.title || t.resumeId.slice(0, 8), question); return !!t.resumeId; } : undefined}
        onSideChatAbout={openSideChat ? (focus, question) => { if (t.resumeId) openSideChat(t.resumeId, t.title || t.resumeId.slice(0, 8), question, focus); return !!t.resumeId; } : undefined}
        onOpenProgress={openSideTool ? () => openSideTool('progress') : undefined}
        onShowPreview={openSidePreview ? (port, path, at) => openSidePreview(port, path, t.resumeId, at) : undefined}
        onOpenSession={(sessionId, title, kind) => openTab({ id: shortId(), type: kind === 'devin' ? 'devin' : 'claude-sdk', resumeId: sessionId, ...(title ? { title } : {}) })}
        onTitle={(title) => updateTabs((tabs) => tabs.map((x) => (x.id === t.id ? { ...x, title } : x)))}
        onSessionId={(uuid) => {
          updateTabs((tabs) => {
            const cur = tabs.find((x) => x.id === t.id);
            if (cur?.type === 'claude-sdk' && cur.resumeId === uuid) return tabs;
            return tabs.map((x) => (x.id === t.id && x.type === 'claude-sdk' ? { ...x, resumeId: uuid } : x));
          });
        }}
        onOpenFile={(relPath) => openTab({ id: shortId(), type: 'file', path: relPath })}
      />
    );
  },
});

registerTabKind({
  id: 'devin',
  label: 'Devin',
  render: ({ tab, project, settings, updateTabs, updateSettings, registerExportApi, openTab, addComment, commentMarks, toggleBookmark, bookmarkedAnchors, focusComment, markBatchSent, registerPanelApi, newSessionBar, reportActivity }) => {
    const t = asDevin(tab);
    return (
      <DevinPanel
        projectId={project.id}
        projectPath={project.path}
        resumeId={t.resumeId}
        initialPrompt={t.initialPrompt}
        onInitialPromptConsumed={() => {
          updateTabs((tabs) =>
            tabs.map((x) => {
              if (x.id !== t.id || x.type !== 'devin' || x.initialPrompt == null) return x;
              const { initialPrompt: _consumed, ...rest } = x;
              return rest;
            }),
          );
        }}
        onComment={settings.review ? addComment : undefined}
        onBookmark={settings.review ? toggleBookmark : undefined}
        bookmarkedAnchors={bookmarkedAnchors}
        commentMarks={commentMarks}
        onBatchSent={markBatchSent}
        onFocusComment={focusComment}
        onPanelApi={registerPanelApi}
        newSessionBar={newSessionBar}
        onActivity={reportActivity}
        sendKey={settings.sendKey}
        theme={settings.theme}
        defaultModel={settings.devinModel ?? ''}
        defaultMode={settings.devinMode ?? ''}
        showStderr={settings.showStderr}
        richCopy={settings.richCopy}
        onSetDefaultModel={(modelId) => updateSettings({ ...settings, devinModel: modelId })}
        onTitle={(title) => updateTabs((tabs) => tabs.map((x) => (x.id === t.id ? { ...x, title } : x)))}
        onSessionId={(sid) => {
          const next = sid || undefined;
          updateTabs((tabs) => {
            const cur = tabs.find((x) => x.id === t.id);
            if (cur?.type === 'devin' && cur.resumeId === next) return tabs;
            return tabs.map((x) => (x.id === t.id && x.type === 'devin' ? { ...x, resumeId: next } : x));
          });
        }}
        onExportApi={registerExportApi}
        onOpenFile={(relPath) => openTab({ id: shortId(), type: 'file', path: relPath })}
      />
    );
  },
});

// Model: web.ObserveTab — read-only observation of a session; no process, no
// WS, no comments / export / activity. Opened from the TabBar ⋮ menu (App
// dedupes by origin), never from the generic "+" list.
registerTabKind({
  id: 'observe',
  label: 'Observe',
  render: ({ tab, project, revealInSession }) => {
    const t = asObserve(tab);
    return <ObservePanel projectId={project.id} origin={t.origin} onReveal={(anchor) => revealInSession(t.origin, anchor)} />;
  },
});

// Model: web.SubagentPanel — read-only view of one subagent of a Claude
// session. Opened from the Sessions tree (App dedupes by session + agent),
// never from the generic "+" list.
registerTabKind({
  id: 'subagent',
  label: 'Subagent',
  render: ({ tab, project, settings, updateTabs, openTab, revealInSession }) => {
    if (tab.type !== 'subagent') throw new Error(`tabRegistry: expected subagent tab, got ${tab.type}`);
    const t: SubagentTab = tab;
    return (
      <SubagentPanel
        projectId={project.id}
        projectPath={project.path}
        sessionId={t.sessionId}
        agentId={t.agentId}
        theme={settings.theme}
        onTitle={(title) => updateTabs((tabs) => tabs.map((x) => (x.id === t.id && x.type === 'subagent' && x.title !== title ? { ...x, title } : x)))}
        onOpenFile={(relPath) => openTab({ id: shortId(), type: 'file', path: relPath })}
        onOpenParent={(toolUseId) => revealInSession({ type: 'session', key: t.sessionId }, `t:${toolUseId}`)}
      />
    );
  },
});
