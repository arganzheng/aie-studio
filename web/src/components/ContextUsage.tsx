import { useEffect, useState } from 'react';

// Context window gauge for a Claude (SDK) tab: `ctx 4%` in the status bar,
// hover for window size / tokens used, click for the /context-style card.
// The server pushes a fresh reading after every turn, compaction and model
// switch, and every few seconds while Claude works; Refresh asks for one now.

export type ContextCategory = { id: string; name: string; tokens: number; kind: 'used' | 'free' | 'buffer' };
export type ContextSnapshot = {
  model: string;
  usedTokens: number;
  windowTokens: number;
  percent: number;
  autoCompactAt: number | null;
  categories: ContextCategory[];
  fetchedAt: number;
  levels?: ContextLevels;
};

const fmt = (n: number) => n.toLocaleString('en-US');

// Colour of the gauge: the user's yellow / red levels (Settings → Context
// window, sent with each reading). Red means time to compact, which
// aie-studio does after the turn when auto-compact is on. Not the plan-quota
// levels (70% / 90%): answers get worse well before the window is full. Red
// also comes early when the CLI's own auto-compact is set to kick in sooner
// (within 90% of that point).
export type ContextLevels = { warn: number; critical: number; autoCompact: number | null };
export const CONTEXT_LEVEL_DEFAULTS: ContextLevels = { warn: 40, critical: 60, autoCompact: 60 };
export type ContextLevel = 'ok' | 'low' | 'critical';

export function contextLevelOf(c: Pick<ContextSnapshot, 'percent' | 'usedTokens' | 'autoCompactAt' | 'levels'>): ContextLevel {
  const { warn, critical } = c.levels ?? CONTEXT_LEVEL_DEFAULTS;
  if (c.percent >= critical) return 'critical';
  if (c.autoCompactAt && c.usedTokens >= c.autoCompactAt * 0.9) return 'critical';
  return c.percent >= warn ? 'low' : 'ok';
}

// One line of advice for the hover card and the dialog (null while fine).
export function contextAdvice(c: Pick<ContextSnapshot, 'percent' | 'usedTokens' | 'autoCompactAt' | 'levels'>): string | null {
  const level = contextLevelOf(c);
  if (level === 'ok') return null;
  const { critical, autoCompact } = c.levels ?? CONTEXT_LEVEL_DEFAULTS;
  if (autoCompact != null) return c.percent >= autoCompact ? 'Context is long: aie-studio compacts it when this turn ends' : `Context is getting long: aie-studio compacts it after a turn at ${autoCompact}%`;
  return level === 'critical' ? 'Context is long: time to compact (auto-compact is off)' : `Context is getting long: compact before ${critical}%`;
}

