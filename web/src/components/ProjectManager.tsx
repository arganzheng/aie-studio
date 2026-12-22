import { useEffect, useRef, useState } from 'react';
import type { Project } from '../types';
import { browseDirs, GIT_HOSTS, makeServerDir, type GitHostId } from '../api';
import { DirTreePicker } from './DirTreePicker';
import { RepoPicker } from './RepoPicker';

// Model: web.ProjectManager — the one place projects are added, archived,
// reordered and removed. Opened from the ProjectPicker menu ("⚙ Manage projects…"); the
// picker itself only selects. Lists every project, archived ones last and
// dimmed; archived projects are hidden from the picker but keep all data
// (model: entity Project.archived / web.ArchiveProject).
export function ProjectManager({ projects, activeId, onAdd, onAdopt, hostReturn, onSetFolders, onArchive, onReorder, onDelete, onClose }: {
  projects: Project[];
  activeId: string | null;
  // Model: web.RepoPicker — a project the server added from a code host.
  onAdopt: (p: Project) => Promise<void>;
  // Back from a code host's sign-in page: open on that host's side.
  hostReturn?: { host: GitHostId; ok: boolean; reason: string | null } | null;
  // Model: entity Project.extraPaths — `paths[0]` is the primary folder.
  onAdd: (paths: string[], name?: string) => Promise<void>;
  // Model: web.ProjectFolders — replace the folders besides the primary.
  onSetFolders: (id: string, extraPaths: string[]) => Promise<void>;
  onArchive: (id: string, archived: boolean) => Promise<void>;
  // Full new order (live section first, then archived) — model: web.ReorderProjects.
  onReorder: (ids: string[]) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [adding, setAdding] = useState(!!hostReturn);
  // Where the new project comes from: folders on this computer, or a code host.
  const [source, setSource] = useState<'local' | GitHostId>(hostReturn?.host ?? 'local');
  const sourceHost = GIT_HOSTS.find((h) => h.id === source);
  const [pathInput, setPathInput] = useState('');
  // More folders for the new project (model: entity Project.extraPaths).
  const [extraInputs, setExtraInputs] = useState<string[]>([]);
  // Model: web.ProjectFolders — the project whose folders are being edited.
  const [editing, setEditing] = useState<{ id: string; extras: string[] } | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [busy, setBusy] = useState(false);
  // Model: web.ServerDirPicker — "Browse…" opens a second dialog over this
  // one; while it is open, Escape closes only the picker.
  // Which input it fills: 'primary', an index into extraInputs, or one into
  // the folder editor's list ('edit:<i>').
  const [browsing, setBrowsing] = useState<false | 'primary' | number | `edit:${number}`>(false);
  const browsingRef = useRef(false);
  browsingRef.current = browsing !== false;
  const pathRef = useRef<HTMLInputElement>(null);
  // HTML5 drag state (desktop). `over` + `after` = where the insertion line is.
  const [drag, setDrag] = useState<{ id: string; over: string | null; after: boolean } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (browsingRef.current) setBrowsing(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const live = projects.filter((p) => !p.archived);
  const archived = projects.filter((p) => p.archived);

  async function submitAdd() {
    const path = pathInput.trim();
    if (!path || busy) return;
    setBusy(true);
    try {
      await onAdd([path, ...extraInputs.map((x) => x.trim()).filter(Boolean)], nameInput.trim() || undefined);
      setPathInput('');
      setExtraInputs([]);
      setNameInput('');
      setAdding(false);
    } finally {
      setBusy(false);
    }
  }

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  }

  // Model: web.ReorderProjects — moves stay inside their section; the order
  // sent to the server is live + archived so archived rows keep trailing.
  function commitOrder(nextLive: Project[], nextArchived: Project[]) {
    return onReorder([...nextLive, ...nextArchived].map((p) => p.id));
  }
  function moveBy(p: Project, delta: number) {
    const list = p.archived ? archived : live;
    const i = list.indexOf(p);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    const next = [...list];
    next.splice(i, 1);
    next.splice(j, 0, p);
    void run(() => (p.archived ? commitOrder(live, next) : commitOrder(next, archived)));
  }
  function dropOn(target: Project, after: boolean) {
    const src = drag ? projects.find((p) => p.id === drag.id) : undefined;
    if (!src || src.id === target.id || !!src.archived !== !!target.archived) return;
    const list = (src.archived ? archived : live).filter((p) => p.id !== src.id);
    let idx = list.findIndex((p) => p.id === target.id);
    if (idx < 0) return;
    if (after) idx++;
    list.splice(idx, 0, src);
    void run(() => (src.archived ? commitOrder(live, list) : commitOrder(list, archived)));
  }

  function row(p: Project) {
    const isActive = p.id === activeId;
    const list = p.archived ? archived : live;
    const idx = list.indexOf(p);
    const dropCls = drag?.over === p.id ? (drag.after ? ' drop-after' : ' drop-before') : '';
    const sameSection = drag ? !!projects.find((x) => x.id === drag.id)?.archived === !!p.archived : false;
    return (
      <div
        key={p.id}
        className={`pm-row${editing?.id === p.id ? ' editing' : ''}${p.archived ? ' archived' : ''}${drag?.id === p.id ? ' dragging' : ''}${dropCls}`}
        title={p.path}
        draggable={!busy && editing?.id !== p.id}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', p.id);
          setDrag({ id: p.id, over: null, after: false });
        }}
        onDragOver={(e) => {
          if (!drag || drag.id === p.id || !sameSection) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const r = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          setDrag((d) => (d && (d.over !== p.id || d.after !== after) ? { ...d, over: p.id, after } : d));
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (drag && drag.over === p.id) dropOn(p, drag.after);
          setDrag(null);
        }}
        onDragEnd={() => setDrag(null)}
      >
        <span className="pm-handle" aria-hidden="true" title="Drag to reorder">⋮⋮</span>
        <div className="pm-row-main">
          <div className="pm-row-name">
            {isActive && <span className="pm-active-dot" title="Current project">●</span>}
            <span>{p.name}</span>
            {p.archived && <span className="pm-badge">Archived</span>}
          </div>
          <div className="pm-row-path">{p.path}</div>
          {p.extraPaths?.map((x) => <div key={x} className="pm-row-path pm-row-extra" title="Additional folder">+ {x}</div>)}
        </div>
        <div className="pm-row-actions">
          <button type="button" className="pm-btn icon" disabled={busy || idx <= 0} onClick={() => moveBy(p, -1)} title="Move up" aria-label="Move up">▲</button>
          <button type="button" className="pm-btn icon" disabled={busy || idx >= list.length - 1} onClick={() => moveBy(p, 1)} title="Move down" aria-label="Move down">▼</button>
          <button
            type="button"
            className="pm-btn"
            disabled={busy}
            onClick={() => setEditing(editing?.id === p.id ? null : { id: p.id, extras: [...(p.extraPaths ?? [])] })}
            title="Folders this project spans besides its main one"
          >Folders</button>
          <button
            type="button"
            className="pm-btn"
            disabled={busy}
            onClick={() => run(() => onArchive(p.id, !p.archived))}
            title={p.archived ? 'Show this project in the picker again' : 'Hide from the picker; nothing is deleted'}
          >{p.archived ? 'Unarchive' : 'Archive'}</button>
          <button
            type="button"
            className="pm-btn danger"
            disabled={busy}
            onClick={() => run(() => onDelete(p.id))}
            title="Remove from the list (files are not touched)"
          >Remove</button>
        </div>
          {editing?.id === p.id && (
            <div className="pm-folders" onClick={(e) => e.stopPropagation()}>
              <div className="pm-folders-title">Additional folders</div>
              {editing.extras.map((x, i) => (
                <div key={i} className="pm-path-row">
                  <input
                    autoFocus={i === editing.extras.length - 1 && !x}
                    placeholder="/absolute/path or ~/path"
                    value={x}
                    onChange={(e) => setEditing((ed) => ed && { ...ed, extras: ed.extras.map((y, j) => (j === i ? e.target.value : y)) })}
                  />
                  <button type="button" className="pm-btn" onClick={() => setBrowsing(`edit:${i}`)} title="Pick a folder on the server">Browse…</button>
                  <button type="button" className="pm-btn icon" onClick={() => setEditing((ed) => ed && { ...ed, extras: ed.extras.filter((_, j) => j !== i) })} title="Remove this folder from the project (files are not touched)" aria-label="Remove folder">✕</button>
                </div>
              ))}
              <div className="pm-add-buttons">
                <button type="button" className="pm-btn" onClick={() => setEditing((ed) => ed && { ...ed, extras: [...ed.extras, ''] })}>+ Add folder</button>
                <span className="pm-spacer" />
                <button
                  type="button"
                  className="pm-btn primary"
                  disabled={busy}
                  onClick={() => run(async () => {
                    await onSetFolders(p.id, editing.extras.map((x) => x.trim()).filter(Boolean));
                    setEditing(null);
                  })}
                >Save</button>
                <button type="button" className="pm-btn" onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </div>
          )}
      </div>
    );
  }

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal pm-modal" role="dialog" aria-label="Projects" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span>Projects</span>
          <button className="settings-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="pm-body">
          {adding && (
            <div className="pm-source" role="tablist">
              <button type="button" role="tab" aria-selected={source === 'local'} className={`pm-source-tab${source === 'local' ? ' on' : ''}`} onClick={() => setSource('local')}>🖥 This Computer</button>
              {GIT_HOSTS.map((h) => (
                <button key={h.id} type="button" role="tab" aria-selected={source === h.id} className={`pm-source-tab${source === h.id ? ' on' : ''}`} onClick={() => setSource(h.id)}>{h.label}</button>
              ))}
            </div>
          )}
          {adding && sourceHost && hostReturn?.host === sourceHost.id && !hostReturn.ok && (
            <div className="gh-error">{hostReturn.reason || `Could not connect to ${sourceHost.label}`}</div>
          )}
          {adding && sourceHost ? (
            <div className="pm-add">
              <RepoPicker
                key={sourceHost.id}
                host={sourceHost.id}
                label={sourceHost.label}
                onAdded={async (p) => { await onAdopt(p); setAdding(false); setSource('local'); }}
                onCancel={() => { setAdding(false); setSource('local'); }}
              />
            </div>
          ) : adding ? (
            <div className="pm-add">
              <div className="pm-path-row">
                <input
                  ref={pathRef}
                  autoFocus
                  placeholder="/absolute/path or ~/path"
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitAdd();
                    if (e.key === 'Escape') { e.stopPropagation(); setAdding(false); }
                  }}
                />
                <button type="button" className="pm-btn" onClick={() => setBrowsing('primary')} title="Pick a folder on the server">Browse…</button>
              </div>
              {extraInputs.map((x, i) => (
                <div key={i} className="pm-path-row">
                  <input
                    autoFocus={!x}
                    placeholder="Another folder: /absolute/path or ~/path"
                    value={x}
                    onChange={(e) => setExtraInputs((xs) => xs.map((y, j) => (j === i ? e.target.value : y)))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submitAdd();
                      if (e.key === 'Escape') { e.stopPropagation(); setAdding(false); }
                    }}
                  />
                  <button type="button" className="pm-btn" onClick={() => setBrowsing(i)} title="Pick a folder on the server">Browse…</button>
                  <button type="button" className="pm-btn icon" onClick={() => setExtraInputs((xs) => xs.filter((_, j) => j !== i))} title="Remove this folder" aria-label="Remove folder">✕</button>
                </div>
              ))}
              <button
                type="button"
                className="pm-btn pm-add-folder"
                onClick={() => setExtraInputs((xs) => [...xs, ''])}
                title="A project can span several folders (e.g. several repositories); sessions run in the first one"
              >+ Add folder</button>
              <input
                placeholder="Display name (optional)"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitAdd();
                  if (e.key === 'Escape') { e.stopPropagation(); setAdding(false); }
                }}
              />
              <div className="pm-add-buttons">
                <button type="button" className="pm-btn primary" disabled={busy || !pathInput.trim()} onClick={() => void submitAdd()}>Add</button>
                <button type="button" className="pm-btn" onClick={() => setAdding(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <button type="button" className="pm-add-action" onClick={() => setAdding(true)}>+ Add project</button>
          )}
          {browsing !== false && (
            <ServerDirPicker
              initialPath={
                browsing === 'primary' ? pathInput
                  : typeof browsing === 'number' ? extraInputs[browsing] || pathInput
                  : editing?.extras[Number(browsing.slice(5))] || ''
              }
              onClose={() => setBrowsing(false)}
              onSelect={(p) => {
                const target = browsing;
                setBrowsing(false);
                if (target === 'primary') { setPathInput(p); pathRef.current?.focus(); }
                else if (typeof target === 'number') setExtraInputs((xs) => xs.map((y, j) => (j === target ? p : y)));
                else {
                  const i = Number(target.slice(5));
                  setEditing((ed) => ed && { ...ed, extras: ed.extras.map((y, j) => (j === i ? p : y)) });
                }
              }}
            />
          )}
          {projects.length === 0 && <div className="pm-empty">No projects yet — add a directory above.</div>}
          {live.map(row)}
          {archived.length > 0 && live.length > 0 && <div className="pm-divider" />}
          {archived.map(row)}
        </div>
      </div>
    </div>
  );
}

