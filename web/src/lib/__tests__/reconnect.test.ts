import { describe, expect, it } from 'vitest';
import { afterFailedConnect, probeServer, reconnectDelay } from '../reconnect';

const answer = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const noAnswer = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;

describe('probeServer', () => {
  it('is offline without network, without an answer, or behind a proxy error', async () => {
    expect(await probeServer(answer(200, { required: true, authenticated: true }), false)).toBe('offline');
    expect(await probeServer(noAnswer, true)).toBe('offline');
    expect(await probeServer(answer(502), true)).toBe('offline');
    expect(await probeServer(answer(503), true)).toBe('offline');
  });
  it('tells a signed-out user from a reachable server', async () => {
    expect(await probeServer(answer(200, { required: true, authenticated: false }), true)).toBe('unauthorized');
    expect(await probeServer(answer(200, { required: true, authenticated: true }), true)).toBe('reachable');
    expect(await probeServer(answer(200, { required: false, authenticated: false }), true)).toBe('reachable');
  });
});

describe('afterFailedConnect', () => {
  it('keeps trying while offline, however long, and does not count it', () => {
    let failed = 0;
    for (let i = 0; i < 50; i++) {
      const r = afterFailedConnect('offline', failed);
      expect(r.verdict).toBe('retry');
      failed = r.failed;
    }
    expect(failed).toBe(0);
  });
  it('gives up on a reachable server only after three failed connects', () => {
    expect(afterFailedConnect('reachable', 0)).toEqual({ verdict: 'retry', failed: 1 });
    expect(afterFailedConnect('reachable', 1)).toEqual({ verdict: 'retry', failed: 2 });
    expect(afterFailedConnect('reachable', 2)).toEqual({ verdict: 'give-up', failed: 3 });
  });
  it('stops at once when signed out', () => {
    expect(afterFailedConnect('unauthorized', 0).verdict).toBe('signed-out');
  });
});

describe('reconnectDelay', () => {
  it('backs off to at most 15 s', () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(reconnectDelay)).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000]);
  });
});