// 1000000 → "1M", 200000 → "200k", 37490 → "37.5k".
export function shortTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(n >= 100_000 || n % 1000 === 0 ? 0 : 1)}k`;
  return String(n);
}

export function contextTitle(c: ContextSnapshot): string {
  const lines = [
    `Context: ${fmt(c.usedTokens)} / ${fmt(c.windowTokens)} tokens (${c.percent}%)`,
    `Window: ${shortTokens(c.windowTokens)} · ${c.model}`,
    `Free: ${fmt(Math.max(0, c.windowTokens - c.usedTokens))} tokens`,
  ];
  if (c.autoCompactAt) lines.push(`Auto-compact at ${fmt(c.autoCompactAt)} tokens`);
  const advice = contextAdvice(c);
  if (advice) lines.push(advice);
  lines.push('Click for the breakdown');
  return lines.join('\n');
}

// Compacting from the card: on a phone, typing `/compact` is the slow way.
// The CLI compacts only between turns, so while Claude works there are two
// ways: once this turn ends (queued), or stop it now, compact, and have it
// carry on. `blocked` says why it can't run at all (compacting, not
// connected).
export type CompactWhen = 'now' | 'queue' | 'interrupt';
export type CompactAction = { run: (when: CompactWhen) => void; working: boolean; blocked?: string | null };

// How long Refresh waits for a new reading before giving the button back
// (no live query to ask: the session is not connected).
const REFRESH_WAIT_MS = 5000;

function ContextDialog({ c, onClose, compact, onRefresh }: { c: ContextSnapshot; onClose: () => void; compact?: CompactAction; onRefresh?: () => void }) {
  // The reading that was showing when Refresh was pressed; a newer one
  // (fetchedAt moved) means the answer has arrived.
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const refreshing = askedAt != null && askedAt === c.fetchedAt;
  useEffect(() => {
    if (!refreshing) return;
    const t = window.setTimeout(() => setAskedAt(null), REFRESH_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [refreshing]);
  const level = contextLevelOf(c);
  const used = c.categories.filter((x) => x.kind === 'used');
  const rest = c.categories.filter((x) => x.kind !== 'used');
  const row = (x: ContextCategory) => (
    <tr key={x.id} className={`context-row context-${x.kind}`}>
      <td>{x.name}</td>
      <td className="context-num">{fmt(x.tokens)}</td>
      <td className="context-num">{((x.tokens / c.windowTokens) * 100).toFixed(1)}%</td>
    </tr>
  );
  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span>Context window</span>
          {onRefresh && (
            <button
              className="settings-signout devin-usage-refresh"
              onClick={() => { setAskedAt(c.fetchedAt); onRefresh(); }}
              disabled={refreshing}
            >{refreshing ? 'Refreshing…' : 'Refresh'}</button>
          )}
          <button className="settings-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="settings-body">
          <div className="settings-section">
            <ContextFacts c={c} />
            <ContextAdvice c={c} />
            <div className="devin-quota">
              <div className="devin-quota-head">
                <span>{shortTokens(c.usedTokens)} / {shortTokens(c.windowTokens)}</span>
                <span className="devin-quota-pct" data-level={level}>{c.percent}% used</span>
              </div>
              <div className="devin-quota-track">
                <div className="devin-quota-fill" data-level={level} style={{ width: `${Math.min(100, c.percent)}%` }} />
              </div>
            </div>
            {c.categories.length > 0 && (
              <table className="context-table">
                <tbody>{used.map(row)}{rest.map(row)}</tbody>
              </table>
            )}
            <div className="settings-option-hint">
              Updated {new Date(c.fetchedAt).toLocaleTimeString()} · same data as the CLI's <code className="settings-mono">/context</code>
            </div>
            {compact && (
              <div className="context-compact">
                {compact.working && !compact.blocked ? (
                  <>
                    <button type="button" className="context-compact-btn" onClick={() => { compact.run('queue'); onClose(); }}>Compact after this turn</button>
                    <button type="button" className="context-compact-btn secondary" onClick={() => { compact.run('interrupt'); onClose(); }}>Stop, compact, carry on</button>
                    <span className="settings-option-hint">
                      Claude is working. Compact once this turn ends (queued above the input), or stop it now — a running command is stopped too — compact, and let it carry on.
                    </span>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="context-compact-btn"
                      disabled={!!compact.blocked}
                      onClick={() => { compact.run('now'); onClose(); }}
                    >Compact now</button>
                    <span className="settings-option-hint">
                      {compact.blocked ?? <>Summarizes the conversation to free up context · same as <code className="settings-mono">/compact</code></>}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ContextAdvice({ c }: { c: ContextSnapshot }) {
  const level = contextLevelOf(c);
  const advice = contextAdvice(c);
  return advice ? <span className="context-advice" data-level={level}>{advice}</span> : null;
}

// The hover card: same facts as the tooltip text, laid out as a table.
function ContextFacts({ c }: { c: ContextSnapshot }) {
  return (
    <dl className="context-facts">
      <dt>Model</dt><dd><code className="settings-mono">{c.model}</code></dd>
      <dt>Window</dt><dd>{fmt(c.windowTokens)} tokens ({shortTokens(c.windowTokens)})</dd>
      <dt>Used</dt><dd>{fmt(c.usedTokens)} tokens ({c.percent}%)</dd>
      <dt>Free</dt><dd>{fmt(Math.max(0, c.windowTokens - c.usedTokens))} tokens</dd>
      {c.levels && <><dt>Yellow / red</dt><dd>{c.levels.warn}% / {c.levels.critical}% ({fmt(Math.round(c.windowTokens * c.levels.critical / 100))} tokens)</dd></>}
      {c.levels && <><dt>Auto-compact</dt><dd>{c.levels.autoCompact != null ? `at red, after the turn` : 'off'}</dd></>}
      {c.autoCompactAt != null && <><dt>CLI compacts</dt><dd>at {fmt(c.autoCompactAt)} tokens</dd></>}
    </dl>
  );
}

export function ContextBadge({ context, compact, onRefresh }: { context: ContextSnapshot | null; compact?: CompactAction; onRefresh?: () => void }) {
  const [open, setOpen] = useState(false);
  if (!context) {
    return <span className="context-badge pending" title="Context usage shows after the session starts">ctx …</span>;
  }
  return (
    <div className="context-badge-wrap">
      <button
        className="context-badge"
        type="button"
        data-level={contextLevelOf(context)}
        aria-label={contextTitle(context)}
        onClick={() => setOpen(true)}
      >ctx {context.percent}%</button>
      {/* The dialog sits inside this wrap, so hovering it would show the
          tooltip on top of it: no tooltip while the dialog is open. */}
      {!open && (
        <span className="context-pop" role="tooltip">
          <ContextFacts c={context} />
          <ContextAdvice c={context} />
          <span className="context-pop-hint">Click for the breakdown</span>
        </span>
      )}
      {open && <ContextDialog c={context} compact={compact} onRefresh={onRefresh} onClose={() => setOpen(false)} />}
    </div>
  );
}
