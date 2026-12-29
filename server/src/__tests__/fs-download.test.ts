import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let root = '';
vi.mock('../auth.js', () => ({ getUserId: () => 'u1' }));
vi.mock('../store.js', () => ({
  getProject: async (_uid: string, id: string) => (id === 'p1' ? { id: 'p1', name: 'p1', path: root } : null),
}));
const { registerFsRoutes } = await import('../fs.js');

let app: FastifyInstance;
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rid-download-'));
  await fs.writeFile(path.join(root, '方案.md'), '# hi\n');
  await fs.writeFile(path.join(root, 'big.txt'), '');
  await fs.truncate(path.join(root, 'big.txt'), 21 * 1024 * 1024);
  app = Fastify();
  registerFsRoutes(app);
  await app.ready();
});
afterAll(async () => { await app.close(); await fs.rm(root, { recursive: true, force: true }); });

const get = (q: Record<string, string>) => app.inject({ url: `/api/fs/file?${new URLSearchParams({ project: 'p1', ...q })}` });

describe('GET /api/fs/file download=1', () => {
  it('sends the file as an attachment, under its own name', async () => {
    const r = await get({ path: '方案.md', download: '1' });
    expect(r.body).toBe('# hi\n');
    expect(r.headers['content-disposition']).toBe(`attachment; filename*=UTF-8\'\'${encodeURIComponent('方案.md')}`);
    expect((await get({ path: '方案.md' })).headers['content-disposition']).toBeUndefined();
  });
  it('has no size limit, unlike reading a file to show it', async () => {
    expect((await get({ path: 'big.txt' })).statusCode).toBe(413);
    const r = await get({ path: 'big.txt', download: '1' });
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.length).toBe(21 * 1024 * 1024);
  });
});
