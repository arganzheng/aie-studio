import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// Model: server.GitCode — connect a GitCode account (OAuth web flow, tokens
// that run out and are refreshed), list its repositories, clone the chosen
// ones and add them as one project.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-gitcode-')));
const cfg = path.join(tmp, 'config');
const cloneRoot = path.join(tmp, 'code');
const remotes = path.join(tmp, 'remotes');
process.env.REMOTE_IDE_CONFIG_DIR = cfg;
fs.mkdirSync(cfg, { recursive: true });

vi.mock('../auth.js', () => ({ getUserId: () => 'u1' }));
vi.mock('../store.js', () => ({
  getSettings: async () => ({ githubCloneDir: cloneRoot }),
  addProject: async (_uid: string, input: any) => ({ id: 'p1', name: input.name ?? 'x', path: input.paths[0], extraPaths: input.paths.slice(1), createdAt: 1 }),
}));

const gc = await import('../gitcode.js');
const hosts = await import('../git-hosts.js');
const tokenPath = path.join(cfg, 'users', 'u1', 'gitcode.json');

// A fake gitcode.com + api.gitcode.com. 150 repositories: two pages.
let fake: http.Server;
let base = '';
const seen: { url: string; auth?: string; body: string }[] = [];
let refreshes = 0;
const repo = (i: number) => ({ full_name: `coder/r${i}`, path: `r${i}`, name: `R ${i}`, namespace: { path: 'coder' }, private: i === 0, public: i !== 0, default_branch: 'master', description: i === 0 ? 'first' : '' });
beforeAll(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ url: req.url!, auth: req.headers.authorization, body });
      res.setHeader('Content-Type', 'application/json');
      const u = new URL(req.url!, 'http://x');
      if (u.pathname === '/oauth/token') {
        const form = new URLSearchParams(body);
        if (u.searchParams.get('grant_type') === 'authorization_code') {
          if (u.searchParams.get('code') !== 'good' || form.get('client_secret') !== 'sec') { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant' })); }
          return res.end(JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 1296000, scope: 'all_projects all_repository' }));
        }
        if (u.searchParams.get('grant_type') === 'refresh_token' && u.searchParams.get('refresh_token') === 'ref-1') {
          refreshes++;
          return res.end(JSON.stringify({ access_token: 'tok-2', refresh_token: 'ref-2', expires_in: 1296000 }));
        }
        res.statusCode = 401; return res.end(JSON.stringify({ error: 'invalid_grant' }));
      }
      const ok = req.headers.authorization === 'Bearer tok-1' || req.headers.authorization === 'Bearer tok-2';
      if (u.pathname.startsWith('/api/v5/') && !ok) { res.statusCode = 401; return res.end('{}'); }
      if (u.pathname === '/api/v5/user') return res.end(JSON.stringify({ login: 'coder', name: 'Coder' }));
      if (u.pathname === '/api/v5/user/repos') {
        const page = Number(u.searchParams.get('page'));
        const all = Array.from({ length: 150 }, (_, i) => repo(i));
        return res.end(JSON.stringify(all.slice((page - 1) * 100, page * 100)));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.AIE_GITCODE_WEB = base;
  process.env.AIE_GITCODE_API = base;
  fs.writeFileSync(gc.GITCODE_OAUTH_APP_FILE, JSON.stringify({ clientId: 'cid', clientSecret: 'sec' }));
});
afterAll(() => { fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function app() {
  const { default: Fastify } = await import('fastify');
  const a = Fastify();
  gc.registerGitCodeRoutes(a);
  return a;
}

describe('pure helpers', () => {
  it('gitcodeRepo: GitCode fields into ours, private as boolean or number', () => {
    expect(gc.gitcodeRepo(repo(0))).toEqual({ fullName: 'coder/r0', name: 'r0', owner: 'coder', private: true, description: 'first', defaultBranch: 'master', pushedAt: null });
    expect(gc.gitcodeRepo({ full_name: 'a/b', private: 0, public: 1 })!.private).toBe(false);
    expect(gc.gitcodeRepo({ full_name: 'a/b', private: 1 })!.private).toBe(true);
    expect(gc.gitcodeRepo({})).toBeNull();
  });
  it('remoteMatches against gitcode.com', () => {
    expect(hosts.remoteMatches('https://gitcode.com/coder/r1.git', 'coder/r1', 'gitcode.com')).toBe(true);
    expect(hosts.remoteMatches('git@gitcode.com:coder/r1.git', 'coder/r1', 'gitcode.com')).toBe(true);
    expect(hosts.remoteMatches('https://github.com/coder/r1.git', 'coder/r1', 'gitcode.com')).toBe(false);
    expect(hosts.remoteMatches('https://gitcodeXcom/coder/r1.git', 'coder/r1', 'gitcode.com')).toBe(false);
  });
  it('isFullName takes underscores and dots in the owner', () => {
    expect(hosts.isFullName('my_org.cn/repo_1')).toBe(true);
    expect(hosts.isFullName('../x')).toBe(false);
  });
  it('defaultProjectName: names joined with +, owner/name when owners differ', () => {
    expect(hosts.defaultProjectName(['a/web'])).toBe('web');
    expect(hosts.defaultProjectName(['a/web', 'a/api', 'A/docs'])).toBe('web+api+docs');
    expect(hosts.defaultProjectName(['a/web', 'b/api'])).toBe('a/web+b/api');
  });
  it('needsRefresh: only tokens that run out within a day', () => {
    const now = 1_000_000_000;
    expect(hosts.needsRefresh({}, now)).toBe(false);
    expect(hosts.needsRefresh({ expiresAt: now + 2 * 86_400_000 }, now)).toBe(false);
    expect(hosts.needsRefresh({ expiresAt: now + 3_600_000 }, now)).toBe(true);
  });
});

describe('OAuth web flow', () => {
  it('connect → GitCode authorize → callback stores the token with its expiry', async () => {
    const a = await app();
    expect((await a.inject({ url: '/api/gitcode/status' })).json()).toMatchObject({ configured: true, connected: false, manageUrl: null });
    const r = await a.inject({ url: '/api/gitcode/connect', headers: { host: 'aies.example', 'x-forwarded-proto': 'https' } });
    expect(r.statusCode).toBe(302);
    const loc = new URL(r.headers.location as string);
    expect(loc.origin + loc.pathname).toBe(`${base}/oauth/authorize`);
    expect(loc.searchParams.get('client_id')).toBe('cid');
    expect(loc.searchParams.get('response_type')).toBe('code');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://aies.example/api/gitcode/callback');
    const state = loc.searchParams.get('state')!;

    // A GitHub state is no good here, nor a forged one.
    expect((await a.inject({ url: '/api/gitcode/callback?code=good&state=forged' })).headers.location).toMatch(/^\/\?gitcode=error/);

    const cb = await a.inject({ url: `/api/gitcode/callback?code=good&state=${state}` });
    expect(cb.headers.location).toBe('/?gitcode=connected');
    const exchange = seen.find((s) => s.url.startsWith('/oauth/token?grant_type=authorization_code'))!;
    // The secret travels in the body, not in the URL.
    expect(exchange.url).not.toMatch(/sec/);
    expect(new URLSearchParams(exchange.body).get('client_secret')).toBe('sec');
    expect(fs.statSync(tokenPath).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    expect(saved).toMatchObject({ token: 'tok-1', refreshToken: 'ref-1', login: 'coder' });
    expect(saved.expiresAt).toBeGreaterThan(Date.now() + 14 * 86_400_000);
    expect((await a.inject({ url: '/api/gitcode/status' })).json()).toMatchObject({ connected: true, login: 'coder' });
  });

  it('lists all pages of repositories', async () => {
    const a = await app();
    const r = (await a.inject({ url: '/api/gitcode/repos?fresh=1' })).json();
    expect(r.login).toBe('coder');
    expect(r.repos).toHaveLength(150);
    expect(r.repos[0]).toMatchObject({ fullName: 'coder/r0', private: true, dir: path.join(cloneRoot, 'r0'), local: null });
  });

  it('refreshes a token about to run out, once, and keeps using the new one', async () => {
    const t = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    fs.writeFileSync(tokenPath, JSON.stringify({ ...t, expiresAt: Date.now() + 60_000 }));
    const a = await app();
    const [s1, s2] = await Promise.all([a.inject({ url: '/api/gitcode/status' }), a.inject({ url: '/api/gitcode/repos?fresh=1' })]);
    expect(s1.json().connected).toBe(true);
    expect(s2.statusCode).toBe(200);
    expect(refreshes).toBe(1);
    const saved = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    expect(saved).toMatchObject({ token: 'tok-2', refreshToken: 'ref-2', login: 'coder' });
    expect(saved.expiresAt).toBeGreaterThan(Date.now() + 14 * 86_400_000);
  });

  it('an expired token that cannot be refreshed disconnects', async () => {
    fs.writeFileSync(tokenPath, JSON.stringify({ token: 'old', refreshToken: 'bad', login: 'coder', expiresAt: Date.now() - 1000 }));
    const a = await app();
    expect((await a.inject({ url: '/api/gitcode/status' })).json().connected).toBe(false);
    expect(fs.existsSync(tokenPath)).toBe(false);
  });
});

describe('clone into one project', () => {
  it('clones with the token as oauth2 basic auth, none of it left in .git/config', async () => {
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, JSON.stringify({ token: 'tok-2', login: 'coder', expiresAt: Date.now() + 10 * 86_400_000 }), { mode: 0o600 });
    const work = path.join(tmp, 'work');
    execFileSync('git', ['init', '-q', '-b', 'master', work]);
    fs.writeFileSync(path.join(work, 'README.md'), '# r1\n');
    execFileSync('git', ['-C', work, 'add', '-A']);
    execFileSync('git', ['-C', work, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
    execFileSync('git', ['clone', '-q', '--bare', work, path.join(remotes, 'coder/r1.git')]);
    process.env.AIE_GITCODE_WEB = `file://${remotes}`;
    const a = await app();
    const start = await a.inject({ method: 'POST', url: '/api/gitcode/clone', payload: { repos: ['coder/r1'] } });
    expect(start.statusCode).toBe(200);
    let job: any;
    for (let i = 0; i < 100; i++) {
      job = (await a.inject({ url: `/api/gitcode/clone/${start.json().id}` })).json();
      if (job.state !== 'running') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    process.env.AIE_GITCODE_WEB = base;
    expect(job.state).toBe('done');
    expect(job.project).toMatchObject({ name: 'r1', path: path.join(cloneRoot, 'r1') });
    expect(fs.readFileSync(path.join(cloneRoot, 'r1', '.git', 'config'), 'utf8')).not.toMatch(/extraheader|tok-2|AUTHORIZATION/i);
  });
});
