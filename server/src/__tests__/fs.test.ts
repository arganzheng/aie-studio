import { describe, expect, it } from 'vitest';
import { lookupMime, planBrowseMkdir, planDelete, planMkdir, planMove, planUpload, resolveBrowsePath, resolveRel } from '../fs.js';

describe('lookupMime', () => {
  it('treats TypeScript as text, not MPEG transport stream', () => {
    expect(lookupMime('/p/src/index.ts')).toBe('text/typescript');
    expect(lookupMime('/p/src/App.tsx')).toBe('text/tsx');
    expect(lookupMime('/p/src/x.mts')).toBe('text/typescript');
  });

  it('overrides other misleading or unknown source extensions', () => {
    expect(lookupMime('/p/main.rs')).toBe('text/x-rust');
    expect(lookupMime('/p/main.py')).toBe('text/x-python');
    expect(lookupMime('/p/main.go')).toBe('text/x-go');
    expect(lookupMime('/p/run.zsh')).toBe('text/x-shellscript');
  });

  it('recognises common extensionless / dot config files as text', () => {
    expect(lookupMime('/p/Dockerfile')).toBe('text/plain');
    expect(lookupMime('/p/Dockerfile.dev')).toBe('text/plain');
    expect(lookupMime('/p/.env.local')).toBe('text/plain');
    expect(lookupMime('/p/Makefile')).toBe('text/plain');
  });

  it('falls through to mime-types for everything else', () => {
    expect(lookupMime('/p/logo.png')).toBe('image/png');
    expect(lookupMime('/p/clip.mp4')).toBe('video/mp4');
    expect(lookupMime('/p/data.json')).toBe('application/json');
    expect(lookupMime('/p/blob.unknownext')).toBe('application/octet-stream');
  });
});

describe('resolveRel', () => {
  it('pins relative paths under the root and tolerates leading slashes', () => {
    expect(resolveRel('/p', 'a/b.txt')).toBe('/p/a/b.txt');
    expect(resolveRel('/p', '/a/b.txt')).toBe('/p/a/b.txt');
    expect(resolveRel('/p', '')).toBe('/p');
  });

  it('rejects escapes with a 400', () => {
    expect(() => resolveRel('/p', '../x')).toThrow(/escapes/);
    expect(() => resolveRel('/p', 'a/../../x')).toThrow(/escapes/);
    // Sibling that merely shares the root as a string prefix is still outside.
    expect(() => resolveRel('/p', '../p2/x')).toThrow(/escapes/);
  });
});

// Model: server.MoveEntry rule-407 / rule-409.
describe('planMove', () => {
  it('plans a rename within the same directory', () => {
    const plan = planMove('/p', 'docs/a.md', 'docs/b.md');
    expect(plan).toEqual({
      fromAbs: '/p/docs/a.md',
      toAbs: '/p/docs/b.md',
      fromRel: 'docs/a.md',
      toRel: 'docs/b.md',
    });
  });

  it('plans a move into another directory and normalises the returned paths', () => {
    const plan = planMove('/p', '/docs//a.md', 'archive/./a.md');
    expect(plan.fromRel).toBe('docs/a.md');
    expect(plan.toRel).toBe('archive/a.md');
  });

  it('refuses to move the project root or onto it', () => {
    expect(() => planMove('/p', '', 'x')).toThrow(/project root/);
    expect(() => planMove('/p', 'x', '')).toThrow(/project root/);
  });

  it('refuses escapes on either side', () => {
    expect(() => planMove('/p', '../x', 'y')).toThrow(/escapes/);
    expect(() => planMove('/p', 'x', '../y')).toThrow(/escapes/);
  });

  it('refuses no-op and into-itself moves', () => {
    expect(() => planMove('/p', 'a', 'a')).toThrow(/same/);
    expect(() => planMove('/p', 'a', 'a/b')).toThrow(/into itself/);
    expect(() => planMove('/p', 'a', 'a/b/c')).toThrow(/into itself/);
    // A sibling whose name merely extends the source name is fine.
    expect(planMove('/p', 'a', 'ab').toRel).toBe('ab');
  });
});

// Model: server.MakeDir rule-414.
describe('planMkdir', () => {
  it('resolves and normalises the new directory path', () => {
    expect(planMkdir('/p', 'docs/new')).toEqual({ abs: '/p/docs/new', rel: 'docs/new' });
    expect(planMkdir('/p', '/new//')).toEqual({ abs: '/p/new', rel: 'new' });
  });

  it('refuses the root and escapes', () => {
    expect(() => planMkdir('/p', '')).toThrow(/project root/);
    expect(() => planMkdir('/p', 'a/..')).toThrow(/project root/);
    expect(() => planMkdir('/p', '../x')).toThrow(/escapes/);
  });
});

