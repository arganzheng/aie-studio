import fsp from 'node:fs/promises';
import nodePath from 'node:path';
import { cwdInTranscript, goneWorktrees, realPath, worktreeTranscriptDirs } from '../worktrees.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorktree, isWorktreeName, removeWorktreeIfClean, worktreeNameOf, worktreeNote, worktreeSlug, worktreeStatus } from '../worktrees.js';
import { childReport, worktreePreface } from '../child-sessions.js';

describe('worktree names', () => {
  it('makes a git- and path-safe slug with a unique tail', () => {
    expect(worktreeSlug('Draft Apple Pay tests', 'x7k2')).toBe('draft-apple-pay-tests-x7k2');
    expect(worktreeSlug('  修复 / login?? ', 'ab')).toBe('login-ab');
    expect(worktreeSlug('!!!', '')).toBe('child-x');
    expect(worktreeSlug('a'.repeat(100), 'zz').length).toBeLessThanOrEqual(43);
    expect(isWorktreeName(worktreeSlug('Draft Apple Pay tests', 'x7k2'))).toBe(true);
  });
  it('rejects names that could leave the worktrees directory', () => {
    for (const bad of ['', '../x', 'a/b', '.hidden', 'UPPER', 'a b']) expect(isWorktreeName(bad)).toBe(false);
  });
  it('recognises a path inside the project\'s worktrees directory', () => {
    expect(worktreeNameOf('/w/app', '/w/app/.claude/worktrees/draft-x1')).toBe('draft-x1');
    expect(worktreeNameOf('/w/app', '/w/app/.claude/worktrees/draft-x1/src')).toBe('draft-x1');
    expect(worktreeNameOf('/w/app', '/w/app')).toBeNull();
    expect(worktreeNameOf('/w/app', '/w/app-other/.claude/worktrees/x')).toBeNull();
    expect(worktreeNameOf('/w/app', '/w/elsewhere')).toBeNull();
  });
});

describe('worktree wording', () => {
  it('tells the parent what there is to merge', () => {
    expect(worktreeNote({ name: 'draft-x1', branch: 'child/draft-x1', ahead: 2, dirty: 0 }))
      .toBe('Worktree: this child worked in .claude/worktrees/draft-x1 on branch child/draft-x1 — 2 new commits, nothing uncommitted. To keep its work, merge or cherry-pick branch child/draft-x1 into your branch.');
    expect(worktreeNote({ name: 'n', branch: 'child/n', ahead: 0, dirty: 3 })).toContain('3 uncommitted files');
    expect(worktreeNote({ name: 'n', branch: 'child/n', ahead: 0, dirty: 3 })).toContain('have the child commit them first');
    expect(worktreeNote({ name: 'n', branch: 'child/n', ahead: 0, dirty: 0 })).toContain('It changed nothing there.');
  });
  it('puts the note in the report, after the answer', () => {
    const text = childReport({ title: 'T', sessionId: 's1', ok: true, result: 'Done.', worktreeNote: 'Worktree: on branch child/n.' });
    expect(text).toContain('Done.\n\nWorktree: on branch child/n.\n\n(Sent automatically');
  });
  it('briefs the child about its worktree', () => {
    const p = worktreePreface({ path: '/w/app/.claude/worktrees/n', branch: 'child/n', projectPath: '/w/app' });
    expect(p).toContain('on branch child/n');
    expect(p).toContain('do not modify the main checkout at /w/app');
  });
});

