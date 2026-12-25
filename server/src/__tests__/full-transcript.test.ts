import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { olderThan, readRecords, transcriptIndex } from '../full-transcript.js';

const user = (uuid: string, parentUuid: string | null, content: unknown, more = {}) => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content }, ...more });
const said = (uuid: string, parentUuid: string, text: string, more = {}) => ({ type: 'assistant', uuid, parentUuid, message: { id: `m-${uuid}`, content: [{ type: 'text', text }] }, ...more });
const boundary = (uuid: string, logicalParentUuid: string, tailUuid?: string) => ({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid, compactMetadata: { trigger: 'auto', ...(tailUuid ? { preservedSegment: { tailUuid } } : {}) } });
const summary = (uuid: string, parentUuid: string) => user(uuid, parentUuid, 'This session is being continued…', { isCompactSummary: true });

let dir: string;
let file: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aie-ft-')); file = path.join(dir, 's.jsonl'); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });
const lines = (recs: unknown[]) => recs.map((r) => JSON.stringify(r) + '\n').join('');
const older = async (inView: string[]) => olderThan(await transcriptIndex(file), inView.map((uuid) => ({ uuid })));
const ids = (o: Awaited<ReturnType<typeof older>>) => o.map((x) => x.record.uuid + (x.compacted ? '|' : ''));

describe('full transcript', () => {
  it('finds what was said before each compaction', async () => {
    await fs.writeFile(file, lines([
      user('u1', null, '原始问题'), said('a1', 'u1', 'one'), boundary('b1', 'a1'), summary('s1', 'b1'),
      user('u2', 's1', 'two?'), said('a2', 'u2', 'two'), boundary('b2', 'a2'), summary('s2', 'b2'), user('u3', 's2', 'three?'),
    ]));
    const o = await older(['s2', 'u3']);
    expect(ids(o)).toEqual(['u1', 'a1|', 's1', 'u2', 'a2|']);
    expect(o[1].compacted).toEqual({ trigger: 'auto', at: null });
    expect((await readRecords(file, [o[0].record]))[0].message.content).toBe('原始问题');
  });

  it('is empty when nothing was compacted, or the messages are not in the file', async () => {
    await fs.writeFile(file, lines([user('u1', null, 'hi'), said('a1', 'u1', 'hello')]));
    expect(await older(['u1', 'a1'])).toEqual([]);
    expect(await older(['other'])).toEqual([]);
    expect(await older([])).toEqual([]);
  });

  it('goes by the last message written when the predecessor is not in the file', async () => {
    await fs.writeFile(file, lines([user('u1', null, 'q'), said('a1', 'u1', 'a'), { type: 'cost', uuid: 'c1' }, boundary('b1', 'gone'), summary('s1', 'b1')]));
    expect(ids(await older(['s1']))).toEqual(['u1', 'a1|']);
  });

  it('stops at a compaction whose kept messages the next one follows, and shows those once', async () => {
    await fs.writeFile(file, lines([
      user('u1', null, 'q'), said('a1', 'u1', 'a'), boundary('b1', 'a1', 'a1'), summary('s1', 'b1'),
      user('u2', 'a1', 'q2'), said('a2', 'u2', 'x'), boundary('b2', 'a2'), summary('s2', 'b2'),
    ]));
    expect(ids(await older(['s2']))).toEqual(['u1', 'a1|', 's1', 'u2', 'a2|']);
    expect(ids(await older(['s2', 'a2']))).toEqual(['u1', 'a1|', 's1', 'u2|']);
  });

  it('leaves out a branch that was reverted, sidechains and notes; keeps parallel tool calls', async () => {
    const call = (uuid: string, parent: string, id: string) => ({ type: 'assistant', uuid, parentUuid: parent, message: { id: 'm1', content: [{ type: 'tool_use', id, name: 'Read', input: {} }] } });
    const result = (uuid: string, parent: string, id: string) => user(uuid, parent, [{ type: 'tool_result', tool_use_id: id, content: 'ok' }]);
    await fs.writeFile(file, lines([
      user('u1', null, 'q'), user('x1', 'u1', 'reverted'), said('x2', 'x1', 'reverted'), user('n1', 'u1', 'note', { isMeta: true }),
      call('t1', 'n1', 'A'), call('t2', 't1', 'B'), result('r1', 't1', 'A'), result('r2', 't2', 'B'), said('side', 'u1', 's', { isSidechain: true }),
      said('a1', 'r1', 'done'), boundary('b1', 'a1'), summary('s1', 'b1'),
    ]));
    expect(ids(await older(['s1']))).toEqual(['u1', 't1', 't2', 'r1', 'r2', 'a1|']);
  });

  it('has a message that was taken in while Claude worked', async () => {
    await fs.writeFile(file, lines([
      user('u1', null, 'q'),
      { type: 'attachment', uuid: 'att', parentUuid: 'u1', attachment: { type: 'queued_command', source_uuid: 'q1', commandMode: 'prompt', prompt: [{ type: 'text', text: 'also this' }] } },
      said('a1', 'att', 'ok'), boundary('b1', 'a1'), summary('s1', 'b1'),
    ]));
    const o = await older(['s1']);
    expect(ids(o)).toEqual(['u1', 'q1', 'a1|']);
    expect(o[1].record.prompt).toBe(true);
    expect((await readRecords(file, [o[1].record]))[0]).toMatchObject({ type: 'user', uuid: 'q1', message: { content: [{ text: 'also this' }] } });
  });

  it('reads on from where it stopped, an unfinished line included', async () => {
    const next = JSON.stringify(said('a1', 'u1', '多字节 — ok')) + '\n';
    await fs.writeFile(file, lines([user('u1', null, '你好')]) + next.slice(0, 40));
    const first = await transcriptIndex(file);
    expect(first.records.map((r) => r.uuid)).toEqual(['u1']);
    await fs.appendFile(file, next.slice(40));
    const again = await transcriptIndex(file);
    expect(again).toBe(first);
    expect((await readRecords(file, again.records)).map((r) => r.uuid)).toEqual(['u1', 'a1']);
  });

  it('starts over when the file was cut', async () => {
    await fs.writeFile(file, lines([user('u1', null, 'q'), said('a1', 'u1', 'a')]));
    await transcriptIndex(file);
    await fs.writeFile(file, lines([user('z', null, 'q')]));
    expect((await transcriptIndex(file)).records.map((r) => r.uuid)).toEqual(['z']);
  });
});
