import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PushSettings } from './PushSettings';
import { requestSystemNotify, systemNotifyState } from '../lib/sessionAlertEffects';
import type { Settings, SendKey, Theme, FontScale, LocalPrefs } from '../types';
import { usePwaInstall } from '../usePwaInstall';
import { sectionsForGroup, type SettingsGroupId } from '../registry';
import { useClaudeModels, EFFORT_LEVELS } from '../useClaudeModels';
import { listDevinVersions, type DevinVersion } from '../api';
import { TRANSPORT_OPTIONS, lastTransport, readTransportPref, writeTransportPref, type TransportPref } from '../lib/duplex';

type SelectOption = { value: string; label: string; hint?: string; group?: string };

const SEND_KEY_OPTIONS: SelectOption[] = [
  { value: 'cmd-enter', label: 'Cmd/Ctrl + Enter', hint: 'Enter inserts newline; ⌘/Ctrl + Enter sends' },
  { value: 'shift-enter', label: 'Shift + Enter', hint: 'Enter inserts newline; Shift + Enter sends' },
  { value: 'enter', label: 'Enter', hint: 'Enter sends; Shift + Enter inserts newline' },
];

const THEME_OPTIONS: SelectOption[] = [
  { value: 'dark', label: 'Dark', hint: 'VSCode-like dark palette (default)' },
  { value: 'light', label: 'Light', hint: 'Clean light palette' },
  { value: 'dim', label: 'Dim', hint: 'Softer dark (GitHub Dim-ish)' },
];

// Claude model list is loaded dynamically from /api/models (Anthropic's signed
// catalog filtered by local CLI version) — see useClaudeModels.
const DEFAULT_MODEL_OPTION: SelectOption = { value: '', label: 'Default', hint: 'Whatever claude CLI picks' };

const EFFORT_HINTS: Record<string, string> = {
  low: 'Fastest, least thinking',
  medium: 'Balanced',
  high: 'Most models default here',
  xhigh: 'Claude 5 family and Opus 4.7/4.8 only',
  max: 'Slowest, deepest reasoning',
};
const EFFORT_OPTIONS: SelectOption[] = [
  { value: '', label: 'Default', hint: "claude's per-model default" },
  ...EFFORT_LEVELS.map((lvl) => ({ value: lvl, label: lvl, hint: EFFORT_HINTS[lvl] })),
];

// Devin exposes ~75 model IDs via ACP; this curated set covers the practical
// picks. Empty value defers to Devin's own default (swe-1-6-fast at the time
// of writing). Mid-session switching is available via the model picker.
const DEVIN_MODEL_OPTIONS: SelectOption[] = [
  { value: '', label: 'Default', hint: "Whatever Devin picks" },
  { value: 'claude-opus-4-7-medium', label: 'Claude Opus 4.7 · Medium', hint: 'Balanced reasoning' },
  { value: 'claude-opus-4-7-high', label: 'Claude Opus 4.7 · High', hint: 'More reasoning, slower' },
  { value: 'claude-opus-4-6-thinking', label: 'Claude Opus 4.6 Thinking', hint: 'Previous flagship + thinking' },
  { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', hint: 'Faster, less expensive' },
  { value: 'claude-sonnet-4-6-thinking', label: 'Claude Sonnet 4.6 Thinking', hint: 'Sonnet + thinking' },
  { value: 'gpt-5-5-medium', label: 'GPT-5.5 · Medium', hint: 'OpenAI mid tier' },
  { value: 'gpt-5-5-high', label: 'GPT-5.5 · High', hint: 'OpenAI high tier' },
  { value: 'gemini-3-1-pro-high', label: 'Gemini 3.1 Pro · High', hint: 'Google high tier' },
  { value: 'adaptive', label: 'Adaptive', hint: 'Devin auto-balances quality/cost' },
];

// Devin ACP mode ids (see DevinPanel MODE_ICON). '' = Devin's own default.
const DEVIN_MODE_OPTIONS: SelectOption[] = [
  { value: '', label: 'Default', hint: 'Whatever Devin picks (Code)' },
  { value: 'bypass', label: '🛡️ Bypass', hint: 'Auto-approve every tool call' },
  { value: 'accept-edits', label: '💻 Code', hint: "Devin's default: auto-approve file edits, ask for the rest" },
  { value: 'ask', label: '💬 Ask', hint: 'Confirm each tool call' },
  { value: 'plan', label: '📋 Plan', hint: 'Plan first, no edits' },
];

const FONT_SCALE_OPTIONS: SelectOption[] = [
  { value: 'small', label: 'Small', hint: 'Compact — more content per screen' },
  { value: 'normal', label: 'Normal', hint: 'Default reading size' },
  { value: 'large', label: 'Large', hint: '1.18×' },
  { value: 'xlarge', label: 'Extra Large', hint: '1.35×' },
  { value: 'huge', label: 'Huge', hint: '1.65×' },
  { value: 'xhuge', label: 'Extra Huge', hint: '2.0× — accessibility / projection' },
];

// Model: web.Settings rule-431 / page SettingsPane — one pane at a time.
const GROUPS: { id: SettingsGroupId; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'claude', label: 'Claude' },
  { id: 'devin', label: 'Devin' },
  { id: 'features', label: 'Features' },
];

