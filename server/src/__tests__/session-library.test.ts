import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryStore, likePattern, queryTerms, saidIn, snippet, typedText, worthReading } from '../session-library.js';
import { SessionLibrary, parseCursor, projectOfSessions } from '../session-library-service.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
let n = 0;
const rec = (o: object) => ({ uuid: `u${++n}`, timestamp: new Date(1_700_000_000_000 + n * 1000).toISOString(), cwd: '/p/one', ...o });
const ask = (text: string, o: object = {}) => rec({ type: 'user', message: { role: 'user', content: text }, ...o });
const reply = (text: string, o: object = {}) => rec({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text }] }, ...o });

describe('typedText', () => {
  it('keeps what was typed and drops what was put around it', () => {
    expect(typedText('会话内容没有保存好')).toBe('会话内容没有保存好');
    expect(typedText('<system-reminder>x</system-reminder>\nmerge it')).toBe('merge it');
    expect(typedText('<command-name>/compact</command-name>\n<command-args></command-args><local-command-stdout>Compacted</local-command-stdout>\n合并吧')).toBe('合并吧');
    expect(typedText('[Context from parent session "x"]\nlong\n[End of context from parent session]\n\nmy question')).toBe('my question');
  });
  it('keeps a slash command only when something was asked with it', () => {
    expect(typedText('<command-name>/compact</command-name><command-args></command-args>')).toBe('');
    expect(typedText('<command-name>/loop</command-name><command-args>check the build</command-args>')).toBe('/loop check the build');
    expect(typedText('<command-name>/model</command-name><command-args>opus</command-args>')).toBe('');
  });
  it('is nothing for an interruption', () => { expect(typedText('[Request interrupted by user for tool use]')).toBe(''); });
});

describe('saidIn', () => {
  it('takes prompts and answers', () => {
    expect(saidIn(ask('why?'))).toMatchObject({ role: 'user', text: 'why?' });
    expect(saidIn(rec({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'h' }, { type: 'text', text: 'Because.\n<!--status ready: Done-->' }] } }))).toMatchObject({ role: 'assistant', text: 'Because.', block: 1 });
  });
  it('takes a message sent while Claude worked under the id it is shown with', () => {
    const o = rec({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', source_uuid: 'src', prompt: [{ type: 'text', text: 'also this' }] } });
    expect(saidIn(o)).toMatchObject({ uuid: 'src', role: 'user', text: 'also this' });
    expect(saidIn(rec({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'x' } }))).toBeNull();
  });
  it('marks what aie-studio wrote', () => {
    for (const t of ['[Child session "x" (id) finished]\n\nok', '[Watch "PR" met]\n\nok', '[Quota guard] low', 'You are a child session of "x" (session y)']) expect(saidIn(ask(t))?.role).toBe('auto');
  });
  it('leaves out summaries, notes, subagents, tool results and notifications', () => {
    expect(saidIn(ask('s', { isCompactSummary: true }))).toBeNull();
    expect(saidIn(ask('s', { isMeta: true }))).toBeNull();
    expect(saidIn(ask('s', { isSidechain: true }))).toBeNull();
    expect(saidIn(ask('s', { origin: { kind: 'task-notification' } }))).toBeNull();
    expect(saidIn(rec({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }, { type: 'text', text: 'y' }] } }))).toBeNull();
  });
  it('says so for a prompt that is only an image', () => {
    expect(saidIn(rec({ type: 'user', message: { content: [{ type: 'image', source: {} }] } }))?.text).toBe('[Image]');
  });
});

describe('worthReading', () => {
  const w = (o: object) => worthReading(Buffer.from(JSON.stringify(o)));
  it('skips tool results but not a prompt that quotes one', () => {
    expect(w(rec({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }))).toBe(false);
    expect(w(ask('what is "tool_use_id" for?'))).toBe(true);
    expect(w(reply('x'))).toBe(true);
    expect(w({ type: 'ai-title', aiTitle: 't' })).toBe(true);
    expect(worthReading(Buffer.from(JSON.stringify(ask('spaced'), null, 1)))).toBe(true);
  });
});

describe('query helpers', () => {
  it('escapes LIKE wildcards', () => { expect(likePattern('50%_\\')).toBe('%50\\%\\_\\\\%'); });
  it('splits into distinct words', () => { expect(queryTerms('  压缩 历史 压缩 ')).toEqual(['压缩', '历史']); });
  it('parses cursors', () => { expect(parseCursor('12:3')).toEqual({ at: 12, id: 3 }); expect(parseCursor('x')).toBeUndefined(); });
  it('starts a snippet near the match', () => {
    const s = snippet(`${'a '.repeat(200)}needle here`, ['NEEDLE']);
    expect(s.startsWith('…')).toBe(true);
    expect(s).toContain('needle here');
    expect(snippet('one\n two', [])).toBe('one two');
  });
});

describe('projectOfSessions', () => {
  it('goes by the directory a session ran in, worktrees included, and leaves out the rest', () => {
    const p = [{ id: 'one', path: '/p/one' }, { id: 'two', path: '/p/two' }];
    const m = projectOfSessions([
      { sessionId: 'a', cwd: '/p/one' }, { sessionId: 'b', cwd: '/p/two/.claude/worktrees/x-1' },
      { sessionId: 'c', cwd: '/p/one/sub' }, { sessionId: 'd', cwd: '/p/onemore' }, { sessionId: 'e', cwd: null },
    ], p);
    expect([...m]).toEqual([['a', 'one'], ['b', 'two']]);
  });
});

