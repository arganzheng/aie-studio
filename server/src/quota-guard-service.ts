import type { ClaudeQuotaWindow } from './claude-usage.js';
import { CONTINUE_AFTER_SWITCH, decideQuota, hasReset, modelWindowOf, pauseNotice, pausePrompt, resetNotice, switchNotice, type QuotaGuardConfig } from './quota-guard.js';
import type { SessionOwner } from './notify.js';
import type { GuardNote } from './session-models.js';

// Model: server.QuotaGuard — the half that acts. sdk-session.ts gives it the
// live sessions; what it did is kept on disk (one act per session and window).

// 'kept': the user chose this model with its window already past the
// threshold; the guard stays out of it until the window resets.
export type QuotaAct = {
  action: 'switched' | 'paused' | 'kept';
  windowKey: string; label: string; usedPercent: number; resetAt: string | null;
  from: string | null; // the model before a switch
  owner: SessionOwner; title: string | null;
};
export type QuotaActs = Record<string, Record<string, QuotaAct>>; // session id → window key → act

export type GuardedSession = {
  sid: string; owner: SessionOwner; title: string | null; model: string | null;
  working: boolean; compacting: boolean; hasQueued: boolean;
};
export type GuardDeps = {
  usage(refresh: boolean): Promise<ClaudeQuotaWindow[] | null>;
  config(uid: string): Promise<QuotaGuardConfig>;
  session(sid: string): GuardedSession | null; // null = not running
  working(): string[];
  // The model a session that is not running would resume with (null = unknown).
  storedModel(uid: string, sid: string): Promise<string | null>;
  switchModel(sid: string, model: string): Promise<boolean>;
  tell(owner: SessionOwner, sid: string, title: string | null, n: Omit<GuardNote, 'id'>): void | Promise<void>;
  inject(sid: string, text: string): void;
  load(): Promise<QuotaActs>;
  save(uid: string, acts: QuotaActs): Promise<void>;
  now(): number;
};

// A refusal that may have been a passing one only overrides the user's choice
// when the window really is used up.
const USED_UP = 99;

