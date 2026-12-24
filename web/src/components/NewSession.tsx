import { useEffect, useRef } from 'react';
import { NO_PROJECT_ID, type Project, type SendKey } from '../types';
import type { SessionKind } from '../lib/sessionList';
import { isSendKeyTrigger } from '../lib/sendKey';
import { providerIcon } from './TabBar';

// Model: web.NewSession — where every new session starts: write the first
// message, see (and change) which project it goes to and who answers, send.
// The global New starts at No Project, a project's own "+" at that project.
// Nothing exists until it is sent; an empty one opens a blank chat, for a
// first message with files or commands.
export function NewSession({ projects, projectId, kinds, kind, text, sendKey, onProject, onAddProject, onKind, onText, onStart, onClose }: {
  // Visible projects, No Project included.
  projects: Project[];
  projectId: string;
  // The providers switched on for this device.
  kinds: SessionKind[];
  kind: SessionKind;
  text: string;
  sendKey: SendKey;
  onProject: (id: string) => void;
  onAddProject: () => void;
  onKind: (k: SessionKind) => void;
  onText: (t: string) => void;
  onStart: () => void;
  // Back to the tab it covers; omitted when there is none.
  onClose?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, [projectId, kind]);
  const project = projects.find((p) => p.id === projectId);
  const free = projectId === NO_PROJECT_ID;
  if (kinds.length === 0) return <div className="empty">Claude and Devin are both switched off on this device (Settings).</div>;
  return (
    <div className="new-session" onKeyDown={(e) => { if (e.key === 'Escape' && onClose) { e.stopPropagation(); onClose(); } }}>
      <div className="new-session-box">
        <div className="new-session-title">
          <span>New session</span>
          {onClose && <button type="button" className="settings-close" onClick={onClose} aria-label="Close" title="Back (Esc)">×</button>}
        </div>
        <div className="new-session-where">
          <select
            className="new-session-project"
            aria-label="Project"
            title={free ? 'This session belongs to no project' : project?.path}
            value={projectId}
            onChange={(e) => (e.target.value === ADD ? onAddProject() : onProject(e.target.value))}
          >
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value={ADD}>＋ Add project…</option>
          </select>
          {kinds.length > 1 && (
            <div className="new-session-kinds" role="radiogroup" aria-label="Who answers">
              {kinds.map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => onKind(k)}>
                  <span className="tab-icon">{providerIcon(k === 'devin' ? 'devin' : 'session')}</span>{k === 'devin' ? 'Devin' : 'Claude'}
                </button>
              ))}
            </div>
          )}
        </div>
        <textarea
          ref={ref}
          value={text}
          rows={5}
          placeholder={free ? 'Ask anything…' : `What should be done in ${project?.name ?? 'this project'}?`}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            if (isSendKeyTrigger(sendKey, { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: e.nativeEvent.isComposing })) { e.preventDefault(); onStart(); }
          }}
        />
        <div className="new-session-foot">
          <span className="new-session-hint">{free ? 'Not tied to any project or repository.' : `Runs in ${project?.path ?? ''}`}</span>
          <button type="button" className="pm-btn primary" onClick={onStart}>{text.trim() ? 'Send' : 'Open blank chat'}</button>
        </div>
      </div>
    </div>
  );
}

const ADD = '@add';
