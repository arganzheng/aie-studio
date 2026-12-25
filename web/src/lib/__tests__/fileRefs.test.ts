import { beforeEach, describe, expect, it, vi } from 'vitest';

const statFile = vi.hoisted(() => vi.fn());
vi.mock('../../api', () => ({ statFile }));
import { candidates, codeTarget, docLink, firstExisting, firstLine, knownExisting, looksLikeFile } from '../fileRefs';

describe('inline code that names a file', () => {
  it('accepts paths, with or without a line', () => {
    for (const s of ['src/App.tsx', 'README.md', '/repo/a b/方案.md', 'docs/总体方案-v3.3.md', 'a.ts:12', 'a.ts#L3-L9', 'web/Dockerfile', './x/.env'])
      expect(looksLikeFile(s), s).toBe(true);
  });
  it('rejects code, commands, versions and URLs', () => {
    for (const s of ['.item()', 'node a.ts', 'v3.3', '1.2.3', 'https://a.com/x.md', '*.ts', '~/x.md', '--config=a.json', 'main', 'src/components', 'a.ts\nb.ts', '@scope/a.js'])
      expect(looksLikeFile(s), s).toBe(false);
  });
  it('resolves to a project path and line', () => {
    expect(codeTarget('/repo/src/a.ts:12-20', '/repo', [])).toEqual({ rel: 'src/a.ts', line: 12 });
    expect(codeTarget('/elsewhere/a.ts', '/repo', [])).toBeNull();
    expect(firstLine(undefined)).toBeUndefined();
  });
});

describe('candidates', () => {
  it('looks in the session worktree first, for relative paths only', () => {
    const wt = '.claude/worktrees/x';
    expect(candidates('a.ts', 'a.ts', '')).toEqual(['a.ts']);
    expect(candidates('a.ts', 'a.ts', wt)).toEqual([`${wt}/a.ts`, 'a.ts']);
    expect(candidates('/repo/a.ts', 'a.ts', wt)).toEqual(['a.ts']);
    expect(candidates(`${wt}/a.ts`, `${wt}/a.ts`, wt)).toEqual([`${wt}/a.ts`]);
  });
});

describe('firstExisting', () => {
  beforeEach(() => statFile.mockReset());
  it('skips what is missing or a folder, and asks once', async () => {
    statFile.mockImplementation(async (_p: string, rel: string) => {
      if (rel === 'gone.md') throw new Error('404');
      return { isDir: rel === 'dir.d' };
    });
    expect(await firstExisting('p', ['gone.md', 'dir.d', 'here.md'])).toBe('here.md');
    expect(await firstExisting('p', ['here.md'])).toBe('here.md');
    expect(statFile).toHaveBeenCalledTimes(3);
    expect(knownExisting('p', ['here.md'])).toBe('here.md');
    expect(knownExisting('p', ['gone.md', 'here.md'])).toBeNull();
  });
});

describe('docLink', () => {
  it('is relative to the file it is in', () => {
    expect(docLink('docs/a/plan.md', '../img/x%20y.svg')).toEqual({ kind: 'file', rel: 'docs/img/x y.svg', line: undefined });
    expect(docLink('plan.md', 'src/a.ts#L7')).toEqual({ kind: 'file', rel: 'src/a.ts', line: 7 });
    expect(docLink('../other/plan.md', 'x.md')).toEqual({ kind: 'file', rel: '../other/x.md', line: undefined });
  });
  it('leaves the rest external or inert', () => {
    expect(docLink('a.md', 'https://x.y')).toEqual({ kind: 'external', href: 'https://x.y' });
    for (const h of ['#top', '/abs', 'javascript:alert(1)', '', undefined]) expect(docLink('a.md', h).kind).toBe('inert');
  });
});