export class QuotaGuard {
  private acts = new Map<string, Map<string, QuotaAct>>();
  private loading: Promise<void> | null = null;
  // One decision at a time, so a tick cannot overtake a choice being recorded.
  private chain: Promise<unknown> = Promise.resolve();
  private ticking = false;
  constructor(private d: GuardDeps) {}

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      await (this.loading ??= this.d.load().then((all) => {
        for (const [sid, m] of Object.entries(all)) this.acts.set(sid, new Map(Object.entries(m)));
      }).catch((e) => { this.loading = null; throw e; }));
      return fn();
    });
    this.chain = next.catch(() => {});
    return next;
  }
  private async save(uid: string) {
    const mine: QuotaActs = {};
    for (const [sid, m] of this.acts) for (const [k, a] of m) if (a.owner.uid === uid) (mine[sid] ??= {})[k] = a;
    await this.d.save(uid, mine).catch((e) => console.error('[quota-guard] save failed:', e));
  }
  private async put(s: GuardedSession, w: ClaudeQuotaWindow, action: QuotaAct['action'], from: string | null) {
    let m = this.acts.get(s.sid);
    if (!m) this.acts.set(s.sid, (m = new Map()));
    m.set(w.key, { action, windowKey: w.key, label: w.label, usedPercent: w.usedPercent, resetAt: w.resetAt, from, owner: s.owner, title: s.title });
    await this.save(s.owner.uid);
  }

  // The user chose the session's model by hand.
  userChose(sid: string): Promise<void> {
    return this.run(async () => {
      const windows = await this.d.usage(false);
      const s = this.d.session(sid);
      if (!windows || !s?.model) return;
      const cfg = await this.d.config(s.owner.uid);
      const w = modelWindowOf(s.model, windows);
      if (w && w.usedPercent >= cfg.threshold && !this.acts.get(sid)?.has(w.key)) await this.put(s, w, 'kept', null);
    });
  }

  private async guard(sid: string, windows: ClaudeQuotaWindow[], refused: { certain: boolean } | null): Promise<'switched' | 'paused' | null> {
    const before = this.d.session(sid);
    if (!before) return null;
    const cfg = await this.d.config(before.owner.uid);
    const s = this.d.session(sid);
    if (!s) return null;
    const dec = decideQuota(s.model, windows, cfg);
    if (dec.kind === 'none') return null;
    const done = this.acts.get(sid)?.get(dec.window.key);
    if (done) {
      // The model ran out under the user's own choice: the work comes first.
      if (!refused || done.action === 'paused' || !(refused.certain || dec.window.usedPercent >= USED_UP)) return null;
    }
    const at = this.d.now();
    if (dec.kind === 'switch') {
      // A switch asked for during a compaction is only answered after it: next tick.
      if (s.compacting) return null;
      // Recorded before the attempt: a switch claude refuses is not tried again every minute.
      await this.put(s, dec.window, 'switched', s.model);
      if (!(await this.d.switchModel(sid, dec.to))) return null;
      await this.d.tell(s.owner, sid, s.title, { at, kind: 'switched', to: dec.to, text: switchNotice(s.model ?? 'the current model', dec.to, dec.window) });
      return 'switched';
    }
    await this.put(s, dec.window, 'paused', null);
    await this.d.tell(s.owner, sid, s.title, { at, kind: 'paused', text: pauseNotice(dec.window) });
    // A refused turn has ended already; a running one is asked to wrap up.
    if (!refused && this.d.session(sid)?.working) this.d.inject(sid, pausePrompt(dec.window));
    return 'paused';
  }

  // A request was refused for the plan limit and the turn has ended.
  refused(sid: string, certain: boolean): Promise<void> {
    return this.run(async () => {
      const windows = await this.d.usage(true);
      if (!windows) return;
      const did = await this.guard(sid, windows, { certain });
      const s = this.d.session(sid);
      if (did === 'switched' && s && !s.working && !s.hasQueued) this.d.inject(sid, CONTINUE_AFTER_SWITCH);
    });
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.run(async () => {
        const now = this.d.now();
        const working = this.d.working();
        // With nothing working, the quota is only read once a reset is due.
        const due = [...this.acts.values()].some((m) => [...m.values()].some((a) => a.resetAt !== null && now >= Date.parse(a.resetAt)));
        if (working.length === 0 && !due) return;
        const windows = await this.d.usage(false);
        if (!windows) return;
        for (const [sid, m] of [...this.acts]) for (const [key, a] of [...m]) {
          const w = windows.find((x) => x.key === key) ?? null;
          if (!hasReset(a, w, now)) continue;
          m.delete(key);
          if (m.size === 0) this.acts.delete(sid);
          await this.save(a.owner.uid);
          if (a.action === 'kept') continue; // nothing had been done that the user need hear about
          const s = this.d.session(sid);
          const model = s ? s.model : await this.d.storedModel(a.owner.uid, sid);
          // Already back on the model by hand: nothing to switch back.
          const back = a.action === 'switched' && model !== null && a.from !== null && modelWindowOf(model, [w ?? { key, label: a.label, short: '', usedPercent: 0, resetAt: null }]) !== null;
          await this.d.tell(a.owner, sid, s?.title ?? a.title, { at: now, kind: 'reset', text: resetNotice(a.label, back ? 'paused' : a.action, a.from) });
        }
        for (const sid of working) {
          try { await this.guard(sid, windows, null); } catch { /* one session's trouble is not the others' */ }
        }
      });
    } catch { /* the quota could not be read: try again next tick */ } finally { this.ticking = false; }
  }

  moved(oldId: string, newId: string): Promise<void> {
    return this.run(async () => {
      const m = this.acts.get(oldId);
      if (!m) return;
      this.acts.delete(oldId); this.acts.set(newId, m);
      for (const a of m.values()) { await this.save(a.owner.uid); break; }
    });
  }
  forget(uid: string, sid: string): Promise<void> {
    return this.run(async () => { if (this.acts.delete(sid)) await this.save(uid); });
  }
}
