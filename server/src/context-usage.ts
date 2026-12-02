// Model: Claude Session.contextUsage — how full the live session's context
// window is, as the CLI's /context reports it. Read from the SDK control
// request getContextUsage({ detail: 'summary' }): answered from the last
// response's usage plus local estimates, so it costs no model or
// token-count calls (~30ms on a live query).

export type ContextCategory = {
  id: string;
  name: string;
  tokens: number;
  kind: 'used' | 'free' | 'buffer';
};

export type ContextSnapshot = {
  model: string;
  usedTokens: number;
  windowTokens: number;
  percent: number;
  // Where auto-compact kicks in (null when it is off or not reported).
  autoCompactAt: number | null;
  categories: ContextCategory[];
  fetchedAt: number;
  // The user's settings for this gauge (added by sdk-session from Settings).
  levels?: ContextLevels;
};

// Model: Session.contextUsage levels — the ctx gauge turns yellow at
// contextWarnPercent (default 40) and red at contextCriticalPercent (default
// 60) of the window; with auto-compact on (the default) aie-studio compacts
// after a turn that ends at the red level — no threshold of its own. Shares
// of the window, not token counts: answers get worse at about half the
// window whatever its size.
export type ContextLevels = { warn: number; critical: number; autoCompact: number | null };
export const CONTEXT_LEVEL_DEFAULTS = { warn: 40, critical: 60 } as const;

// contextCompactPercent: the single setting of the release before (red and
// compact at one share), read as the red level when that is not set.
type LevelSettings = { contextWarnPercent?: number; contextCriticalPercent?: number; contextCompactPercent?: number; autoCompact?: boolean };
const share = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n >= 10 && n <= 95 ? Math.round(n) : null;
};

export function contextLevelsOf(s: LevelSettings | null | undefined): ContextLevels {
  const critical = share(s?.contextCriticalPercent) ?? share(s?.contextCompactPercent) ?? CONTEXT_LEVEL_DEFAULTS.critical;
  // Yellow at or above red: straight to red.
  const warn = Math.min(share(s?.contextWarnPercent) ?? CONTEXT_LEVEL_DEFAULTS.warn, critical);
  return { warn, critical, autoCompact: s?.autoCompact === false ? null : critical };
}

// After a turn: compact now? Not while anything else is under way (a new
// turn, queued messages, questions, subagents), and not right after a
// compaction (the CLI's own, the user's, or ours): the reading after one
// may still be over the line, and compacting again would loop.
export function shouldAutoCompact(c: Pick<ContextSnapshot, 'percent'> | null, levels: ContextLevels, state: { busy: boolean; justCompacted: boolean }): boolean {
  if (!c || levels.autoCompact == null || state.busy || state.justCompacted) return false;
  return c.percent >= levels.autoCompact;
}

// Accepts the SDK's SDKControlGetContextUsageResponse (typed loosely: the
// CLI adds fields over time, e.g. autoCompactThreshold isn't in the .d.ts).
export function mapContextUsage(r: any, now = Date.now()): ContextSnapshot | null {
  const used = Number(r?.totalTokens);
  // rawMaxTokens is the window the percentage is measured against (the
  // model's limit, or a smaller compaction-policy window).
  const windowTokens = Number(r?.rawMaxTokens ?? r?.maxTokens);
  if (!Number.isFinite(used) || !Number.isFinite(windowTokens) || windowTokens <= 0) return null;
  const pct = Number(r?.percentage);
  const categories: ContextCategory[] = [];
  for (const c of Array.isArray(r?.categories) ? r.categories : []) {
    const tokens = Number(c?.tokens);
    // Deferred rows are out-of-window tool schemas: not part of the usage.
    if (c?.kind !== 'used' && c?.kind !== 'free' && c?.kind !== 'buffer') continue;
    if (c?.isDeferred || !Number.isFinite(tokens) || tokens <= 0) continue;
    categories.push({ id: String(c.id ?? c.name ?? ''), name: String(c.name ?? c.id ?? ''), tokens, kind: c.kind });
  }
  const auto = Number(r?.autoCompactThreshold);
  return {
    model: String(r?.model ?? ''),
    usedTokens: used,
    windowTokens,
    percent: Number.isFinite(pct) ? pct : Math.round((used / windowTokens) * 100),
    autoCompactAt: r?.isAutoCompactEnabled !== false && Number.isFinite(auto) && auto > 0 ? auto : null,
    categories,
    fetchedAt: now,
  };
}

// A turn can run for many minutes and compact part-way through, so the
// reading taken when the last turn ended goes stale. Says whether an SDK
// message moves it: 'now' when the conversation was just compacted, 'soon'
// (the caller throttles) when the main conversation got a model reply.
export const MID_TURN_REFRESH_MS = 15_000;

export function contextRefreshFor(m: any): 'now' | 'soon' | null {
  if (m?.type === 'system' && m?.subtype === 'compact_boundary') return 'now';
  if (m?.type === 'assistant' && !m.parent_tool_use_id) return 'soon';
  return null;
}
