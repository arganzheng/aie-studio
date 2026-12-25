import type { SessionKind } from '../lib/sessionList';
import { NO_PROJECT_ID, type Project } from '../types';
import { providerIcon } from './TabBar';

const ADD = '@add';

// Model: web.NewSessionBar — above the input of a blank new session, which is
// otherwise the same chat as any other: the project it goes to and who
// answers. Changing either swaps the blank tab for one there; the draft comes
// along. Gone with the first message; in No Project, MoveSessionBar takes over.
export function NewSessionBar({ projects, projectId, kinds, kind, onProject, onAddProject, onKind }: {
  // Visible projects, No Project included.
  projects: Project[];
  projectId: string;
  // The providers switched on for this device.
  kinds: SessionKind[];
  kind: SessionKind;
  onProject: (id: string) => void;
  onAddProject: () => void;
  onKind: (k: SessionKind) => void;
}) {
  return (
    <div className="new-session-bar">
      <select
        className="new-session-project"
        aria-label="Project for this session"
        title={projectId === NO_PROJECT_ID ? 'This session belongs to no project' : projects.find((p) => p.id === projectId)?.path}
        value={projectId}
        onChange={(e) => (e.target.value === ADD ? onAddProject() : onProject(e.target.value))}
      >
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value={ADD}>＋ Add project…</option>
      </select>
      {kinds.length > 1 && (
        <div className="new-session-kinds" role="radiogroup" aria-label="Who answers">
          {kinds.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => { if (k !== kind) onKind(k); }}>
              <span className="tab-icon">{providerIcon(k === 'devin' ? 'devin' : 'session')}</span>{k === 'devin' ? 'Devin' : 'Claude'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Model: web.MoveSessionBar — the same list, in the same place, once a No
// Project session has begun: picking a project carries the conversation on in
// that project's folder (server.MoveSession).
export function MoveSessionBar({ projects, state, onProject, onAddProject }: {
  // Where it can go: No Project not included.
  projects: Project[];
  state: 'ready' | 'working' | 'moving';
  onProject: (id: string) => void;
  onAddProject: () => void;
}) {
  return (
    <div className="new-session-bar">
      <select
        className="new-session-project"
        aria-label="Move this session to a project"
        disabled={state !== 'ready'}
        title={state === 'working' ? 'It is working: wait for it to finish, or stop it first' : 'Pick a project to carry this conversation on in its folder. Files made in No Project stay where they are.'}
        value={NO_PROJECT_ID}
        onChange={(e) => (e.target.value === ADD ? onAddProject() : onProject(e.target.value))}
      >
        <option value={NO_PROJECT_ID}>{state === 'moving' ? 'Moving…' : 'No Project'}</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value={ADD}>＋ Add project…</option>
      </select>
    </div>
  );
}

// Model: web.NewSession — the main area while no tab is open in this project.
// New itself has no page: it opens a blank chat, the same as any other.
export function NewSessionEmpty({ kinds, onNew }: { kinds: SessionKind[]; onNew: (k: SessionKind) => void }) {
  if (kinds.length === 0) return <div className="empty">Claude and Devin are both switched off on this device (Settings).</div>;
  return (
    <div className="empty new-session-empty">
      <span>Open a file or start a session</span>
      <div className="new-session-start">
        {kinds.map((k) => <button key={k} type="button" className="pm-btn" onClick={() => onNew(k)}>New {k === 'devin' ? 'Devin' : 'Claude'} session</button>)}
      </div>
    </div>
  );
}