describe('worktrees on a real repository', () => {
  let repo = '';
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' }).toString();
  beforeAll(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-wt-test-')));
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'init');
  });
  afterAll(() => { fs.rmSync(repo, { recursive: true, force: true }); });

  it('creates a worktree on its own branch and keeps it out of git status', async () => {
    const wt = await createWorktree(repo, repo, 'Draft tests');
    expect(wt.branch).toBe(`child/${wt.name}`);
    expect(fs.existsSync(path.join(wt.path, 'a.txt'))).toBe(true);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(await worktreeStatus(repo, wt.name)).toEqual({ name: wt.name, branch: wt.branch, ahead: 0, dirty: 0 });
    // clean and nothing to merge: goes away, branch too
    expect(await removeWorktreeIfClean(repo, wt.name)).toEqual({ removed: true });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(git(repo, 'branch', '--list', wt.branch).trim()).toBe('');
  });

  it('keeps a worktree that has uncommitted or unmerged work', async () => {
    const wt = await createWorktree(repo, repo, 'Edit a');
    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'two\n');
    expect(await worktreeStatus(repo, wt.name)).toMatchObject({ ahead: 0, dirty: 1 });
    expect(await removeWorktreeIfClean(repo, wt.name)).toMatchObject({ removed: false, reason: '1 uncommitted file' });
    git(wt.path, 'commit', '-q', '-am', 'edit');
    expect(await worktreeStatus(repo, wt.name)).toMatchObject({ ahead: 1, dirty: 0 });
    const kept = await removeWorktreeIfClean(repo, wt.name);
    expect(kept.removed).toBe(false);
    expect(kept.reason).toContain("1 commit that isn't merged");
    // once merged, nothing is lost by removing it
    git(repo, 'merge', '-q', wt.branch);
    expect(await removeWorktreeIfClean(repo, wt.name)).toEqual({ removed: true });
  });

  it('branches a child of a child from the parent worktree, not from main', async () => {
    const parent = await createWorktree(repo, repo, 'Parent');
    fs.writeFileSync(path.join(parent.path, 'p.txt'), 'p\n');
    git(parent.path, 'add', '-A'); git(parent.path, 'commit', '-q', '-m', 'p');
    const child = await createWorktree(repo, parent.path, 'Grandchild');
    expect(fs.existsSync(path.join(child.path, 'p.txt'))).toBe(true);
  });

  it('refuses outside a git repository, saying why', async () => {
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-wt-plain-')));
    await expect(createWorktree(plain, plain, 'x')).rejects.toThrow(/not a git repository/);
    fs.rmSync(plain, { recursive: true, force: true });
  });
});

describe('sessions of a removed worktree', () => {
  it('reads the working directory from the start of a transcript', () => {
    const head = '{"type":"session-owner","sessionId":"s"}\n{"type":"user","cwd":"/p/.claude/worktrees/a b\\"c","x":1}\n';
    expect(cwdInTranscript(head)).toBe('/p/.claude/worktrees/a b"c');
    expect(cwdInTranscript('{"type":"session-owner"}')).toBeNull();
  });

  it('picks the project directories of worktrees that are not there any more', () => {
    const dirs = [
      '-Users-me-Code-me-github-com',
      '-Users-me-Code-me-github-com--claude-worktrees-01-cu9n',
      '-Users-me-Code-me-github-com--claude-worktrees-kept',
      '-Users-me-Code-other--claude-worktrees-x',
    ];
    expect(worktreeTranscriptDirs('/Users/me/Code/me.github.com', dirs, ['kept'])).toEqual(['-Users-me-Code-me-github-com--claude-worktrees-01-cu9n']);
  });

  it('finds a removed worktree from its transcripts, and not one that still exists', async () => {
    const tmp = await realPath(await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'gone-wt-')));
    try {
      const project = nodePath.join(tmp, 'proj');
      const home = nodePath.join(tmp, 'home');
      await fsp.mkdir(nodePath.join(project, '.claude', 'worktrees', 'kept'), { recursive: true });
      const write = async (cwd: string, lines: string[]) => {
        const dir = nodePath.join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(nodePath.join(dir, 'aaaaaaaa-0000.jsonl'), lines.join('\n') + '\n');
      };
      const gone = nodePath.join(project, '.claude', 'worktrees', 'old-one');
      await write(gone, ['{"type":"session-owner"}', JSON.stringify({ type: 'user', cwd: gone })]);
      const kept = nodePath.join(project, '.claude', 'worktrees', 'kept');
      await write(kept, [JSON.stringify({ type: 'user', cwd: kept })]);
      // Same directory name as a worktree would give, but it ran elsewhere.
      await write(nodePath.join(project, '.claude', 'worktrees', 'odd'), [JSON.stringify({ type: 'user', cwd: '/somewhere/else' })]);
      expect(await goneWorktrees(project, home)).toEqual([{ name: 'old-one', cwd: gone }]);
      // Put back: no longer gone.
      await fsp.mkdir(gone, { recursive: true });
      expect(await goneWorktrees(project, home)).toEqual([]);
    } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
  });
});

