import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMeta } from '../store.js';

// Model: server.MoveSession — a session that began in No Project goes on in a project.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-move-')));
let m: typeof import('../session-move.js');
let store: typeof import('../store.js');
let index: typeof import('../sessions-index.js');
let paths: typeof import('../claude-paths.js');
beforeAll(async () => {
  process.env.REMOTE_IDE_CONFIG_DIR = path.join(tmp, 'config');
  [m, store, index, paths] = await Promise.all([import('../session-move.js'), import('../store.js'), import('../sessions-index.js'), import('../claude-paths.js')]);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const S1 = '11111111-aaaa-4bbb-8ccc-000000000001';
const S2 = '11111111-aaaa-4bbb-8ccc-000000000002';
const META: SessionMeta = { archived: [], titles: {}, parents: {}, agentSpawned: [], groups: {}, status: {} };

describe('withCwd', () => {
  it('changes the record\'s own directory only', () => {
    const line = JSON.stringify({ type: 'user', message: { content: 'look in /none/a.txt, "cwd":"/none"' }, cwd: '/none', uuid: 'x' });
    const out = JSON.parse(m.withCwd(line, '/none', '/proj'));
    expect(out).toEqual({ ...JSON.parse(line), cwd: '/proj' });
  });
  it('covers folders inside it, not its neighbours', () => {
    expect(JSON.parse(m.withCwd('{"cwd":"/none/sub"}', '/none', '/proj')).cwd).toBe('/proj');
    expect(m.withCwd('{"cwd":"/none-2"}', '/none', '/proj')).toBe('{"cwd":"/none-2"}');
  });
  it('leaves other lines as they are', () => {
    for (const l of ['{"type":"summary"}', 'not json "cwd"', '{"cwd":3}']) expect(m.withCwd(l, '/none', '/proj')).toBe(l);
  });
});

describe('moveTranscripts', () => {
  let home: string, a: string, b: string, src: string, dst: string;
  const line = (cwd: string, text: string) => JSON.stringify({ type: 'user', cwd, message: { content: text } }) + '\n';
  beforeEach(() => {
    const root = fs.mkdtempSync(path.join(tmp, 'case-'));
    [home, a, b] = ['home', 'none', 'proj'].map((n) => { const d = path.join(root, n); fs.mkdirSync(d); return d; });
    src = paths.claudeProjectDir(a, home); dst = paths.claudeProjectDir(b, home);
    fs.mkdirSync(path.join(src, S1, 'subagents'), { recursive: true });
    fs.mkdirSync(path.join(src, S1, 'tool-results'));
    fs.writeFileSync(path.join(src, `${S1}.jsonl`), '{"type":"mode"}\n' + line(a, 'hello') + line(path.join(a, 'sub'), 'again'), { mode: 0o600 });
    fs.writeFileSync(path.join(src, S1, 'subagents', 'agent-1.jsonl'), line(a, 'sub'));
    fs.writeFileSync(path.join(src, S1, 'tool-results', 'out.txt'), 'saved');
    fs.writeFileSync(path.join(src, `${S2}.jsonl`), line(a, 'child'));
  });

  it('moves the conversations, their folders and the directory they name', async () => {
    const at = new Date(1_700_000_000_000);
    fs.utimesSync(path.join(src, `${S1}.jsonl`), at, at);
    let committed = false;
    await m.moveTranscripts([S1, S2], a, b, async () => { committed = true; expect(fs.existsSync(path.join(src, `${S1}.jsonl`))).toBe(true); }, home);
    expect(committed).toBe(true);
    const file = path.join(dst, `${S1}.jsonl`);
    expect(fs.readFileSync(file, 'utf8')).toBe('{"type":"mode"}\n' + line(b, 'hello') + line(b, 'again'));
    expect(fs.statSync(file).mtimeMs).toBe(at.getTime());
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(dst, S1, 'subagents', 'agent-1.jsonl'), 'utf8')).toBe(line(b, 'sub'));
    expect(fs.readFileSync(path.join(dst, `${S2}.jsonl`), 'utf8')).toBe(line(b, 'child'));
    expect(fs.readdirSync(src)).toEqual([S1]);
    // A path the conversation mentioned still leads to the file.
    expect(fs.readFileSync(path.join(src, S1, 'tool-results', 'out.txt'), 'utf8')).toBe('saved');
    expect(fs.readdirSync(dst).sort()).toEqual([S1, `${S1}.jsonl`, `${S2}.jsonl`]);
  });

  it('moves nothing when one of them can\'t be moved, or the move can\'t be remembered', async () => {
    const before = fs.readFileSync(path.join(src, `${S1}.jsonl`), 'utf8');
    const same = () => { expect(fs.readFileSync(path.join(src, `${S1}.jsonl`), 'utf8')).toBe(before); expect(fs.lstatSync(path.join(src, S1)).isDirectory()).toBe(true); };
    await expect(m.moveTranscripts([S1, 'missing-session'], a, b, async () => {}, home)).rejects.toThrow();
    same(); expect(fs.readdirSync(dst)).toEqual([]);
    await expect(m.moveTranscripts([S1, S2], a, b, async () => { throw new Error('disk full'); }, home)).rejects.toThrow('disk full');
    same(); expect(fs.readdirSync(dst)).toEqual([]);
    fs.writeFileSync(path.join(dst, `${S2}.jsonl`), 'theirs');
    await expect(m.moveTranscripts([S1, S2], a, b, async () => {}, home)).rejects.toThrow('already has');
    same(); expect(fs.readdirSync(dst)).toEqual([`${S2}.jsonl`]);
    expect(fs.readFileSync(path.join(dst, `${S2}.jsonl`), 'utf8')).toBe('theirs');
  });

  it('waits for a transcript that is still written to', async () => {
    const file = path.join(src, `${S1}.jsonl`);
    const t = setInterval(() => fs.appendFileSync(file, '{}\n'), 40);
    expect(await m.transcriptsQuiet([S1], a, { quietMs: 250, timeoutMs: 600, home })).toBe(false);
    clearInterval(t);
    expect(await m.transcriptsQuiet([S1], a, { quietMs: 250, timeoutMs: 3000, home })).toBe(true);
  });
});

