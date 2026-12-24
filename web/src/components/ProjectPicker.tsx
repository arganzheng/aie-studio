import { Fragment, useEffect, useRef, useState } from 'react';
import { NO_PROJECT_ID, type Project } from '../types';

// Model: web.ProjectPicker — selection + sidebar toggles. Adding, archiving and
// removing projects live in ProjectManager ("⚙ Manage projects…"); the caller
// passes only non-archived projects here.
export function ProjectPicker({
  projects,
  activeId,
  onSelect,
  onManage,
  onOpenSettings,
  onOpenAutomations,
  onOpenDevinUsage,
  onOpenDebug,
}: {
  projects: Project[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onManage: () => void;
  onOpenSettings?: () => void;
  onOpenAutomations?: () => void;
  onOpenDevinUsage?: () => void;
  onOpenDebug?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const active = projects.find((p) => p.id === activeId) ?? null;

  function toggle() {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 2, left: r.left, width: Math.max(220, r.width) });
    }
    setOpen((v) => !v);
  }

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent | TouchEvent) {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  return (
    <>
      <button ref={btnRef} className="project-picker-btn" onClick={toggle} title={active?.id === NO_PROJECT_ID ? 'Sessions here belong to no project' : active?.path}>
        <span className="project-picker-name">{active ? active.name : 'Select project'}</span>
        <span className="project-picker-chevron">▾</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          className="project-picker-menu"
          style={{ top: pos.top, left: pos.left, minWidth: pos.width }}
        >
          {onOpenDevinUsage && (
            <div
              className="picker-add-action"
              role="menuitem"
              onClick={() => { setOpen(false); onOpenDevinUsage(); }}
            >📊 Devin usage</div>
          )}
          {onOpenSettings && (
            <div
              className="picker-add-action"
              onClick={() => { setOpen(false); onOpenSettings(); }}
            >⚙ Settings</div>
          )}
          {onOpenAutomations && (
            <div
              className="picker-add-action"
              role="menuitem"
              onClick={() => { setOpen(false); onOpenAutomations(); }}
            >⏱ Automations</div>
          )}
          {(onOpenDevinUsage || onOpenSettings) && <div className="picker-divider" />}
          {projects.map((p) => (
            <Fragment key={p.id}>
              <div
                className={`picker-item ${p.id === activeId ? 'active' : ''}`}
                onClick={() => { onSelect(p.id); setOpen(false); }}
                title={p.id === NO_PROJECT_ID ? 'Sessions that belong to no project' : p.path}
              >
                <span className="picker-item-name">{p.name}</span>
              </div>
              {p.id === NO_PROJECT_ID && projects.length > 1 && <div className="picker-divider" />}
            </Fragment>
          ))}
          {projects.length > 0 && <div className="picker-divider" />}
          <div
            className="picker-add-action"
            role="menuitem"
            onClick={() => { setOpen(false); onManage(); }}
          >⚙ Manage projects…</div>
          {onOpenDebug && (
            <>
              <div className="picker-divider" />
              <div
                className="picker-add-action"
                onClick={() => { setOpen(false); onOpenDebug(); }}
              >🐞 Debug window</div>
            </>
          )}
        </div>
      )}
    </>
  );
}