// Model: entity Project.extraPaths — a worktree in every repository of a
// project of several folders.
describe('worktrees across a project of several repositories', async () => {
  const { sessionExtraDirs, folderWorktreeStatuses } = await import('../worktrees.js');
  let root = '';
  let web = '';
  let api = '';
  let docs = '';
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' }).toString();
  const mkRepo = (dir: string) => {
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.txt'), `${path.basename(dir)}\n`);
    git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init');
  };
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-wt-multi-')));
    web = path.join(root, 'web'); api = path.join(root, 'api'); docs = path.join(root, 'docs');
    mkRepo(web); mkRepo(api);
    fs.mkdirSync(docs); // not a repository: shared as it is
  });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('makes a worktree of the same name and branch in each repository, not in plain folders', async () => {
    const wt = await createWorktree(web, web, 'Both sides', [api, docs]);
    expect(wt.folders).toEqual([{ folder: api, path: path.join(api, '.claude/worktrees', wt.name), branch: wt.branch }]);
    expect(git(api, 'rev-parse', '--abbrev-ref', wt.branch).trim()).toBe(wt.branch);
    expect(fs.readFileSync(path.join(wt.folders[0].path, 'a.txt'), 'utf8')).toBe('api\n');
    expect(git(api, 'status', '--porcelain')).toBe('');
    // A session in the worktree gets the other worktree, and the plain folder as is.
    expect(await sessionExtraDirs(web, [api, docs], wt.path)).toEqual([wt.folders[0].path, docs]);
    expect(await sessionExtraDirs(web, [api, docs], web)).toEqual([api, docs]);
    expect(await removeWorktreeIfClean(web, wt.name, [api, docs])).toEqual({ removed: true });
    expect(fs.existsSync(wt.folders[0].path)).toBe(false);
    expect(git(api, 'branch', '--list', wt.branch).trim()).toBe('');
  });

  it('keeps all of them while any has work, and the report names it', async () => {
    const wt = await createWorktree(web, web, 'Api only', [api]);
    fs.writeFileSync(path.join(wt.folders[0].path, 'a.txt'), 'changed\n');
    const kept = await removeWorktreeIfClean(web, wt.name, [api]);
    expect(kept).toEqual({ removed: false, reason: '1 uncommitted file in api' });
    expect(fs.existsSync(wt.path)).toBe(true);
    git(wt.folders[0].path, 'commit', '-q', '-am', 'api change');
    const main = (await worktreeStatus(web, wt.name))!;
    const more = await folderWorktreeStatuses([api], wt.name);
    expect(more).toEqual([{ folder: 'api', status: { name: wt.name, branch: wt.branch, ahead: 1, dirty: 0 } }]);
    const note = worktreeNote(main, more);
    expect(note).toContain('- project: .claude/worktrees/');
    expect(note).toContain('- api: .claude/worktrees/');
    expect(note).toContain(`merge or cherry-pick branch ${wt.branch} into your branch in api.`);
    expect((await removeWorktreeIfClean(web, wt.name, [api])).reason).toMatch(/in api has 1 commit/);
  });

  it('the preface sends the child to the other worktrees', () => {
    const text = worktreePreface({ path: '/w/web/.claude/worktrees/x', branch: 'child/x', projectPath: '/w/web', folders: [{ folder: '/w/api', path: '/w/api/.claude/worktrees/x' }] });
    expect(text).toContain('/w/api/.claude/worktrees/x (instead of /w/api)');
    expect(text).toContain('or the original folders');
  });
});
