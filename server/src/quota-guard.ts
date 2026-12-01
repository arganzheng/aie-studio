import type { ClaudeQuotaWindow } from './claude-usage.js';
import type { Settings } from './store.js';

// Model: server.QuotaGuard — keeps a working Claude (SDK) session from running
// into a plan limit. This file is the pure half: what to do for one session,
// given the account's quota windows. sdk-session.ts runs the loop and acts.
//
//  - The window of the session's own model (e.g. "Weekly · Fable") is nearly
//    used up while the shared ones (5-hour, weekly) have room: switch the
//    session to the fallback model; the work goes on.
//  - A shared window is nearly used up, or the fallback's own window is too:
//    no model helps. The agent is told to write down where it is and stop;
//    the user is told when the window resets.

export const QUOTA_GUARD_DEFAULT_THRESHOLD = 95;
export const QUOTA_GUARD_DEFAULT_FALLBACK = 'opus';

export type QuotaGuardConfig = { on: boolean; threshold: number; fallback: string };

// Settings.quotaGuard*: absent = on, 95 %, the latest Opus.
export function quotaGuardOf(s: Pick<Settings, 'quotaGuard' | 'quotaGuardThreshold' | 'quotaGuardFallback'> | null | undefined): QuotaGuardConfig {
  const t = Number(s?.quotaGuardThreshold);
  return {
    on: s?.quotaGuard !== false,
    threshold: Number.isFinite(t) && t >= 50 && t <= 99 ? Math.round(t) : QUOTA_GUARD_DEFAULT_THRESHOLD,
    fallback: (typeof s?.quotaGuardFallback === 'string' && s.quotaGuardFallback.trim()) || QUOTA_GUARD_DEFAULT_FALLBACK,
  };
}

const SHARED_KEYS = new Set(['five_hour', 'seven_day']);

// The family a model-scoped window counts ('opus', 'fable', …); null for a
// shared window.
function familyOfWindow(w: ClaudeQuotaWindow): string | null {
  if (w.key === 'seven_day_opus') return 'opus';
  if (w.key === 'seven_day_sonnet') return 'sonnet';
  if (w.key.startsWith('model:')) return w.key.slice('model:'.length).trim().split(/\s+/)[0]?.toLowerCase() || null;
  return null;
}

// The window that counts `model` alone (an id like claude-fable-5-2, or an
// alias like opus); null when the plan has none for it.
export function modelWindowOf(model: string, windows: readonly ClaudeQuotaWindow[]): ClaudeQuotaWindow | null {
  const id = model.toLowerCase();
  for (const w of windows) {
    const family = familyOfWindow(w);
    if (family && id.includes(family)) return w;
  }
  return null;
}

function fullest(windows: readonly ClaudeQuotaWindow[]): ClaudeQuotaWindow | null {
  let top: ClaudeQuotaWindow | null = null;
  for (const w of windows) if (!top || w.usedPercent > top.usedPercent) top = w;
  return top;
}

export type QuotaDecision =
  | { kind: 'none' }
  // The model's own window is nearly full: run `to` instead.
  | { kind: 'switch'; to: string; window: ClaudeQuotaWindow }
  // No model helps until `window` resets.
  | { kind: 'pause'; window: ClaudeQuotaWindow };

// What to do for a session running `model`.
export function decideQuota(model: string | null, windows: readonly ClaudeQuotaWindow[], cfg: QuotaGuardConfig): QuotaDecision {
  const limit = cfg.threshold;
  if (!cfg.on || !model) return { kind: 'none' };
  const shared = fullest(windows.filter((w) => SHARED_KEYS.has(w.key) && w.usedPercent >= limit));
  if (shared) return { kind: 'pause', window: shared };
  const own = modelWindowOf(model, windows);
  if (!own || own.usedPercent < limit) return { kind: 'none' };
  const fallbackWindow = modelWindowOf(cfg.fallback, windows);
  // The fallback is counted by the same window, or its own is nearly full too.
  if (fallbackWindow && (fallbackWindow.key === own.key || fallbackWindow.usedPercent >= limit)) return { kind: 'pause', window: own };
  return { kind: 'switch', to: cfg.fallback, window: own };
}

// A window the guard acted on has started over: its reset time has passed,
// or it reads clearly below what it read then.
export function hasReset(then: { usedPercent: number; resetAt: string | null }, now: ClaudeQuotaWindow | null, at: number): boolean {
  if (then.resetAt) {
    const t = new Date(then.resetAt).getTime();
    if (Number.isFinite(t) && at >= t) return true;
  }
  return now !== null && now.usedPercent < then.usedPercent - 20;
}

function resetText(w: { resetAt: string | null }): string {
  if (!w.resetAt) return '';
  const d = new Date(w.resetAt);
  return Number.isFinite(d.getTime()) ? ` It resets at ${d.toISOString().replace('T', ' ').slice(0, 16)} UTC.` : '';
}

// One line for the chat, the inbox and the push notification.
export function switchNotice(from: string, to: string, w: ClaudeQuotaWindow): string {
  return `${w.label} quota is ${Math.round(w.usedPercent)}% used: switched from ${from} to ${to} so the work can go on.${resetText(w)}`;
}
export function pauseNotice(w: ClaudeQuotaWindow): string {
  return `${w.label} quota is ${Math.round(w.usedPercent)}% used and no other model helps: asked the agent to save its progress and stop.${resetText(w)}`;
}
export function resetNotice(label: string, action: 'switched' | 'paused', from: string | null): string {
  return action === 'switched'
    ? `${label} quota has reset. This session is still on its fallback model${from ? `; switch back to ${from} when you like` : ''}.`
    : `${label} quota has reset. This session can carry on.`;
}

// What the agent is told when no model helps: wrap up, don't start more.
export function pausePrompt(w: ClaudeQuotaWindow): string {
  return [
    `[Quota guard] The ${w.label} plan quota is ${Math.round(w.usedPercent)}% used and will run out soon; switching model does not help.${resetText(w)}`,
    'Do not start new work. Finish only the step you are in the middle of if stopping now would leave things broken, then stop and reply with a short handoff: what is done, what is in progress (branches, worktrees, files, running processes), and the exact next steps. The user will tell you when to carry on.',
  ].join('\n');
}

// A request was refused for the plan limit, the session has been moved to
// another model: pick the work up again.
export const CONTINUE_AFTER_SWITCH = '[Quota guard] The previous model ran out of plan quota, so this session now runs a different model. Carry on from where the work stopped.';