describe('SessionLibrary', () => {
  let root: string; let store: LibraryStore; let lib: SessionLibrary; let clock: number;
  const file = (id: string, dir = '-p-one') => path.join(root, dir, `${id}.jsonl`);
  const write = (f: string, recs: object[]) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, recs.map((r) => JSON.stringify(r) + '\n').join('')); };
  const look = async () => { clock += 10_000; await lib.sync(); };
  const texts = (o: Partial<Parameters<LibraryStore['search']>[0]> = {}) => store.search({ sessionIds: [A, B], limit: 100, ...o }).map((h) => h.text);
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-')); store = new LibraryStore(':memory:'); lib = new SessionLibrary(store, root);
    clock = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => { vi.restoreAllMocks(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  it('imports, then reads on from where it stopped, an unfinished line included', async () => {
    write(file(A), [ask('first question'), reply('first answer'), { type: 'ai-title', aiTitle: 'T' }]);
    await look();
    expect(texts()).toEqual(['first answer', 'first question']);
    const line = JSON.stringify(ask('second question')) + '\n';
    fs.appendFileSync(file(A), line.slice(0, 40)); await look();
    expect(texts()).toHaveLength(2);
    fs.appendFileSync(file(A), line.slice(40)); await look();
    expect(texts({ role: 'user' })).toEqual(['second question', 'first question']);
    expect(store.sessions()[0]).toMatchObject({ aiTitle: 'T', cwd: '/p/one', gone: false });
  });
  it('finds by every word, whatever the case, Chinese included', async () => {
    write(file(A), [ask('会话压缩之后历史不见了'), ask('Retention is 100%'), ask('会话')]);
    await look();
    expect(texts({ terms: ['会话', '历史'] })).toEqual(['会话压缩之后历史不见了']);
    expect(texts({ terms: ['retention'] })).toEqual(['Retention is 100%']);
    expect(texts({ terms: ['100%'] })).toHaveLength(1);
    expect(texts({ terms: ['1%0'] })).toHaveLength(0);
    expect(texts({ minLength: 8 })).toHaveLength(2);
  });
  it('keeps the text when the transcript is cleaned up', async () => {
    write(file(A), [ask('keep me')]); await look();
    fs.rmSync(file(A)); await look();
    expect(texts()).toEqual(['keep me']);
    expect(store.sessions()[0].gone).toBe(true);
  });
  it('does not take an unreadable root for everything being gone', async () => {
    write(file(A), [ask('x')]); await look();
    fs.renameSync(root, `${root}-away`); await look();
    expect(store.sessions()[0].gone).toBe(false);
    fs.renameSync(`${root}-away`, root);
  });
  it('follows a session moved to another project without doubling it', async () => {
    write(file(A), [ask('x'), reply('y')]); await look();
    const moved = fs.readFileSync(file(A), 'utf8').replaceAll('/p/one', '/p/three');
    fs.mkdirSync(path.dirname(file(A, '-p-three'))); fs.writeFileSync(file(A, '-p-three'), moved); fs.rmSync(file(A));
    await look();
    expect(store.sessions()).toHaveLength(1);
    expect(store.sessions()[0]).toMatchObject({ cwd: '/p/three', gone: false });
    expect(texts()).toHaveLength(2);
  });
  it('keeps what was said when the file is cut short', async () => {
    write(file(A), [ask('one'), ask('two')]); await look();
    fs.writeFileSync(file(A), JSON.stringify(ask('three')) + '\n'); await look();
    expect(texts()).toEqual(['three', 'two', 'one']);
  });
  it('gives a repeated message of a duplicated session once, unless that session is asked about', async () => {
    const q = ask('original');
    write(file(A), [q]); write(file(B), [ask('original', { forkedFrom: { sessionId: A, messageUuid: q.uuid } }), ask('new here')]); await look();
    expect(texts()).toEqual(['new here', 'original']);
    expect(texts({ sessionIds: [B], repeats: true })).toHaveLength(2);
    // The original deleted: the copy is what is left.
    lib.forget(A);
    expect(texts()).toHaveLength(2);
  });
  it('does not put a deleted session back', async () => {
    write(file(A), [ask('x')]); await look();
    lib.forget(A); await look();
    expect(store.sessions()).toEqual([]);
  });
  it('pages through search results and one conversation', async () => {
    write(file(A), Array.from({ length: 7 }, (_, i) => ask(`m${i}`))); await look();
    const first = store.search({ sessionIds: [A], limit: 3 });
    expect(store.search({ sessionIds: [A], limit: 3, before: first[2] }).map((h) => h.text)).toEqual(['m3', 'm2', 'm1']);
    const m3 = store.search({ sessionIds: [A], terms: ['m3'], limit: 1 })[0];
    expect(store.read(A, m3, 'before', 2).map((h) => h.text)).toEqual(['m1', 'm2']);
    expect(store.read(A, m3, 'from', 2).map((h) => h.text)).toEqual(['m3', 'm4']);
  });
});
