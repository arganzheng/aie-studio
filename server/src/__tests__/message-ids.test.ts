import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TakenMessages, isMessageId, messageUuid, transcriptHas } from '../message-ids.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aie-msgid-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('message ids', () => {
  it('gives one message the same uuid every time', () => {
    const a = messageUuid('0b0f5a5e-1111-4222-8333-444455556666');
    expect(a).toBe(messageUuid('0b0f5a5e-1111-4222-8333-444455556666'));
    expect(a).not.toBe(messageUuid('0b0f5a5e-1111-4222-8333-444455556667'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('does not trust the short ids of older clients', () => {
    expect(isMessageId('k3j9x2a')).toBe(false);
    expect(isMessageId(undefined)).toBe(false);
    expect(isMessageId('0b0f5a5e-1111-4222-8333-444455556666')).toBe(true);
  });

  it('finds a message in the transcript, also one read mid-turn', async () => {
    const own = messageUuid('a'.repeat(32)), steered = messageUuid('b'.repeat(32));
    const file = path.join(tmp, 's.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', uuid: own })}\n${JSON.stringify({ type: 'attachment', uuid: 'x', attachment: { type: 'queued_command', source_uuid: steered } })}\n`);
    expect(await transcriptHas(file, own)).toBe(true);
    expect(await transcriptHas(file, steered)).toBe(true);
    expect(await transcriptHas(file, messageUuid('c'.repeat(32)))).toBe(false);
    expect(await transcriptHas(null, own)).toBe(false);
    expect(await transcriptHas(path.join(tmp, 'none'), own)).toBe(false);
  });

  it('remembers the newest', () => {
    const t = new TakenMessages(2);
    t.add('a'); t.add('b'); t.add('c');
    expect([t.has('a'), t.has('b'), t.has('c')]).toEqual([false, true, true]);
  });
});
