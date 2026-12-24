import { useState } from 'react';
import { EFFORT_HINTS } from '../useClaudeModels';

// Model: Session.effort — the effort button in the status bar and its menu.
// It is always there, also at the default, so the setting can be found; what
// is picked holds for this session only.
export function EffortPicker({ effort, options, onPick }: {
  effort: string; // '' = the model's own default
  options: { supported: boolean; options: string[]; default: string | null };
  onPick: (level: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rows = options.supported
    ? [{ value: '', label: 'Default', hint: options.default ? `This model's own: ${options.default}` : "The model's own default" },
       ...options.options.map((l) => ({ value: l, label: l, hint: EFFORT_HINTS[l] ?? '' }))]
    : [];
  return (
    <div className="chat-status-model-wrap">
      <button
        className={`chat-status-mode chat-status-effort${effort ? ' chosen' : ''}`}
        title="How much Claude thinks in this session — click to change"
        aria-label={`Effort: ${effort || 'default'}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        type="button"
      >Effort: {effort || 'default'}</button>
      {open && (
        <>
          <div className="model-picker-backdrop" onClick={() => setOpen(false)} />
          <div className="model-picker mode-picker effort-picker" role="menu">
            <div className="model-picker-group-label">Effort · this session</div>
            {!options.supported && <div className="effort-picker-none">Not supported by this model</div>}
            {rows.map((r) => (
              <button
                key={r.value}
                className={`mode-picker-item${r.value === effort ? ' current' : ''}`}
                role="menuitemradio"
                aria-checked={r.value === effort}
                onClick={() => { setOpen(false); if (r.value !== effort) onPick(r.value); }}
                type="button"
              >
                <span className="mode-picker-label">{r.label}</span>
                {r.hint && <span className="mode-picker-desc">{r.hint}</span>}
                {r.value === effort && <span className="mode-picker-check" aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
