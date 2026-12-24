import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Model: entity Project.extraPaths — a project of several folders.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-folders-')));
process.env.REMOTE_IDE_CONFIG_DIR = path.join(tmp, 'config');
const a = path.join(tmp, 'a');
const b = path.join(tmp, 'b');
const c = path.join(tmp, 'c');
for (const d of [a, b, c]) fs.mkdirSync(d);

let store: typeof import('../store.js');
beforeAll(async () => { store = await import('../store.js'); });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('normalizeExtraPaths', () => {
  it('resolves, drops blanks, duplicates and the primary', async () => {
    const { normalizeExtraPaths } = await import('../store.js');
    expect(normalizeExtraPaths(a, [b, ' ', `${b}/`, a, c])).toEqual([b, c]);
  });
});

describe('addProject / updateProject with several folders', () => {
  it('adds a project with paths: the first is primary, the rest extra', async () => {
    const p = await store.addProject('u1', { paths: [a, b] });
    expect(p.path).toBe(a);
    expect(p.extraPaths).toEqual([b]);
    expect(store.projectRoots(p)).toEqual([a, b]);
  });

  it('adding the same primary again returns that project with new folders merged in', async () => {
    const again = await store.addProject('u1', { paths: [a, c] });
    expect(again.extraPaths).toEqual([b, c]);
    expect((await store.listProjects('u1')).filter((p) => p.id !== store.NO_PROJECT_ID).length).toBe(1);
    const plain = await store.addProject('u1', { path: a });
    expect(plain.id).toBe(again.id);
    expect(plain.extraPaths).toEqual([b, c]);
  });

  it('refuses a folder that does not exist', async () => {
    await expect(store.addProject('u2', { paths: [a, path.join(tmp, 'nope')] })).rejects.toThrow(/no such directory/);
    expect((await store.listProjects('u2')).map((p) => p.id)).toEqual([store.NO_PROJECT_ID]);
  });

  it('updateProject replaces the extra folders; [] removes the field', async () => {
    const [, p] = await store.listProjects('u1');
    expect((await store.updateProject('u1', p.id, { extraPaths: [c] }))?.extraPaths).toEqual([c]);
    const cleared = await store.updateProject('u1', p.id, { extraPaths: [] });
    expect(cleared).not.toHaveProperty('extraPaths');
    await expect(store.updateProject('u1', p.id, { extraPaths: [path.join(tmp, 'nope')] })).rejects.toThrow();
  });
});
