import { describe, expect, it } from 'vitest';
import type { ClaudeQuotaWindow } from '../claude-usage.js';
import { QuotaGuard, type GuardedSession, type QuotaActs } from '../quota-guard-service.js';
import { quotaGuardOf } from '../quota-guard.js';
import { normalizeQuotaActs } from '../store.js';

const RESET = '2026-12-05T00:00:00Z';
function world() {
  const w = {
    pct: { '5h': 10, wk: 70, Fable: 97 } as Record<string, number>,
    now: Date.parse('2026-12-01T00:00:00Z'),
    disk: '{}',
    s: { sid: 's1', owner: { uid: 'u', projectId: 'p', tabType: 'claude-sdk' }, title: 'T', model: 'claude-fable-5-2', working: true, compacting: false, hasQueued: false } as GuardedSession,
    running: true, switched: [] as string[], told: [] as string[], texts: [] as string[], injected: [] as string[],
    guard: null as unknown as QuotaGuard,
    start() {
      const keys: Record<string, string> = { '5h': 'five_hour', wk: 'seven_day', Fable: 'model:Fable' };
      const usage = async (): Promise<ClaudeQuotaWindow[]> => Object.entries(w.pct).map(([short, usedPercent]) => ({ key: keys[short], short, label: short, usedPercent, resetAt: short === '5h' ? '2026-12-01T03:00:00Z' : RESET }));
      w.guard = new QuotaGuard({
        usage, config: async () => quotaGuardOf({}),
        session: () => (w.running ? { ...w.s } : null), working: () => (w.running && w.s.working ? ['s1'] : []),
        storedModel: async () => w.s.model,
        switchModel: async (_s, m) => { w.switched.push(m); w.s.model = m; return true; },
        tell: (_o, _s, _t, n) => { w.told.push(n.kind); w.texts.push(n.text); },
        inject: (_s, t) => { w.injected.push(t); },
        load: async () => normalizeQuotaActs(JSON.parse(w.disk)) as QuotaActs,
        save: async (_u, a) => { w.disk = JSON.stringify(a); },
        now: () => w.now,
      });
    },
    async pick(m: string) { w.s.model = m; await w.guard.userChose('s1'); },
  };
  w.start();
  return w;
}

describe('the quota guard, over a session', () => {
  it('switches once, then leaves the user\'s switch back alone', async () => {
    const w = world();
    await w.guard.tick(); await w.guard.tick();
    expect(w.switched).toEqual(['opus']);
    await w.pick('claude-fable-5-2'); await w.guard.tick();
    expect(w.s.model).toBe('claude-fable-5-2');
  });
  it('does not touch a session already on the fallback', async () => {
    const w = world(); w.s.model = 'claude-opus-5-5';
    await w.guard.tick(); await w.guard.tick();
    expect(w.switched).toEqual([]); expect(w.told).toEqual([]);
  });
  it('still leaves it alone after a server restart', async () => {
    const w = world();
    await w.guard.tick(); await w.pick('claude-fable-5-2');
    w.start(); await w.guard.tick();
    expect(w.switched).toEqual(['opus']);
  });
  it('still leaves it alone after another window paused the session and reset', async () => {
    const w = world();
    await w.guard.tick(); await w.pick('claude-fable-5-2');
    w.pct['5h'] = 96; await w.guard.tick();
    expect(w.told).toEqual(['switched', 'paused']); expect(w.injected).toHaveLength(1);
    w.pct['5h'] = 2; w.now = Date.parse('2026-12-01T03:00:01Z'); await w.guard.tick();
    expect(w.told).toEqual(['switched', 'paused', 'reset']);
    expect(w.switched).toEqual(['opus']); expect(w.s.model).toBe('claude-fable-5-2');
  });
  it('respects a model chosen past the threshold in a session it never touched', async () => {
    const w = world();
    const chosen = w.pick('claude-fable-5-2'); const ticked = w.guard.tick(); // a tick right behind it
    await chosen; await ticked; w.start(); await w.guard.tick();
    expect(w.switched).toEqual([]);
  });
  it('does not take a choice made below the threshold as one', async () => {
    const w = world(); w.pct.Fable = 60;
    await w.pick('claude-fable-5-2'); w.pct.Fable = 96; await w.guard.tick();
    expect(w.switched).toEqual(['opus']);
  });
  it('switches a kept model that is refused, and carries on', async () => {
    const w = world(); await w.pick('claude-fable-5-2');
    w.pct.Fable = 100; w.s.working = false; await w.guard.refused('s1', false);
    expect(w.switched).toEqual(['opus']); expect(w.injected[0]).toContain('Carry on');
  });
  it('switches again when the user went back to it and it is refused', async () => {
    const w = world(); await w.guard.tick(); await w.pick('claude-fable-5-2');
    w.s.working = false; await w.guard.refused('s1', true);
    expect(w.switched).toEqual(['opus', 'opus']); expect(w.injected).toHaveLength(1);
  });
  it('keeps the choice when the refusal was a passing one', async () => {
    const w = world(); await w.pick('claude-fable-5-2');
    await w.guard.refused('s1', false);
    expect(w.switched).toEqual([]);
  });
  it('does not write over messages the user has queued', async () => {
    const w = world(); w.s.working = false; w.s.hasQueued = true;
    await w.guard.refused('s1', true);
    expect(w.switched).toEqual(['opus']); expect(w.injected).toEqual([]);
  });
  it('says at the reset what is true of the model then, with the server restarted and the session closed', async () => {
    for (const [model, says] of [['opus', 'still on its fallback'], ['claude-fable-5-2', 'can carry on']]) {
      const w = world(); await w.guard.tick(); w.s.model = model; w.running = false;
      w.start(); w.now = Date.parse(RESET) + 1; w.pct.Fable = 0; await w.guard.tick();
      expect(w.texts.at(-1)).toContain(says); expect(JSON.parse(w.disk)).toEqual({});
    }
  });
  it('says nothing at the reset of a choice it only kept, and guards again', async () => {
    const w = world(); await w.pick('claude-fable-5-2');
    w.now = Date.parse(RESET) + 1; w.pct.Fable = 0; await w.guard.tick();
    expect(w.told).toEqual([]);
  });
  it('follows a session to its new id, and forgets a deleted one', async () => {
    const w = world(); await w.guard.tick();
    await w.guard.moved('s1', 's2'); expect(Object.keys(JSON.parse(w.disk))).toEqual(['s2']);
    await w.guard.forget('u', 's2'); expect(JSON.parse(w.disk)).toEqual({});
  });
});
