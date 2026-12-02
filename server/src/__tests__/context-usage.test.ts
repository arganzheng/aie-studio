import { describe, it, expect } from 'vitest';
import { contextLevelsOf, contextRefreshFor, mapContextUsage, shouldAutoCompact } from '../context-usage.js';

// Trimmed from a real getContextUsage({ detail: 'summary' }) answer on a
// fresh query (1M-window model).
const SAMPLE = {
  categories: [
    { id: 'system_prompt', name: 'System prompt', tokens: 141, color: 'promptBorder', kind: 'used' },
    { id: 'system_tools', name: 'System tools', tokens: 12839, color: 'inactive', kind: 'used' },
    { id: 'system_tools_deferred', name: 'System tools (deferred)', tokens: 22788, color: 'inactive', isDeferred: true, kind: 'deferred' },
    { id: 'skills', name: 'Skills', tokens: 2281, color: 'warning', kind: 'used' },
    { id: 'messages', name: 'Messages', tokens: 0, color: 'purple', kind: 'used' },
    { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33000, color: 'inactive', kind: 'buffer' },
    { id: 'free_space', name: 'Free space', tokens: 951739, color: 'promptBorder', kind: 'free' },
  ],
  totalTokens: 15261,
  maxTokens: 1000000,
  rawMaxTokens: 1000000,
  percentage: 2,
  model: 'claude-opus-5-5',
  autoCompactThreshold: 967000,
  isAutoCompactEnabled: true,
  gridRows: [],
};

describe('mapContextUsage', () => {
  it('keeps window, usage and in-window categories; drops deferred and empty rows', () => {
    const c = mapContextUsage(SAMPLE, 42);
    expect(c).toMatchObject({ model: 'claude-opus-5-5', usedTokens: 15261, windowTokens: 1000000, percent: 2, autoCompactAt: 967000, fetchedAt: 42 });
    expect(c!.categories.map((x) => [x.id, x.kind])).toEqual([
      ['system_prompt', 'used'], ['system_tools', 'used'], ['skills', 'used'],
      ['autocompact_buffer', 'buffer'], ['free_space', 'free'],
    ]);
  });

  it('computes the percentage when missing and hides auto-compact when disabled', () => {
    const c = mapContextUsage({ ...SAMPLE, percentage: undefined, isAutoCompactEnabled: false, totalTokens: 50000, rawMaxTokens: 200000 });
    expect(c!.percent).toBe(25);
    expect(c!.autoCompactAt).toBeNull();
  });

  it('returns null without a usable window', () => {
    expect(mapContextUsage({ totalTokens: 10 })).toBeNull();
    expect(mapContextUsage(null)).toBeNull();
  });
});

describe('contextRefreshFor', () => {
  it('re-reads at once after a compaction', () => {
    expect(contextRefreshFor({ type: 'system', subtype: 'compact_boundary' })).toBe('now');
  });

  it('re-reads (throttled) on a reply in the main conversation, not a subagent\'s', () => {
    expect(contextRefreshFor({ type: 'assistant', parent_tool_use_id: null })).toBe('soon');
    expect(contextRefreshFor({ type: 'assistant', parent_tool_use_id: 'toolu_1' })).toBeNull();
  });

  it('ignores everything else', () => {
    expect(contextRefreshFor({ type: 'system', subtype: 'status', status: 'compacting' })).toBeNull();
    expect(contextRefreshFor({ type: 'user' })).toBeNull();
    expect(contextRefreshFor(null)).toBeNull();
  });
});

describe('contextLevelsOf', () => {
  it('defaults to yellow 40, red 60, compacting at red', () => {
    expect(contextLevelsOf(null)).toEqual({ warn: 40, critical: 60, autoCompact: 60 });
    expect(contextLevelsOf({})).toEqual({ warn: 40, critical: 60, autoCompact: 60 });
  });
  it('auto-compact follows red; off keeps the colours', () => {
    expect(contextLevelsOf({ contextWarnPercent: 40, contextCriticalPercent: 80 })).toEqual({ warn: 40, critical: 80, autoCompact: 80 });
    expect(contextLevelsOf({ contextCriticalPercent: 70, autoCompact: false })).toEqual({ warn: 40, critical: 70, autoCompact: null });
  });
  it('reads the earlier single setting as red, and never puts yellow above red', () => {
    expect(contextLevelsOf({ contextCompactPercent: 80 })).toEqual({ warn: 40, critical: 80, autoCompact: 80 });
    expect(contextLevelsOf({ contextCompactPercent: 80, contextCriticalPercent: 70 })).toMatchObject({ critical: 70 });
    expect(contextLevelsOf({ contextWarnPercent: 80, contextCriticalPercent: 60 })).toMatchObject({ warn: 60, critical: 60 });
    expect(contextLevelsOf({ contextWarnPercent: 0, contextCriticalPercent: 500 } as any)).toEqual({ warn: 40, critical: 60, autoCompact: 60 });
  });
});

describe('shouldAutoCompact', () => {
  const levels = { warn: 50, critical: 60, autoCompact: 60 };
  const idle = { busy: false, justCompacted: false };
  it('compacts at or over the share, after a quiet turn end', () => {
    expect(shouldAutoCompact({ percent: 59 }, levels, idle)).toBe(false);
    expect(shouldAutoCompact({ percent: 60 }, levels, idle)).toBe(true);
    expect(shouldAutoCompact({ percent: 85 }, levels, idle)).toBe(true);
  });
  it('not when off, busy, just compacted, or without a reading', () => {
    expect(shouldAutoCompact({ percent: 90 }, { ...levels, autoCompact: null }, idle)).toBe(false);
    expect(shouldAutoCompact({ percent: 90 }, levels, { busy: true, justCompacted: false })).toBe(false);
    expect(shouldAutoCompact({ percent: 90 }, levels, { busy: false, justCompacted: true })).toBe(false);
    expect(shouldAutoCompact(null, levels, idle)).toBe(false);
  });
});
