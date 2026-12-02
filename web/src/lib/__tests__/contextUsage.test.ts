import { describe, it, expect } from 'vitest';
import { shortTokens, contextTitle, contextLevelOf, contextAdvice } from '../../components/ContextUsage';

describe('context usage formatting', () => {
  it('shortens token counts', () => {
    expect([1_000_000, 200_000, 37_490, 15_000, 999].map(shortTokens)).toEqual(['1M', '200k', '37.5k', '15k', '999']);
  });
  it('hover text shows window, used, free and auto-compact point', () => {
    const t = contextTitle({ model: 'claude-opus-5-5', usedTokens: 37490, windowTokens: 1_000_000, percent: 4, autoCompactAt: 967000, categories: [], fetchedAt: 0 });
    expect(t).toContain('Context: 37,490 / 1,000,000 tokens (4%)');
    expect(t).toContain('Window: 1M · claude-opus-5-5');
    expect(t).toContain('Free: 962,510 tokens');
    expect(t).toContain('Auto-compact at 967,000 tokens');
  });
  it('colours by share of the window: yellow from 50%, red from 60% by default', () => {
    const at = (percent: number, autoCompactAt: number | null = 967_000) => contextLevelOf({ percent, usedTokens: percent * 10_000, autoCompactAt });
    expect([0, 49, 50, 59, 60, 95].map((p) => at(p))).toEqual(['ok', 'ok', 'low', 'low', 'critical', 'critical']);
    expect(at(55, null)).toBe('low');
  });
  it('uses the levels sent with the reading', () => {
    const levels = { warn: 70, critical: 80, autoCompact: 80 };
    const at = (percent: number) => contextLevelOf({ percent, usedTokens: percent * 10_000, autoCompactAt: 967_000, levels });
    expect([69, 70, 79, 80].map(at)).toEqual(['ok', 'low', 'low', 'critical']);
  });
  it('turns red early when the CLI auto-compact is close', () => {
    // 200k window compacting at 100k: 92k used is 46% of the window but 92% of the way to compaction.
    expect(contextLevelOf({ percent: 46, usedTokens: 92_000, autoCompactAt: 100_000 })).toBe('critical');
    expect(contextLevelOf({ percent: 40, usedTokens: 80_000, autoCompactAt: 100_000 })).toBe('ok');
  });
  it('advice says whether aie-studio will compact', () => {
    const base = { usedTokens: 0, autoCompactAt: 967_000 };
    expect(contextAdvice({ ...base, percent: 40 })).toBeNull();
    expect(contextAdvice({ ...base, percent: 55 })).toContain('after a turn at 60%');
    expect(contextAdvice({ ...base, percent: 65 })).toContain('when this turn ends');
    const off = { warn: 50, critical: 60, autoCompact: null };
    expect(contextAdvice({ ...base, percent: 55, levels: off })).toContain('compact before 60%');
    expect(contextAdvice({ ...base, percent: 65, levels: off })).toContain('auto-compact is off');
    const t = contextTitle({ model: 'm', usedTokens: 570_000, windowTokens: 1_000_000, percent: 57, autoCompactAt: 967000, categories: [], fetchedAt: 0 });
    expect(t).toContain('aie-studio compacts it after a turn at 60%');
  });
});
