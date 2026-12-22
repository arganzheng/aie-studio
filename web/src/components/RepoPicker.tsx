import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Project } from '../types';
import {
  disconnectHost, fetchHostCloneJob, fetchHostRepos, fetchHostStatus, startHostClone,
  type GitHostId, type GitHostStatus, type HostCloneJob, type HostRepo,
} from '../api';

// Same as the server's defaultProjectName (server.GitHosts): repository
// names joined with "+", owner/name when the owners differ.
export function defaultProjectName(fullNames: readonly string[]): string {
  const owners = new Set(fullNames.map((f) => f.split('/')[0].toLowerCase()));
  return fullNames.map((f) => (owners.size > 1 ? f : f.split('/')[1])).join('+');
}

// Model: web.RepoPicker — the code-host side of adding a project (GitHub,
// GitCode; like Antigravity's "Add Resource → GitHub"): connect the account
// once, filter and tick repositories, Add. They are cloned to the clone
// folder (a clone already there is reused) and become one project, the
// first ticked the primary folder (entity Project.extraPaths).
export function RepoPicker({ host, label, onAdded, onCancel }: {
  host: GitHostId;
  label: string;
  onAdded: (p: Project) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [status, setStatus] = useState<GitHostStatus | null>(null);
  const [repos, setRepos] = useState<HostRepo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  // Ticked, in the order ticked: the first is the primary folder.
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [job, setJob] = useState<HostCloneJob | null>(null);

  const loadRepos = useCallback(async (fresh: boolean) => {
    setLoading(true);
    setError(null);
    try { setRepos((await fetchHostRepos(host, fresh)).repos); }
    catch (e: any) {
      setError(e.message);
      if (e.connected === false) setStatus((s) => (s ? { ...s, connected: false, login: null } : s));
    } finally { setLoading(false); }
  }, [host]);

  useEffect(() => {
    setStatus(null); setRepos(null); setPicked([]); setJob(null); setError(null);
    fetchHostStatus(host).then((s) => { setStatus(s); if (s.connected) void loadRepos(false); }, (e) => setError(e.message));
  }, [host, loadRepos]);

  // Follow the clone job until it ends.
  useEffect(() => {
    if (!job || job.state !== 'running') return;
    const t = window.setTimeout(async () => {
      try {
        const next = await fetchHostCloneJob(host, job.id);
        setJob(next);
        if (next.state === 'done' && next.project) await onAdded(next.project);
      } catch (e: any) { setError(e.message); setJob(null); }
    }, 700);
    return () => window.clearTimeout(t);
  }, [job, host, onAdded]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (repos ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q));
  }, [repos, filter]);

  const toggle = (full: string) => setPicked((p) => (p.includes(full) ? p.filter((x) => x !== full) : [...p, full]));

  async function add() {
    if (!picked.length) return;
    setError(null);
    try { setJob(await startHostClone(host, picked, name.trim() || undefined)); }
    catch (e: any) { setError(e.message); }
  }

  if (!status) return <div className="gh-picker"><div className="gh-empty">{error ?? 'Loading…'}</div></div>;

  if (!status.configured) {
    return (
      <div className="gh-picker">
        <div className="gh-empty">{label} is not set up on this server. An administrator has to register a {label} OAuth app and save its Client ID and secret in <code>{host}-oauth.json</code> in the server's config folder.</div>
      </div>
    );
  }

  if (!status.connected) {
    return (
      <div className="gh-picker">
        <div className="gh-connect">
          <div>Connect your {label} account to pick repositories. They are cloned to <code>{status.cloneDir}</code>.</div>
          {/* A full-page navigation: the host's sign-in page cannot open in a frame. */}
          <a className="pm-btn primary gh-connect-btn" href={`/api/${host}/connect`}>Connect {label}</a>
        </div>
        {error && <div className="gh-error">{error}</div>}
      </div>
    );
  }

  if (job) {
    return (
      <div className="gh-picker">
        <div className="gh-head"><span>{job.state === 'running' ? 'Cloning…' : job.state === 'done' ? 'Added' : 'Could not add the project'}</span></div>
        <div className="gh-list">
          {job.repos.map((r) => (
            <div key={r.fullName} className={`gh-row gh-job-${r.state}`}>
              <span className="gh-state">{r.state === 'done' ? '✓' : r.state === 'reused' ? '✓' : r.state === 'error' ? '✕' : r.state === 'cloning' ? '…' : '·'}</span>
              <span className="gh-name">{r.fullName}</span>
              <span className="gh-meta">
                {r.state === 'reused' ? `already at ${r.dir}` : r.state === 'done' ? `cloned to ${r.dir}` : r.state === 'cloning' ? r.progress ?? 'cloning' : r.state === 'error' ? r.error : 'waiting'}
              </span>
            </div>
          ))}
        </div>
        {job.state === 'error' && (
          <div className="pm-add-buttons">
            <span className="gh-error">{job.error}</span>
            <span className="pm-spacer" />
            <button type="button" className="pm-btn" onClick={() => setJob(null)}>Back</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="gh-picker">
      <div className="gh-head">
        <span>Add {label} repositories</span>
        <span className="gh-who">
          {status.login}
          <button type="button" className="gh-link" onClick={async () => { await disconnectHost(host); setStatus({ ...status, connected: false, login: null }); setRepos(null); setPicked([]); }}>Disconnect</button>
        </span>
        <button type="button" className="pm-btn icon gh-refresh" disabled={loading} onClick={() => void loadRepos(true)} title={`Refresh the list from ${label}`} aria-label="Refresh">⟳</button>
      </div>
      <input className="gh-filter" placeholder="Filter repositories…" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
      <div className="gh-list" role="listbox" aria-multiselectable="true">
        {repos === null && <div className="gh-empty">{loading ? 'Loading repositories…' : ''}</div>}
        {repos && !shown.length && <div className="gh-empty">{filter ? 'No repository matches.' : 'No repositories.'}</div>}
        {shown.map((r) => {
          const i = picked.indexOf(r.fullName);
          return (
            <label key={r.fullName} className={`gh-row${i >= 0 ? ' picked' : ''}${r.local === 'conflict' ? ' blocked' : ''}`} title={r.description ?? r.fullName}>
              <input type="checkbox" checked={i >= 0} disabled={r.local === 'conflict'} onChange={() => toggle(r.fullName)} />
              <span className="gh-name">{r.fullName}</span>
              {r.private && <span className="gh-badge">Private</span>}
              {i === 0 && picked.length > 1 && <span className="gh-badge primary" title="Sessions run in this one">Main</span>}
              <span className="gh-meta">
                {r.local === 'cloned' ? 'already cloned' : r.local === 'conflict' ? `${r.dir} is in the way` : ''}
              </span>
            </label>
          );
        })}
      </div>
      {picked.length > 1 && (
        <input className="gh-filter" placeholder={`Name (default: ${defaultProjectName(picked)})`} title={`Project name; leave empty for ${defaultProjectName(picked)}`} value={name} onChange={(e) => setName(e.target.value)} />
      )}
      {error && <div className="gh-error">{error}</div>}
      <div className="pm-add-buttons">
        {status.manageUrl && <a className="gh-link" href={status.manageUrl} target="_blank" rel="noopener noreferrer" title={`Grant access to an organization's repositories on ${label}`}>Missing a repository?</a>}
        <span className="pm-spacer" />
        <span className="gh-count">{picked.length ? `${picked.length} selected` : ''}</span>
        <button type="button" className="pm-btn primary" disabled={!picked.length} onClick={() => void add()}>Add</button>
        <button type="button" className="pm-btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