// Installed devin CLI versions (model: server.ListDevinVersions). '' = auto.
// Model: web entity Settings.claudeBridge — which Claude tab kind the ⋮ menu opens.
const CLAUDE_BRIDGE_OPTIONS: SelectOption[] = [
  { value: 'sdk', label: 'Agent SDK (default)', hint: 'New / Resume open claude-sdk tabs: AI-generated session titles, ✎ rename, same transcripts as the classic bridge.' },
  { value: 'cli', label: 'Classic (claude -p subprocess)', hint: 'New / Resume open the original session tabs driven by the hand-rolled stream-json bridge.' },
];

// A saved version that is no longer installed stays selectable so the user can
// see it, but the server treats it as auto.
function devinVersionOptions(versions: DevinVersion[] | null, selected: string): SelectOption[] {
  const newest = versions?.[0]?.version;
  const opts: SelectOption[] = [{
    value: '',
    label: 'Auto (newest installed)',
    hint: newest ? `Currently resolves to ${newest}` : "Follows the CLI's own `current` link",
  }];
  for (const v of versions ?? []) {
    opts.push({ value: v.version, label: v.current ? `${v.version} (current)` : v.version, hint: 'Pinned until you change it' });
  }
  if (selected && !opts.some((o) => o.value === selected)) {
    opts.push({ value: selected, label: `${selected} (not installed)`, hint: 'Not found on this machine — Auto is used instead' });
  }
  return opts;
}

// One compact row per setting: label, <select>, and the hint for whichever
// option is currently chosen. Options with a `group` render inside an
// <optgroup>; ungrouped ones come first.
export function SettingsSelect({
  label,
  name,
  value,
  options,
  onChange,
  showId,
  footer,
}: {
  label: string;
  name: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  showId?: boolean;
  footer?: ReactNode;
}) {
  const id = `settings-${name}`;
  const current = options.find((o) => o.value === value);
  const ungrouped = options.filter((o) => !o.group);
  const groups: { label: string; options: SelectOption[] }[] = [];
  for (const o of options) {
    if (!o.group) continue;
    let g = groups.find((x) => x.label === o.group);
    if (!g) { g = { label: o.group, options: [] }; groups.push(g); }
    g.options.push(o);
  }
  const renderOption = (o: SelectOption) => (
    <option key={o.value || '__default'} value={o.value}>{o.label}</option>
  );
  return (
    <div className="settings-section">
      <label className="settings-label" htmlFor={id}>{label}</label>
      <select id={id} className="settings-select" value={value} onChange={(e) => onChange(e.target.value)}>
        {ungrouped.map(renderOption)}
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>{g.options.map(renderOption)}</optgroup>
        ))}
      </select>
      {(current?.hint || (showId && value)) && (
        <div className="settings-option-hint">
          {current?.hint}
          {showId && value && <code className="settings-mono">{value}</code>}
        </div>
      )}
      {footer}
    </div>
  );
}

