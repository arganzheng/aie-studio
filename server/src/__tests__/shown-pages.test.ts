import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rid-shown-'));
const prev = process.env.REMOTE_IDE_CONFIG_DIR;
process.env.REMOTE_IDE_CONFIG_DIR = tmp;
const dir = path.join(tmp, 'users', 'u1');
const read = async (f: string) => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'));

// A server start: nothing in memory yet.
async function start() {
  vi.resetModules();
  const m = await import('../shown-pages.js');
  await m.loadShownPages();
  return m;
}

beforeEach(async () => { await fs.rm(dir, { recursive: true, force: true }); await fs.mkdir(dir, { recursive: true }); });
afterAll(async () => {
  if (prev === undefined) delete process.env.REMOTE_IDE_CONFIG_DIR; else process.env.REMOTE_IDE_CONFIG_DIR = prev;
  await fs.rm(tmp, { recursive: true, force: true });
});

const up = async () => true;
const down = async () => false;

describe('the pages of a session', () => {
  it('one per port, however many, the newest last; kept across a restart', async () => {
    let m = await start();
    for (let i = 0; i < 10; i++) await m.rememberShownPage('u1', 's1', { port: 5000 + i, path: '/' }, 100 + i);
    await m.rememberShownPage('u1', 's1', { port: 5000, path: '/new' }, 200);
    m = await start();
    const pages = await m.shownPagesOf('u1', 's1');
    expect(pages.map((p) => p.port)).toEqual([5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008, 5009, 5000]);
    expect(pages.at(-1)).toEqual({ port: 5000, path: '/new', at: 200 });
    expect(await m.shownPagesOf('u1', 'other')).toEqual([]);
  });

  it('two shown in the same millisecond are still one after the other', async () => {
    const m = await start();
    await Promise.all([m.rememberShownPage('u1', 's1', { port: 5001, path: '/' }, 100), m.rememberShownPage('u1', 's1', { port: 5002, path: '/' }, 100)]);
    expect((await m.shownPagesOf('u1', 's1')).map((p) => p.at)).toEqual([100, 101]);
  });

  it('follow the session to a new id, and go with it', async () => {
    const m = await start();
    await m.rememberShownPage('u1', 's1', { port: 5001, path: '/' }, 1);
    await m.moveShownPages('u1', 's1', 's2');
    expect(await m.allShownPages('u1')).toEqual({ s2: [{ port: 5001, path: '/', at: 1 }] });
    await m.forgetShownPages('u1', 's2');
    expect(await read('shown-pages.json')).toEqual({});
  });
});

describe('what an earlier version kept', () => {
  it('is taken over from the session meta, bad entries left out, and not brought back later', async () => {
    await fs.writeFile(path.join(dir, 'session-meta.json'), JSON.stringify({ titles: { 'claude:a': 'A' }, previews: {
      'claude:a': { port: 5000, path: '/x', at: 7 },
      'claude:b': { port: 80, path: '/', at: 1 },
      'claude:c': { port: 7000, path: 'no-slash', at: 1 },
    } }));
    let m = await start();
    expect(await m.allShownPages('u1')).toEqual({ a: [{ port: 5000, path: '/x', at: 7 }] });
    expect(await read('shown-pages.json')).toEqual({ a: [{ port: 5000, path: '/x', at: 7 }] });
    await m.forgetShownPages('u1', 'a');
    m = await start();
    expect(await m.allShownPages('u1')).toEqual({});
    const store = await import('../store.js');
    await store.putSessionMeta('u1', await store.getSessionMeta('u1'));
    const meta = await read('session-meta.json');
    expect(meta.titles).toEqual({ 'claude:a': 'A' });
    expect(meta).not.toHaveProperty('previews');
  });
});

describe('sweepShownPages', () => {
  it('drops a page after enough misses in a row, in memory and on disk, and says whose', async () => {
    const m = await start();
    await m.rememberShownPage('u1', 's1', { port: 5001, path: '/' });
    await m.rememberShownPage('u1', 's1', { port: 5002, path: '/' });
    await m.rememberShownPage('u1', 's2', { port: 5001, path: '/' });
    const only5002 = async (port: number) => port === 5002;
    for (let i = 1; i < m.MISSES_TO_STOP; i++) expect(await m.sweepShownPages(only5002)).toEqual([]);
    expect(await m.sweepShownPages(only5002)).toEqual([{ uid: 'u1', sid: 's1' }, { uid: 'u1', sid: 's2' }]);
    const left = await read('shown-pages.json');
    expect(Object.keys(left)).toEqual(['s1']);
    expect(left.s1).toMatchObject([{ port: 5002 }]);
    expect(await m.shownPagesOf('u1', 's2')).toEqual([]);
  });

  it('a server that comes back in time keeps its page, and the count starts over', async () => {
    const m = await start();
    await m.rememberShownPage('u1', 's1', { port: 5001, path: '/' });
    for (let round = 0; round < 3; round++) {
      for (let i = 1; i < m.MISSES_TO_STOP; i++) await m.sweepShownPages(down);
      await m.sweepShownPages(up);
    }
    expect(await m.shownPagesOf('u1', 's1')).toHaveLength(1);
  });

  it('a page shown again during the last look stays', async () => {
    const m = await start();
    await m.rememberShownPage('u1', 's1', { port: 5001, path: '/' });
    for (let i = 1; i < m.MISSES_TO_STOP; i++) await m.sweepShownPages(down);
    expect(await m.sweepShownPages(async () => { await m.rememberShownPage('u1', 's1', { port: 5001, path: '/again' }); return false; })).toEqual([]);
    expect(await m.shownPagesOf('u1', 's1')).toMatchObject([{ path: '/again' }]);
  });
});

describe('portIsUp', () => {
  it.each(['127.0.0.1', '::1'])('sees a server on %s, and that it stopped', async (host) => {
    const m = await start();
    const s = net.createServer();
    await new Promise<void>((ok, no) => { s.once('error', no); s.listen(0, host, ok); });
    const { port } = s.address() as net.AddressInfo;
    expect(await m.portIsUp(port)).toBe(true);
    await new Promise((ok) => s.close(ok));
    expect(await m.portIsUp(port)).toBe(false);
  });
});
