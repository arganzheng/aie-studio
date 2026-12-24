import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Model: server.NoProject — a built-in project-like entry for sessions that
// belong to no project: always there, one folder per user, never stored.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-noproject-')));
let store: typeof import('../store.js');
beforeAll(async () => {
  process.env.REMOTE_IDE_CONFIG_DIR = path.join(tmp, 'config');
  store = await import('../store.js');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('No Project', () => {
  it('is listed first, with a folder of its own per user', async () => {
    const [a] = await store.listProjects('u1');
    const [b] = await store.listProjects('u2');
    expect(a).toMatchObject({ id: store.NO_PROJECT_ID, name: 'No Project' });
    expect(fs.statSync(a.path).isDirectory()).toBe(true);
    expect(a.path).not.toBe(b.path);
    expect(await store.getProject('u1', store.NO_PROJECT_ID)).toEqual(a);
  });

  it('is never stored, reordered, changed or removed', async () => {
    const mk = (n: string) => { const d = path.join(tmp, n); fs.mkdirSync(d); return store.addProject('u1', { path: d }); };
    const p1 = await mk('one');
    const p2 = await mk('two');
    const file = path.join(tmp, 'config', 'users', 'u1', 'projects.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((p: any) => p.id)).toEqual([p1.id, p2.id]);
    await store.reorderProjects('u1', [p2.id, p1.id]);
    await expect(store.reorderProjects('u1', [store.NO_PROJECT_ID, p1.id, p2.id])).rejects.toThrow();
    expect(await store.updateProject('u1', store.NO_PROJECT_ID, { archived: true, name: 'x' })).toBeNull();
    await store.deleteProject('u1', store.NO_PROJECT_ID);
    expect((await store.listProjects('u1')).map((p) => p.id)).toEqual([store.NO_PROJECT_ID, p2.id, p1.id]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((p: any) => p.id)).toEqual([p2.id, p1.id]);
  });
});
