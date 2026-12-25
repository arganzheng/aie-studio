import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchChangeTargets, fetchPreviewPorts, type CheckoutSummary, type ListeningPort } from '../api';
import { sideTabId, FOLLOW, ROOT, folderTarget, isPreviewPort, type SideWant } from '../lib/sidePanel';

// Model: web.SidePanel launcher — what "+" opens: a search box over the
// tools the side panel offers, the dev servers running on this machine
// (Preview; web.PreviewView) and the project's checkouts (the project and
// each child session's worktree), as cards. Picking one turns this tab
// into it. Enter picks the first match.

type Item = {
  key: string;
  title: string;
  detail: string;
  // Words the search matches.
  words: string;
  want: SideWant;
};

function checkoutDetail(c: CheckoutSummary): string {
  const parts = [c.branch];
  if (c.base && c.branch !== c.base) parts.push(`${c.ahead} commit${c.ahead === 1 ? '' : 's'} since ${c.base.replace(/^origin\//, '')}`);
  parts.push(c.dirty ? `${c.dirty} uncommitted` : 'nothing uncommitted');
  return parts.join(' · ');
}

export function SideLauncher({ noProject = false, autoFocus = true, projectId, projectName, reviewOn, terminalOn = false, followLabel, followSessionId, onPick }: {
  // Model: server.NoProject — nothing about a project's folder is offered.
  noProject?: boolean;
  // Off when it stands in for having no tab: nobody asked for it, and the
  // user may be typing in the chat.
  autoFocus?: boolean;
  projectId: string;
  projectName: string;
  reviewOn: boolean;
  // Model: web.TerminalPanel — offered only while settings.terminal is on.
  terminalOn?: boolean;
  followLabel: string | null;
  // The Claude session the user is in (for a side chat about it).
  followSessionId?: string | null;
  onPick: (want: SideWant) => void;
}) {
  const [q, setQ] = useState('');
  const [targets, setTargets] = useState<CheckoutSummary[] | null>(null);
  const [git, setGit] = useState(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const [ports, setPorts] = useState<ListeningPort[] | null>(null);
  const [portText, setPortText] = useState('');
  useEffect(() => {
    let off = false;
    fetchPreviewPorts(projectId).then((p) => { if (!off) setPorts(p); }, () => { if (!off) setPorts([]); });
    return () => { off = true; };
  }, [projectId]);
  const typedPort = Number(portText.trim().replace(/^:/, ''));

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, []);
  useEffect(() => {
    if (noProject) { setTargets([]); return; }
    let off = false;
    fetchChangeTargets(projectId).then((r) => { if (!off) { setTargets(r.targets); setGit(r.git); } }, () => { if (!off) setTargets([]); });
    return () => { off = true; };
  }, [projectId, noProject]);

  // Model: web.SidePanel launcher groups (like Devin's): about the session
  // you are in, then tools, previews and checkouts.
  const sessionTools: Item[] = useMemo(() => (followSessionId ? [
    { key: 'progress', title: 'Progress', detail: 'Its task list, step by step', words: 'progress plan tasks todo steps', want: { kind: 'progress' } as const },
    { key: 'prompts', title: 'My prompts', detail: 'Everything you asked in it, from before a compaction too', words: 'my prompts history questions asked messages', want: { kind: 'prompts' } as const },
    { key: 'agents', title: 'Agents', detail: 'Its child sessions and subagents', words: 'agents children child sessions subagents', want: { kind: 'agents' } as const },
    { key: 'artifacts', title: 'Artifacts', detail: 'Files it wrote or changed, files you attached', words: 'artifacts attachments outputs written files uploads', want: { kind: 'artifacts' } as const },
    { key: 'observe', title: 'Observe', detail: 'Turns, tool calls, tokens and time', words: 'observe trace tokens wire turns', want: { kind: 'observe' } as const },
  ] : []), [followSessionId]);

  const tools: Item[] = useMemo(() => [
    ...(noProject ? [] : [{
      key: 'follow',
      title: 'Changes',
      detail: followLabel ? `Follows the session you are in · now: ${followLabel}` : 'Follows the session you are in',
      words: 'changes diff follow session',
      want: { kind: 'changes', target: FOLLOW } as const,
    }]),
    ...(followSessionId ? [{
      key: 'btw',
      title: 'Side chat (/btw)',
      detail: `Ask about ${followLabel ?? 'this session'} without interrupting it · read-only`,
      words: 'btw side chat ask question aside',
      want: { kind: 'btw', sessionId: followSessionId, label: followLabel ?? 'session' } as const,
    }] : []),
    ...(noProject ? [] : [{ key: 'files', title: 'Files', detail: 'Browse and read the project beside the chat', words: 'files tree browse read code', want: { kind: 'files' } as const }]),
    ...(terminalOn ? [{ key: 'terminal', title: 'Terminal', detail: 'A shell in the project directory', words: 'terminal shell zsh console command line', want: { kind: 'terminal', term: sideTabId() } as const }] : []),
    ...(reviewOn ? [{ key: 'review', title: 'Review', detail: 'Bookmarks and comment batches', words: 'review comments batches bookmarks', want: { kind: 'review' } as const }] : []),
  ], [noProject, followLabel, followSessionId, reviewOn, terminalOn]);

  const checkouts: Item[] = useMemo(() => (targets ?? []).map((c) => {
    // Model: entity Project.extraPaths — another folder of the project.
    const target = c.folder ? folderTarget(c.folder) : c.worktree ?? ROOT;
    const title = c.folder ? c.folder.split('/').pop() || c.folder : c.worktree ?? projectName;
    return {
      key: target,
      title,
      detail: checkoutDetail(c),
      words: `${title} ${c.branch} changes diff worktree folder repository`,
      want: { kind: 'changes', target },
    };
  }), [targets, projectName]);

  // Model: web.PreviewView launcher — pages served on this machine (the server
  // only lists ports that answer with a page): this project's dev servers
  // first; the rest folded away under "Other pages on this machine".
  const previews: Array<Item & { inProject: boolean }> = useMemo(() => (ports ?? []).map((l) => ({
    key: `port:${l.port}`,
    title: `:${l.port} · ${l.title ?? l.command}`,
    detail: [
      l.title ? l.command : null,
      l.cwd ? (l.inProject ? `in this project${l.cwd.endsWith(`/${projectName}`) ? '' : ` · …/${l.cwd.split('/').slice(-2).join('/')}`}` : l.cwd.replace(/^\/Users\/[^/]+/, '~')) : `pid ${l.pid}`,
    ].filter(Boolean).join(' · '),
    words: `preview app dev server page port ${l.port} ${l.command} ${l.title ?? ''} ${l.cwd ?? ''}`,
    want: { kind: 'preview', port: l.port, path: '/' },
    inProject: l.inProject,
  })), [ports, projectName]);
  const [othersOpen, setOthersOpen] = useState(false);

  const needle = q.trim().toLowerCase();
  const match = (i: Item) => !needle || `${i.title} ${i.detail} ${i.words}`.toLowerCase().includes(needle);
  const shownSession = [...sessionTools, ...tools.filter((t) => t.key === 'btw')].filter(match);
  const shownTools = tools.filter((t) => t.key !== 'btw').filter(match);
  const shownCheckouts = checkouts.filter(match);
  const shownPreviews = previews.filter(match);

  return (
    <div className="side-launcher">
      <label className="side-launcher-search">
        <span aria-hidden="true">⌕</span>
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const first = shownSession[0] ?? shownTools[0] ?? shownPreviews[0] ?? shownCheckouts[0];
              if (first) onPick(first.want);
            }
          }}
          placeholder={noProject ? 'Search tools and previews' : 'Search tools, previews and checkouts'}
          aria-label="Search the side panel's tools and checkouts"
        />
        <kbd title="Option+T opens a new tab here">⌥T</kbd>
      </label>
      {shownSession.length > 0 && (
        <>
          <div className="side-launcher-section" title={followLabel ?? undefined}>This session{followLabel ? <span className="side-launcher-sub"> · {followLabel}</span> : null}</div>
          <div className="side-launcher-grid">
            {shownSession.map((i) => (
              <button key={i.key} type="button" className="side-card" onClick={() => onPick(i.want)}>
                <div className="side-card-title">{i.title}</div>
                <div className="side-card-detail">{i.detail}</div>
              </button>
            ))}
          </div>
        </>
      )}
      {shownTools.length > 0 && (
        <>
          <div className="side-launcher-section">Tools</div>
          <div className="side-launcher-grid">
            {shownTools.map((i) => (
              <button key={i.key} type="button" className="side-card" onClick={() => onPick(i.want)}>
                <div className="side-card-title">{i.title}</div>
                <div className="side-card-detail">{i.detail}</div>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="side-launcher-section" title="Apps running on this machine, shown through aie-studio's own address — on a phone too">Preview</div>
      <form
        className="side-launcher-port"
        onSubmit={(e) => { e.preventDefault(); if (isPreviewPort(typedPort)) onPick({ kind: 'preview', port: typedPort, path: '/' }); }}
      >
        <input value={portText} onChange={(e) => setPortText(e.target.value)} placeholder="Port, e.g. 5173" inputMode="numeric" aria-label="Port to preview" />
        <button type="submit" disabled={!isPreviewPort(typedPort)}>Open</button>
      </form>
      {ports === null && <div className="side-launcher-empty">Looking for running dev servers…</div>}
      {ports !== null && (() => {
        const mine = shownPreviews.filter((i) => i.inProject);
        const others = shownPreviews.filter((i) => !i.inProject);
        const showOthers = othersOpen || (!!needle && others.length > 0);
        const card = (i: (typeof previews)[number]) => (
          <button key={i.key} type="button" className="side-card" onClick={() => onPick(i.want)}>
            <div className="side-card-title side-card-port">{i.title}</div>
            <div className="side-card-detail">{i.detail}</div>
          </button>
        );
        return (
          <>
            {mine.length > 0
              ? <div className="side-launcher-grid">{mine.map(card)}</div>
              : !needle && (
                <div className="side-launcher-empty preview-hint">
                  {noProject ? 'No dev server started here is running.' : 'No dev server of this project is running.'} Start one and it shows up here: for example <code>!pnpm dev</code> in a Claude chat, or ask Claude to start it. Then this tab shows the app, also on your phone.
                </div>
              )}
            {others.length > 0 && (
              <button type="button" className="side-launcher-more" aria-expanded={showOthers} onClick={() => setOthersOpen((o) => !o)}>
                {showOthers ? '▾' : '▸'} Other pages on this machine ({others.length})
              </button>
            )}
            {showOthers && <div className="side-launcher-grid">{others.map(card)}</div>}
          </>
        );
      })()}
      {!noProject && <div className="side-launcher-section">Checkouts</div>}
      {targets === null && <div className="side-launcher-empty">Loading…</div>}
      {targets !== null && !git && <div className="side-launcher-empty">This project is not a git repository.</div>}
      {!noProject && targets !== null && git && shownCheckouts.length === 0 && <div className="side-launcher-empty">Nothing matches.</div>}
      <div className="side-launcher-grid">
        {shownCheckouts.map((i) => (
          <button key={i.key} type="button" className="side-card" onClick={() => onPick(i.want)}>
            <div className="side-card-title">{i.title}</div>
            <div className="side-card-detail">{i.detail}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
