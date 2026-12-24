import { randomUUID } from 'node:crypto';
import { getSessionModels, putSessionModels, type SessionModels } from './store.js';

// Model: Session.model — the model a Claude (SDK) session was last switched
// to, by whom and when. claude itself only restores the model of the last
// *reply*: a switch made after it would be lost with the process.
// Also what the quota guard told the user in that session (model:
// server.QuotaGuard), so the chat still says so after a reload.

export type ModelChoice = { model: string; by: 'user' | 'guard'; at: number };
export type GuardNote = { id: string; at: number; kind: 'switched' | 'paused' | 'reset' | 'compacted'; text: string; to?: string };
export type SessionModelRecord = { choice?: ModelChoice; notes?: GuardNote[] };
const MAX_NOTES = 20;

const chains = new Map<string, Promise<unknown>>();
function edit(uid: string, fn: (all: SessionModels) => void): Promise<void> {
  const next = (chains.get(uid) ?? Promise.resolve()).then(async () => {
    const all = await getSessionModels(uid);
    fn(all);
    await putSessionModels(uid, all);
  }).catch((e) => console.error('[session-models] save failed:', e));
  chains.set(uid, next);
  return next;
}

export async function sessionModelOf(uid: string, sid: string): Promise<SessionModelRecord> {
  await chains.get(uid);
  return (await getSessionModels(uid))[sid] ?? {};
}
export function rememberChoice(uid: string, sid: string, choice: ModelChoice): Promise<void> {
  return edit(uid, (all) => { all[sid] = { ...all[sid], choice }; });
}
export function rememberNote(uid: string, sid: string, n: Omit<GuardNote, 'id'>): Promise<void> {
  return edit(uid, (all) => { all[sid] = { ...all[sid], notes: [...(all[sid]?.notes ?? []), { id: randomUUID(), ...n }].slice(-MAX_NOTES) }; });
}
// claude gave the session a new id.
export function moveSessionModel(uid: string, oldId: string, newId: string): Promise<void> {
  return edit(uid, (all) => { if (all[oldId]) { all[newId] = { ...all[oldId], ...all[newId] }; delete all[oldId]; } });
}
export function forgetSessionModel(uid: string, sid: string): Promise<void> {
  return edit(uid, (all) => { delete all[sid]; });
}

const family = (m: string) => /opus|sonnet|haiku|fable/.exec(m.toLowerCase())?.[0] ?? m;

// The model to resume with; '' = let claude restore the one that replied last.
// A reply made after the choice by a model of another family means the session
// was switched somewhere else since (a terminal, the classic bridge).
export function modelToResume(choice: ModelChoice | undefined, messages: readonly any[]): string {
  if (!choice) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const model = m?.type === 'assistant' ? m.message?.model : undefined;
    if (typeof model !== 'string' || model.startsWith('<')) continue;
    const at = Date.parse(m.timestamp ?? '');
    // The reply under way when the switch was made may still come from the old model.
    return Number.isFinite(at) && at > choice.at + 60_000 && /opus|sonnet|haiku|fable/.test(choice.model)
      && !choice.model.startsWith('opusplan') && family(model) !== family(choice.model) ? '' : choice.model;
  }
  return choice.model;
}

// "/model x", typed as a message, and claude's answer that it did switch.
export function typedModel(text: string): string | null {
  return /^\/model\s+(\S+)\s*$/.exec(text.trim())?.[1] ?? null;
}
export const saysModelSet = (text: unknown) => typeof text === 'string' && /^Set model to\b/.test(text.trim());

const textOf = (m: any): string => {
  const c = m?.message?.content;
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('') : '';
};
// The records claude writes for a switch (caveat, command, output).
export const isModelOutput = (text: string) => /^\s*<local-command-stdout>Set model to\b/.test(text);
const NEAR_MS = 5000;

// A page of the transcript with the guard's notes where they happened. claude
// writes the record of a switch when the turn *ends*, looking like the user's
// own "/model x": for a switch the guard made, that record is left out.
// `until`: time of the first record after the page (null = the last page).
// A note older than the page's first record belongs to an earlier page, or to
// the conversation before the last compaction, which is not in the transcript
// any more: left out, or every old note would pile up at the top of the chat.
export function withGuardNotes<T extends { type: string; message?: any; timestamp?: unknown }>(events: readonly T[], notes: readonly GuardNote[], page: { until: number | null }): Array<T | (GuardNote & { type: 'quota_notice' })> {
  if (notes.length === 0) return [...events];
  const at = (e: { timestamp?: unknown }) => Date.parse(String(e.timestamp ?? ''));
  const gone = new Set<T>();
  events.forEach((e, i) => {
    const args = /<command-name>\/model<\/command-name>[\s\S]*<command-args>([^<]*)<\/command-args>/.exec(e.type === 'user' ? textOf(e) : '')?.[1];
    if (args === undefined || !notes.some((n) => n.kind === 'switched' && n.to === args.trim() && Math.abs(at(e) - n.at) < NEAR_MS)) return;
    gone.add(e);
    if (events[i - 1] && textOf(events[i - 1]).startsWith('<local-command-caveat>')) gone.add(events[i - 1]);
    if (events[i + 1] && isModelOutput(textOf(events[i + 1]))) gone.add(events[i + 1]);
  });
  const out: Array<T | (GuardNote & { type: 'quota_notice' })> = events.filter((e) => !gone.has(e));
  const start = events.length ? at(events[0]) : NaN;
  for (const n of [...notes].sort((a, b) => a.at - b.at)) {
    if (n.at < start) continue;
    if (page.until !== null && n.at >= page.until) continue;
    // Records late in the file can be older than the ones before them: the
    // note goes after the last record that is not newer than it, commands aside.
    let i = out.findIndex((e) => e.type !== 'quota_notice' && at(e as T) > n.at);
    if (i < 0) i = out.length;
    out.splice(i, 0, { type: 'quota_notice', ...n });
  }
  return out;
}