function absParent(p: string): string {
  return p.slice(0, p.lastIndexOf('/')) || '/';
}
function absJoin(dir: string, name: string): string {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}
function isUnder(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
}

// Model: web.ServerDirPicker — the shared folder tree over the *server's*
// filesystem (server.BrowseDirs): the browser's native folder picker only
// sees the client machine and never yields a path. The tree is rooted at the
// home directory, or at the typed path when that lies outside it; "↑" on the
// root row re-roots one level up, so anything on the machine is reachable.
function ServerDirPicker({ initialPath, onSelect, onClose }: {
  initialPath?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<{ root: string; selected: string; home: string } | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const typed = initialPath?.trim();
      // A typed path that doesn't exist falls back to home.
      const r = await (typed ? browseDirs(typed).catch(() => browseDirs()) : browseDirs());
      if (alive) setView({ home: r.home, selected: r.path, root: isUnder(r.path, r.home) ? r.home : r.path });
    })().catch(() => { if (alive) onClose(); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!view) return null;
  const { root, selected, home } = view;
  // Open the chain from the root down to the selection.
  const chain: string[] = [];
  for (let p = selected; p !== root && isUnder(p, root); p = absParent(p)) chain.push(p);
  return (
    <DirTreePicker
      key={root}
      title="Choose folder"
      ariaLabel="Choose folder"
      root={root}
      rootLabel={root === home ? '~' : root}
      onRootUp={root === '/' ? undefined : () => setView({ home, root: absParent(root), selected: root })}
      list={async (path) => (await browseDirs(path)).dirs.map((name) => ({ name, path: absJoin(path, name) }))}
      mkdir={async (parent, name) => (await makeServerDir(absJoin(parent, name))).path}
      initialSelected={selected}
      initialExpanded={chain}
      confirmLabel="Select this folder"
      describe={(dir) => dir}
      onPick={onSelect}
      onClose={onClose}
    />
  );
}