describe('currentHome', () => {
  it('sends whoever asks in No Project to where the session is, once it is there', async () => {
    const dir = path.join(tmp, 'work'); fs.mkdirSync(dir);
    const p = await store.addProject('u1', { path: dir });
    const none = (await store.getProject('u1', store.NO_PROJECT_ID))!;
    expect(await m.currentHome('u1', none, S1)).toBe(none);
    let done!: () => void;
    const move = m.whileMoving([S1], async () => { await new Promise<void>((r) => { done = r; }); await store.putSessionMeta('u1', m.rememberMoved(await store.getSessionMeta('u1'), [S1], p.id)); });
    expect(m.isMoving([S2, S1])).toBe(true);
    const asked = m.currentHome('u1', none, S1);
    done(); await move;
    expect(await asked).toMatchObject({ id: p.id, path: dir });
    expect(m.isMoving([S1])).toBe(false);
    expect(await m.currentHome('u1', none, S2)).toBe(none);
    expect(await m.currentHome('u1', p, S1)).toBe(p);
    await store.deleteProject('u1', p.id);
    expect(await m.currentHome('u1', none, S1)).toBe(none);
  });
  it('is forgotten with the session', () => {
    const meta = m.rememberMoved(META, [S1, S2], 'p');
    expect(index.forgetSession(meta, `claude:${S1}`).moved).toEqual({ [`claude:${S2}`]: 'p' });
  });
});

describe('moveRefusal', () => {
  const ok = { from: 'no-project', to: { id: 'p' }, row: { kind: 'claude' as const, sessionId: S1 }, family: [{ sessionId: S1 }, { sessionId: S2 }], busy: new Set<string>() };
  it('lets an idle session of No Project go', () => { expect(index.moveRefusal(ok)).toBeNull(); });
  it('says why not', () => {
    expect(index.moveRefusal({ ...ok, from: 'q' })).toMatch(/No Project/);
    expect(index.moveRefusal({ ...ok, to: { id: 'no-project' } })).toMatch(/pick a project/);
    expect(index.moveRefusal({ ...ok, to: { id: 'p', archived: true } })).toMatch(/archived/);
    expect(index.moveRefusal({ ...ok, row: { kind: 'devin', sessionId: S1 } })).toMatch(/Devin/);
    expect(index.moveRefusal({ ...ok, parentId: 'x' })).toMatch(/child/);
    expect(index.moveRefusal({ ...ok, family: [{ sessionId: S1, worktree: 'w' }] })).toMatch(/worktree/);
    expect(index.moveRefusal({ ...ok, busy: new Set([S1]) })).toMatch(/^it is working/);
    expect(index.moveRefusal({ ...ok, busy: new Set([S2]) })).toMatch(/under it is working/);
  });
});

describe('a notification', () => {
  it('follows its session, replacing one already there', async () => {
    const { InboxStore } = await import('../inbox.js');
    const box = new InboxStore(':memory:');
    const e = (projectId: string, sessionId: string, id: string) => ({ id, kind: 'done', tabType: 'claude-sdk', projectId, sessionId, title: 't', summary: null, at: 1 }) as any;
    box.add('u', e('no-project', S1, 'n1')); box.add('u', e('no-project', S2, 'n2')); box.add('u', e('p', S1, 'old'));
    expect(box.moveSession('u', S1, 'no-project', 'p')).toBe(true);
    expect(box.moveSession('u', 'nobody', 'no-project', 'p')).toBe(false);
    expect(box.list('u').map((i) => [i.id, i.projectId]).sort()).toEqual([['n1', 'p'], ['n2', 'no-project']]);
    box.close();
  });
});