// Model: server.UploadFile rule-448.
describe('planUpload', () => {
  it('joins dir and name under the root and normalises the returned path', () => {
    expect(planUpload('/p', 'docs', 'a.md')).toEqual({ dirAbs: '/p/docs', abs: '/p/docs/a.md', rel: 'docs/a.md' });
    expect(planUpload('/p', '', 'a.md').rel).toBe('a.md');
    expect(planUpload('/p', '/docs//', 'a.md').rel).toBe('docs/a.md');
  });

  it('refuses escapes in the directory', () => {
    expect(() => planUpload('/p', '../x', 'a.md')).toThrow(/escapes/);
  });

  it('refuses anything but a plain basename', () => {
    expect(() => planUpload('/p', '', '')).toThrow(/invalid file name/);
    expect(() => planUpload('/p', '', '.')).toThrow(/invalid file name/);
    expect(() => planUpload('/p', '', '..')).toThrow(/invalid file name/);
    expect(() => planUpload('/p', '', 'sub/a.md')).toThrow(/invalid file name/);
    expect(() => planUpload('/p', '', '../a.md')).toThrow(/invalid file name/);
  });
});

// Model: server.DeleteEntry rule-456.
describe('planDelete', () => {
  it('normalises the path under the root', () => {
    expect(planDelete('/p', '/docs//a.md')).toEqual({ abs: '/p/docs/a.md', rel: 'docs/a.md' });
  });

  it('refuses the root and escapes', () => {
    expect(() => planDelete('/p', '')).toThrow(/project root/);
    expect(() => planDelete('/p', '.')).toThrow(/project root/);
    expect(() => planDelete('/p', '../x')).toThrow(/escapes/);
  });
});

describe('resolveBrowsePath', () => {
  const home = '/home/me';
  it('defaults to home', () => {
    expect(resolveBrowsePath(undefined, home)).toBe(home);
    expect(resolveBrowsePath('  ', home)).toBe(home);
  });
  it('expands ~', () => {
    expect(resolveBrowsePath('~', home)).toBe(home);
    expect(resolveBrowsePath('~/Code/x', home)).toBe('/home/me/Code/x');
  });
  it('normalizes absolute paths', () => {
    expect(resolveBrowsePath('/a/b/../c/', home)).toBe('/a/c');
    expect(resolveBrowsePath('/', home)).toBe('/');
  });
  it('rejects relative paths', () => {
    expect(() => resolveBrowsePath('Code', home)).toThrow(/absolute/);
    expect(() => resolveBrowsePath('~user/x', home)).toThrow(/absolute/);
  });
});

describe('planBrowseMkdir', () => {
  const home = '/home/me';
  it('resolves ~ and absolute paths', () => {
    expect(planBrowseMkdir('~/Code/new', home)).toBe('/home/me/Code/new');
    expect(planBrowseMkdir('/srv/app/', home)).toBe('/srv/app');
  });
  it('requires a path', () => {
    expect(() => planBrowseMkdir('', home)).toThrow(/required/);
    expect(() => planBrowseMkdir(undefined, home)).toThrow(/required/);
  });
  it('rejects relative paths, the root and dot-names', () => {
    expect(() => planBrowseMkdir('Code/new', home)).toThrow(/absolute/);
    expect(() => planBrowseMkdir('/', home)).toThrow(/root/);
    expect(() => planBrowseMkdir('~/Code/.hidden', home)).toThrow(/cannot start/);
  });
});

// Model: entity Project.extraPaths — the other folders are addressed
// relative to the primary root.
describe('resolveRel / plans with extra folders', () => {
  const root = '/w/a';
  const extras = ['/w/b', '/x/c'];
  it('accepts paths under an extra folder, still refuses other escapes', () => {
    expect(resolveRel(root, '../b/src/x.ts', extras)).toBe('/w/b/src/x.ts');
    expect(resolveRel(root, '../../x/c', extras)).toBe('/x/c');
    expect(() => resolveRel(root, '../bb/x', extras)).toThrow(/escapes/);
    expect(() => resolveRel(root, '../b/x')).toThrow(/escapes/);
  });
  it('treats an extra folder itself like the project root', () => {
    expect(() => planDelete(root, '../b', extras)).toThrow(/project root/);
    expect(() => planMkdir(root, '../b', extras)).toThrow(/project root/);
    expect(() => planMove(root, '../b', '../b2', extras)).toThrow();
    expect(planMove(root, '../b/x', '../b/y', extras)).toMatchObject({ fromRel: '../b/x', toRel: '../b/y' });
    expect(planUpload(root, '../b/d', 'f.txt', extras)).toMatchObject({ abs: '/w/b/d/f.txt', rel: '../b/d/f.txt' });
  });
});