// One checkbox row (label + text + hint); shared by the on/off settings.
// The models the quota guard may fall back to: every real choice of the model
// list (not "default"), plus the one stored if the list no longer has it.
export function quotaFallbackOptions(options: ReadonlyArray<{ value: string; label: string }>, current: string): Array<{ value: string; label: string }> {
  const real = options.filter((o) => o.value !== '');
  return real.some((o) => o.value === current) ? real : [{ value: current, label: current }, ...real];
}

// A text setting saved when the field loses focus or on Enter.
function TextSetting({ label, value, placeholder, onCommit, hint }: {
  label: string; value: string; placeholder?: string; onCommit: (v: string) => void; hint?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => { if (draft.trim() !== value) onCommit(draft.trim()); };
  return (
    <div className="settings-section">
      <div className="settings-label">{label}</div>
      <input
        className="settings-select"
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
      />
      {hint && <div className="settings-option-hint">{hint}</div>}
    </div>
  );
}

function Toggle({ label, checked, onChange, text, hint }: {
  label: string; checked: boolean; onChange: (v: boolean) => void; text: string; hint: string;
}) {
  return (
    <div className="settings-section">
      <div className="settings-label">{label}</div>
      <label className="settings-option">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <div className="settings-option-text">
          <div>{text}</div>
          <div className="settings-option-hint">{hint}</div>
        </div>
      </label>
    </div>
  );
}

export function Settings({
  settings,
  local,
  onLocalChange,
  username,
  onChange,
  onClose,
  onSignOut,
}: {
  settings: Settings;
  // Device-local prefs (localStorage; model: web entity Settings
  // claudeBridge / showWireMenu). Changes apply immediately, no server round trip.
  local: LocalPrefs;
  onLocalChange: (next: LocalPrefs) => void;
  username?: string;
  onChange: (s: Settings) => void;
  onClose: () => void;
  onSignOut: () => void;
}) {
  // Auto-saved indicator. Settings persist on every change; we flash a
  // "Saved" badge so the user has feedback (no explicit Save button means
  // people often wonder if their click took effect).
  const [savedFlash, setSavedFlash] = useState(false);
  const flashTimer = useRef<number | null>(null);
  const [group, setGroup] = useState<SettingsGroupId>('general');
  const [transport, setTransport] = useState<TransportPref>(readTransportPref);
  // Browser permission for OS notifications (per device, not a stored setting).
  const [sysNotify, setSysNotify] = useState(systemNotifyState);
  const pwa = usePwaInstall();
  const [devinVersions, setDevinVersions] = useState<DevinVersion[] | null>(null);
  useEffect(() => {
    let alive = true;
    listDevinVersions().then((r) => { if (alive) setDevinVersions(r.versions); }).catch(() => { if (alive) setDevinVersions([]); });
    return () => { alive = false; };
  }, []);
  const modelCatalog = useClaudeModels();
  function flashSaved() {
    setSavedFlash(true);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setSavedFlash(false), 1200);
  }
  function commit(next: Settings) {
    onChange(next);
    flashSaved();
  }

  const modelOptions: SelectOption[] = [
    DEFAULT_MODEL_OPTION,
    ...modelCatalog.aliases.map((a) => ({
      value: a.id, label: a.name, hint: a.description || 'Alias — auto-upgrade on new releases', group: 'Aliases (auto-latest)',
    })),
    ...modelCatalog.models.map((m) => ({
      value: m.id, label: m.name, hint: m.description || '', group: m.section === 'main' ? 'Latest' : 'Previous',
    })),
  ];

  const registered = sectionsForGroup(group).map((section) => (
    <div key={section.id} className="settings-section">
      <div className="settings-label">{section.label}</div>
      {section.render({ settings, commit })}
    </div>
  ));

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span>Settings</span>
          <span className="settings-saved-flash" data-on={savedFlash ? '1' : '0'}>Saved ✓</span>
          <button className="settings-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="settings-tabs" role="tablist">
          {GROUPS.map((g) => (
            <button
              key={g.id}
              role="tab"
              aria-selected={group === g.id}
              className={`settings-tab ${group === g.id ? 'active' : ''}`}
              onClick={() => setGroup(g.id)}
            >{g.label}</button>
          ))}
        </div>
        <div className="settings-body">
          {group === 'general' && (
            <>
              <SettingsSelect
                label="Theme"
                name="theme"
                value={settings.theme}
                options={THEME_OPTIONS}
                onChange={(v) => commit({ ...settings, theme: v as Theme })}
              />
              <SettingsSelect
                label="Font size"
                name="fontScale"
                value={settings.fontScale}
                options={FONT_SCALE_OPTIONS}
                onChange={(v) => commit({ ...settings, fontScale: v as FontScale })}
              />
              <SettingsSelect
                label="Send message with"
                name="sendKey"
                value={settings.sendKey}
                options={SEND_KEY_OPTIONS}
                onChange={(v) => commit({ ...settings, sendKey: v as SendKey })}
              />
              <SettingsSelect
                label="Connection (this device)"
                name="transport"
                value={transport}
                options={TRANSPORT_OPTIONS}
                onChange={(v) => { const next = v as TransportPref; writeTransportPref(next); setTransport(next); flashSaved(); }}
                footer={
                  <div className="settings-option-hint">
                    Use HTTP when a proxy blocks WebSockets (e.g. "403 WebSocketBlock"). Applies to sessions opened from now on; reload the page to switch open ones.
                    {lastTransport() && <> This page is on <code className="settings-mono">{lastTransport()}</code>.</>}
                  </div>
                }
              />
              <div className="settings-section">
                <div className="settings-label">Install as app</div>
                {pwa.isInstalled ? (
                  <div className="settings-option-hint">Already installed on this device.</div>
                ) : pwa.canInstall ? (
                  <div className="settings-account-row">
                    <div className="settings-option-text">
                      <div>Pin AI Studio to your home screen / launcher.</div>
                      <div className="settings-option-hint">Standalone window, no browser chrome.</div>
                    </div>
                    <button className="settings-signout" onClick={() => pwa.install()}>Install app</button>
                  </div>
                ) : (
                  <div className="settings-option-hint">
                    Browser hasn't offered installation yet — interact with the app for a bit then reopen Settings, or use the browser menu (Chrome: ⋮ → Install / Add to Home Screen; iOS Safari: Share → Add to Home Screen).
                  </div>
                )}
              </div>
              {username && (
                <div className="settings-section">
                  <div className="settings-label">Account</div>
                  <div className="settings-account-row">
                    <div className="settings-option-text">
                      <div>Signed in as <code className="settings-mono">{username}</code></div>
                    </div>
                    <button className="settings-signout" onClick={onSignOut}>Sign out</button>
                  </div>
                </div>
              )}
              {registered}
            </>
          )}

          {group === 'claude' && (
            <>
              <Toggle
                label="Claude (this device)"
                checked={local.enableClaude}
                onChange={(v) => { onLocalChange({ ...local, enableClaude: v }); flashSaved(); }}
                text="Enable Claude on this device"
                hint='Off hides "New / Resume Claude session" in the tab menu. Open Claude tabs and everything else keep working.'
              />
              <SettingsSelect
                label="Default Claude model (new sessions)"
                name="model"
                value={settings.model ?? ''}
                options={modelOptions}
                showId
                onChange={(v) => commit({ ...settings, model: v })}
                footer={
                  <>
                    {modelCatalog.error && (
                      <div className="settings-option-hint" style={{ color: 'var(--color-error, #d33)' }}>
                        Catalog unavailable — aliases only. ({modelCatalog.error})
                      </div>
                    )}
                    <div className="settings-option-hint">
                      Mid-session switching: click the model name in the status bar.
                      {modelCatalog.cliVersion && <> · claude CLI {modelCatalog.cliVersion}</>}
                    </div>
                  </>
                }
              />
              <SettingsSelect
                label="Default Claude effort (new sessions)"
                name="effort"
                value={settings.effort ?? ''}
                options={EFFORT_OPTIONS}
                onChange={(v) => commit({ ...settings, effort: v })}
                footer={
                  <div className="settings-option-hint">
                    Haiku 4.5 and Opus 4.1 ignore effort. Mid-session changes restart the claude process on the same transcript.
                  </div>
                }
              />
              {/* Model: server.QuotaGuard — the switch, and what only means
                  something while it is on. */}
              <div className="settings-section">
                <div className="settings-label">Quota guard</div>
                <label className="settings-option">
                  <input type="checkbox" id="settings-quota-guard" checked={settings.quotaGuard ?? true} onChange={(e) => commit({ ...settings, quotaGuard: e.target.checked })} />
                  <div className="settings-option-text">
                    <div>Switch model before a model's quota runs out</div>
                    <div className="settings-option-hint">While a Claude (Agent SDK) session is working, the plan quota is checked every minute. When the quota of the session's own model (for example Weekly · Fable) reaches the threshold and the shared 5-hour and weekly quotas still have room, the session moves to the fallback model and carries on. When a shared quota reaches the threshold no model helps: Claude is asked to save its progress and stop. You are notified either way, and again when the quota resets (the session is not switched back for you).</div>
                  </div>
                </label>
                {(settings.quotaGuard ?? true) && (
                  <div className="settings-sub">
                    <label className="settings-sub-row">
                      <span className="settings-sub-label">Threshold</span>
                      <select className="settings-select" id="settings-quota-guard-threshold" value={String(settings.quotaGuardThreshold ?? 95)} onChange={(e) => commit({ ...settings, quotaGuardThreshold: Number(e.target.value) })}>
                        {[80, 85, 90, 93, 95, 97, 98, 99].map((n) => <option key={n} value={n}>{n === 95 ? '95% used (default)' : `${n}% used`}</option>)}
                      </select>
                    </label>
                    <label className="settings-sub-row">
                      <span className="settings-sub-label">Fallback model</span>
                      <select className="settings-select" id="settings-quota-guard-fallback" value={settings.quotaGuardFallback || 'opus'} onChange={(e) => commit({ ...settings, quotaGuardFallback: e.target.value })}>
                        {quotaFallbackOptions(modelOptions, settings.quotaGuardFallback || 'opus').map((o) => <option key={o.value} value={o.value}>{o.value === 'opus' ? `${o.label} (default)` : o.label}</option>)}
                      </select>
                    </label>
                    <div className="settings-option-hint">The percentage is read once a minute, so several sessions working at once can use a few percent between two readings: a threshold close to 100% may come too late. Both take effect at once.</div>
                  </div>
                )}
              </div>
              {/* Model: Session.contextUsage levels — the ctx gauge's colours; auto-compact at the red level. */}
              <div className="settings-section">
                <div className="settings-label">Context window</div>
                <div className="settings-sub">
                  <label className="settings-sub-row">
                    <span className="settings-sub-label">Yellow at</span>
                    <select className="settings-select" id="settings-context-warn" value={String(settings.contextWarnPercent ?? 40)} onChange={(e) => commit({ ...settings, contextWarnPercent: Number(e.target.value) })}>
                      {[30, 40, 50, 60, 70, 80].map((n) => <option key={n} value={n}>{n === 40 ? '40% of the window (default)' : `${n}% of the window`}</option>)}
                    </select>
                  </label>
                  <label className="settings-sub-row">
                    <span className="settings-sub-label">Red at</span>
                    <select className="settings-select" id="settings-context-critical" value={String(settings.contextCriticalPercent ?? settings.contextCompactPercent ?? 60)} onChange={(e) => commit({ ...settings, contextCriticalPercent: Number(e.target.value) })}>
                      {[40, 50, 60, 70, 80, 90].map((n) => <option key={n} value={n}>{n === 60 ? '60% of the window (default)' : `${n}% of the window`}</option>)}
                    </select>
                  </label>
                  <div className="settings-option-hint">Colours of the ctx gauge in the status bar (hover it for the numbers). Yellow at or above red goes straight to red.</div>
                </div>
                <label className="settings-option">
                  <input type="checkbox" id="settings-auto-compact" checked={settings.autoCompact ?? true} onChange={(e) => commit({ ...settings, autoCompact: e.target.checked })} />
                  <div className="settings-option-text">
                    <div>Compact automatically at red</div>
                    <div className="settings-option-hint">When a Claude (Agent SDK) turn ends with the gauge red, aie-studio sends /compact, unless you have already written the next message. It does not compact in the middle of a turn: there the CLI's own auto-compact, close to a full window, still applies. Off: red only tells you it is time to compact.</div>
                  </div>
                </label>
              </div>
              <SettingsSelect
                label="Claude bridge (this device)"
                name="claudeBridge"
                value={local.claudeBridge}
                options={CLAUDE_BRIDGE_OPTIONS}
                onChange={(v) => { onLocalChange({ ...local, claudeBridge: v === 'cli' ? 'cli' : 'sdk' }); flashSaved(); }}
              />
              <Toggle
                label="Task list"
                checked={settings.taskListTools ?? true}
                onChange={(v) => commit({ ...settings, taskListTools: v })}
                text="Let Claude keep a task list"
                hint="Claude sessions get the task-list tools (TaskCreate / TaskUpdate), which recent claude CLIs leave off. On a multi-step job Claude writes its plan there and ticks steps off; the line above the chat shows it. Applies to sessions started or resumed after the change."
              />
              <Toggle
                label="Wire capture (this device)"
                checked={local.showWireMenu}
                onChange={(v) => { onLocalChange({ ...local, showWireMenu: v }); flashSaved(); }}
                text={'Show "⚡ New Claude session (wire capture)" in the tab menu'}
                hint="Sessions started from that item route their API calls through the local wire proxy and record every request/response (plaintext prompts included) under the project's .aie/observations/wire/ for the observe tab."
              />
              {registered}
            </>
          )}

          {group === 'devin' && (
            <>
              <Toggle
                label="Devin (this device)"
                checked={local.enableDevin}
                onChange={(v) => { onLocalChange({ ...local, enableDevin: v }); flashSaved(); }}
                text="Enable Devin on this device"
                hint='Off hides "New / Resume Devin session" in the tab menu. Open Devin tabs and everything else keep working.'
              />
              <SettingsSelect
                label="Default Devin model (new sessions)"
                name="devinModel"
                value={settings.devinModel ?? ''}
                options={DEVIN_MODEL_OPTIONS}
                showId
                onChange={(v) => commit({ ...settings, devinModel: v })}
                footer={
                  <div className="settings-option-hint">
                    Devin's full list (~75 models) is available mid-session via the model picker.
                  </div>
                }
              />
              <SettingsSelect
                label="Default Devin mode (new sessions)"
                name="devinMode"
                value={settings.devinMode ?? ''}
                options={DEVIN_MODE_OPTIONS}
                onChange={(v) => commit({ ...settings, devinMode: v })}
                footer={
                  <div className="settings-option-hint">
                    Applied right after the session starts. Resumed sessions keep their own mode; the status-bar Mode picker still works mid-session.
                  </div>
                }
              />
              <SettingsSelect
                label="Devin CLI version"
                name="devinVersion"
                value={settings.devinVersion ?? ''}
                options={devinVersionOptions(devinVersions, settings.devinVersion ?? '')}
                onChange={(v) => commit({ ...settings, devinVersion: v })}
                footer={
                  <div className="settings-option-hint">
                    Applies to the next Devin session you open. Installed versions are read from <code className="settings-mono">~/.local/share/devin/cli/_versions</code>.
                  </div>
                }
              />
              {registered}
            </>
          )}

          {group === 'features' && (
            <>
              <TextSetting
                label="Repository clone folder"
                value={settings.githubCloneDir ?? ''}
                placeholder="~/Code"
                onCommit={(v) => commit({ ...settings, githubCloneDir: v })}
                hint="Repositories added from GitHub or GitCode (Projects → Add project) are cloned to <folder>/<repository>. A clone already there is used as is."
              />
              <Toggle
                label="Session alerts"
                checked={settings.notify ?? true}
                onChange={(v) => commit({ ...settings, notify: v })}
                text="Pop up when a session finishes or needs your input"
                hint="Shown on whichever project or tab you are in, for every session running on the server — not for the one you are looking at. Click a card to go to the session."
              />
              {(settings.notify ?? true) && (
                <>
                  <Toggle
                    label="Alert sound"
                    checked={settings.notifySound ?? true}
                    onChange={(v) => commit({ ...settings, notifySound: v })}
                    text="Play a short chime with each alert"
                    hint="Browsers only allow sound after you have clicked or typed in the page."
                  />
                  <Toggle
                    label="System notifications"
                    checked={!!settings.notifySystem && sysNotify === 'granted'}
                    onChange={(v) => {
                      if (!v) { commit({ ...settings, notifySystem: false }); return; }
                      void requestSystemNotify().then((state) => {
                        setSysNotify(state);
                        commit({ ...settings, notifySystem: state === 'granted' });
                      });
                    }}
                    text="Also notify through the browser / OS while this page is in the background"
                    hint={
                      sysNotify === 'unsupported' ? 'Not available here: needs HTTPS (or localhost), and on iPhone / iPad the app must be added to the Home Screen first.'
                      : sysNotify === 'denied' ? 'Blocked for this site in the browser — allow notifications in the site settings, then turn this on.'
                      : 'Permission is per browser: turning this on asks once on each device.'
                    }
                  />
                  <PushSettings />
                </>
              )}
              <Toggle
                label="Review"
                checked={settings.review ?? false}
                onChange={(v) => commit({ ...settings, review: v })}
                text="Show the Review panel (bookmark messages; comment on AI output and send in batches)"
                hint="Select text in a session (or 💬 a message) to comment; comments collect in batches you send to the AI when ready. Right-hand column on desktop, right drawer on mobile. Existing batches are kept while off."
              />
              <Toggle
                label="Terminal"
                checked={settings.terminal ?? false}
                onChange={(v) => commit({ ...settings, terminal: v })}
                text="Allow a Terminal in the side panel (＋ → Tools → Terminal)"
                hint="A real login shell (zsh) on this machine, in the project directory, as your user. Anyone who can sign in to this app as you can run any command there. The shell guard blocks the obviously destructive ones (sudo, rm -rf /, force-push to main…) but it is not a security boundary. Turning this off ends your open shells."
              />
              {/* One group: the switch, and the two limits that only mean
                  something while it is on. */}
              <div className="settings-section">
                <div className="settings-label">Child sessions</div>
                <label className="settings-option">
                  <input type="checkbox" checked={settings.childSessionTools ?? true} onChange={(e) => commit({ ...settings, childSessionTools: e.target.checked })} />
                  <div className="settings-option-text">
                    <div>Let Claude open child sessions</div>
                    <div className="settings-option-hint">Claude (Agent SDK) sessions get tools to open a child session for a larger piece of work, message it, and receive its answer. Children appear under their parent in Sessions and you can talk to them directly. Applies to sessions started after the change; each child is a full session and uses quota like one.</div>
                  </div>
                </label>
                {(settings.childSessionTools ?? true) && (
                  <div className="settings-sub">
                    <label className="settings-sub-row">
                      <span className="settings-sub-label">Working at once</span>
                      <select className="settings-select" id="settings-child-max-running" value={String(settings.childMaxRunning ?? 10)} onChange={(e) => commit({ ...settings, childMaxRunning: Number(e.target.value) })}>
                        {[2, 4, 6, 10, 15, 20, 30].map((n) => <option key={n} value={n}>{n === 10 ? '10 (default)' : n}</option>)}
                      </select>
                    </label>
                    <label className="settings-sub-row">
                      <span className="settings-sub-label">Nesting</span>
                      <select className="settings-select" id="settings-child-max-depth" value={String(settings.childMaxDepth ?? 2)} onChange={(e) => commit({ ...settings, childMaxDepth: Number(e.target.value) })}>
                        <option value="1">1 level</option>
                        <option value="2">2 levels (default)</option>
                        <option value="3">3 levels</option>
                        <option value="4">4 levels</option>
                      </select>
                    </label>
                    <div className="settings-option-hint">How many child sessions of one session may work at the same time, and how deep they may nest (1 level = children only; 2 = a child may open children of its own). Claude is told to wait, or to do the work itself, when it asks for more. Both take effect at once.</div>
                  </div>
                )}
              </div>
              <Toggle
                label="Rich copy"
                checked={settings.richCopy ?? false}
                onChange={(v) => commit({ ...settings, richCopy: v })}
                text="Show 🍚 on AI replies"
                hint="One click copies the reply to the clipboard with formatting (headings, lists, code blocks), ready to paste into documents or chat apps."
              />
              <Toggle
                label="Show stderr output"
                checked={settings.showStderr ?? false}
                onChange={(v) => commit({ ...settings, showStderr: v })}
                text="Show stderr in chat"
                hint="Display stderr messages from AI processes (can be noisy)"
              />
              {registered}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
