import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// Model: server.GitHub — connect a GitHub account (OAuth web flow), list its
// repositories, clone the chosen ones and add them as one project.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-github-')));
const cfg = path.join(tmp, 'config');
const cloneRoot = path.join(tmp, 'code');
const remotes = path.join(tmp, 'remotes');
process.env.REMOTE_IDE_CONFIG_DIR = cfg;
fs.mkdirSync(cfg, { recursive: true });

const added: any[] = [];
vi.mock('../auth.js', () => ({ getUserId: () => 'u1' }));
vi.mock('../store.js', () => ({
  getSettings: async () => ({ githubCloneDir: cloneRoot }),
  addProject: async (_uid: string, input: any) => { const p = { id: 'p1', name: input.name ?? 'x', path: input.paths[0], extraPaths: input.paths.slice(1), createdAt: 1 }; added.push(p); return p; },
}));

const gh = await import('../github.js');

// A fake github.com + api.github.com.
let fake: http.Server;
let base = '';
const seen: any[] = [];
beforeAll(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/login/oauth/access_token') return res.end(JSON.stringify(JSON.parse(body).code === 'good' ? { access_token: 'tok-1', scope: 'repo,read:org' } : { error: 'bad_verification_code' }));
      if (req.url === '/user') return res.end(JSON.stringify({ login: 'octo' }));
      if (req.url?.startsWith('/user/repos')) {
        if (req.headers.authorization !== 'Bearer tok-1') { res.statusCode = 401; return res.end('{}'); }
        return res.end(JSON.stringify([
          { full_name: 'octo/web', name: 'web', owner: { login: 'octo' }, private: true, default_branch: 'main' },
          { full_name: 'octo/api', name: 'api', owner: { login: 'octo' }, private: false, default_branch: 'main' },
        ]));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.AIE_GITHUB_WEB = base;
  process.env.AIE_GITHUB_API = base;
  fs.writeFileSync(gh.OAUTH_APP_FILE, JSON.stringify({ clientId: 'cid', clientSecret: 'sec' }));
});
afterAll(() => { fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function app() {
  const { default: Fastify } = await import('fastify');
  const a = Fastify();
  gh.registerGitHubRoutes(a);
  return a;
}

describe('pure helpers', () => {
  it('remoteMatches: https, ssh, .git, case', () => {
    expect(gh.remoteMatches('https://github.com/Octo/Web.git\n', 'octo/web')).toBe(true);
    expect(gh.remoteMatches('git@github.com:octo/web', 'octo/web')).toBe(true);
    expect(gh.remoteMatches('ssh://git@github.com/octo/web.git', 'octo/web')).toBe(true);
    expect(gh.remoteMatches('https://x-access-token:t@github.com/octo/web', 'octo/web')).toBe(true);
    expect(gh.remoteMatches('https://github.com/octo/web2.git', 'octo/web')).toBe(false);
    expect(gh.remoteMatches('https://gitlab.com/octo/web.git', 'octo/web')).toBe(false);
  });
  it('isFullName refuses paths', () => {
    expect(gh.isFullName('octo/web.js')).toBe(true);
    for (const bad of ['octo', 'octo/../x', '../x/y', 'a/b/c', 'octo/..', 'octo/ web']) expect(gh.isFullName(bad)).toBe(false);
  });
  it('planClones: <root>/<name>, refusing two repos with one name', () => {
    expect(gh.planClones('/c', ['a/web', 'b/api'])).toEqual([{ fullName: 'a/web', dir: '/c/web' }, { fullName: 'b/api', dir: '/c/api' }]);
    expect(() => gh.planClones('/c', ['a/web', 'b/Web'])).toThrow(/both be cloned/);
  });
  it('callbackUrl: AIE_PUBLIC_URL, forwarded host, local http', () => {
    expect(gh.callbackUrl({ host: 'x' }, 'https://aies.example/')).toBe('https://aies.example/api/github/callback');
    expect(gh.callbackUrl({ host: '127.0.0.1:9991', 'x-forwarded-host': 'aies.example', 'x-forwarded-proto': 'https' }, '')).toBe('https://aies.example/api/github/callback');
    expect(gh.callbackUrl({ host: 'localhost:9996' }, '')).toBe('http://localhost:9996/api/github/callback');
    expect(gh.callbackUrl({ host: 'aies.example' }, '')).toBe('https://aies.example/api/github/callback');
  });
  it('lastProgress', () => {
    expect(gh.lastProgress('Cloning into x...\rReceiving objects:  10%\rReceiving objects:  45% (9/20)\r')).toBe('Receiving objects:  45% (9/20)');
    expect(gh.lastProgress('')).toBeUndefined();
  });
});

describe('OAuth web flow', () => {
  it('status before connecting', async () => {
    const a = await app();
    const r = await a.inject({ url: '/api/github/status' });
    expect(r.json()).toMatchObject({ configured: true, connected: false, login: null, cloneDir: cloneRoot });
  });

  it('connect → GitHub authorize → callback stores the token', async () => {
    const a = await app();
    const r = await a.inject({ url: '/api/github/connect', headers: { host: 'aies.example', 'x-forwarded-proto': 'https' } });
    expect(r.statusCode).toBe(302);
    const loc = new URL(r.headers.location as string);
    expect(loc.origin + loc.pathname).toBe(`${base}/login/oauth/authorize`);
    expect(loc.searchParams.get('client_id')).toBe('cid');
    expect(loc.searchParams.get('scope')).toBe('repo read:org');
    expect(loc.searchParams.get('redirect_uri')).toBe('https://aies.example/api/github/callback');
    const state = loc.searchParams.get('state')!;

    const bad = await a.inject({ url: `/api/github/callback?code=good&state=forged` });
    expect(bad.headers.location).toMatch(/^\/\?github=error/);

    const cb = await a.inject({ url: `/api/github/callback?code=good&state=${state}` });
    expect(cb.headers.location).toBe('/?github=connected');
    const exchange = seen.find((s) => s.url === '/login/oauth/access_token');
    expect(JSON.parse(exchange.body)).toMatchObject({ client_id: 'cid', client_secret: 'sec', code: 'good', redirect_uri: 'https://aies.example/api/github/callback' });
    const file = path.join(cfg, 'users', 'u1', 'github.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect((await a.inject({ url: '/api/github/status' })).json()).toMatchObject({ connected: true, login: 'octo' });

    // A state is good once.
    const again = await a.inject({ url: `/api/github/callback?code=good&state=${state}` });
    expect(again.headers.location).toMatch(/^\/\?github=error/);
  });

  it('lists repositories, marking ones already cloned or in the way', async () => {
    fs.mkdirSync(path.join(cloneRoot, 'web'), { recursive: true }); // in the way: not a clone
    const a = await app();
    const r = (await a.inject({ url: '/api/github/repos?fresh=1' })).json();
    expect(r.login).toBe('octo');
    expect(r.repos.map((x: any) => [x.fullName, x.private, x.local, x.dir])).toEqual([
      ['octo/web', true, 'conflict', path.join(cloneRoot, 'web')],
      ['octo/api', false, null, path.join(cloneRoot, 'api')],
    ]);
    fs.rmSync(path.join(cloneRoot, 'web'), { recursive: true });
  });
});

describe('clone into one project', () => {
  const makeRemote = (full: string) => {
    const work = path.join(tmp, 'work', full);
    fs.mkdirSync(work, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    fs.writeFileSync(path.join(work, 'README.md'), `# ${full}\n`);
    execFileSync('git', ['-C', work, 'add', '-A']);
    execFileSync('git', ['-C', work, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);
    execFileSync('git', ['clone', '-q', '--bare', work, path.join(remotes, `${full}.git`)]);
  };
  const waitJob = async (a: any, id: string) => {
    for (let i = 0; i < 100; i++) {
      const j = (await a.inject({ url: `/api/github/clone/${id}` })).json();
      if (j.state !== 'running') return j;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('job did not finish');
  };

  it('clones new ones, reuses an existing clone, then adds one project', async () => {
    makeRemote('octo/web');
    makeRemote('octo/api');
    // Clones come from file://<remotes>/<owner>/<repo>.git here.
    process.env.AIE_GITHUB_WEB = `file://${remotes}`;
    execFileSync('git', ['clone', '-q', path.join(remotes, 'octo/api.git'), path.join(cloneRoot, 'api')]);
    execFileSync('git', ['-C', path.join(cloneRoot, 'api'), 'remote', 'set-url', 'origin', 'git@github.com:octo/api.git']);
    const a = await app();
    const start = await a.inject({ method: 'POST', url: '/api/github/clone', payload: { repos: ['octo/web', 'octo/api'], name: 'Both' } });
    expect(start.statusCode).toBe(200);
    const job = await waitJob(a, start.json().id);
    process.env.AIE_GITHUB_WEB = base;
    expect(job.state).toBe('done');
    expect(job.repos.map((r: any) => r.state)).toEqual(['done', 'reused']);
    expect(fs.readFileSync(path.join(cloneRoot, 'web', 'README.md'), 'utf8')).toBe('# octo/web\n');
    // No token in the clone's config.
    expect(fs.readFileSync(path.join(cloneRoot, 'web', '.git', 'config'), 'utf8')).not.toMatch(/extraheader|tok-1|AUTHORIZATION/i);
    expect(job.project).toMatchObject({ name: 'Both', path: path.join(cloneRoot, 'web'), extraPaths: [path.join(cloneRoot, 'api')] });
  });

  it('refuses bad input and a folder in the way', async () => {
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/api/github/clone', payload: { repos: ['../etc'] } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/api/github/clone', payload: { repos: ['a/x', 'b/x'] } })).statusCode).toBe(400);
    fs.mkdirSync(path.join(cloneRoot, 'other'), { recursive: true });
    const start = await a.inject({ method: 'POST', url: '/api/github/clone', payload: { repos: ['octo/other'] } });
    const job = await waitJob(a, start.json().id);
    expect(job.state).toBe('error');
    expect(job.error).toMatch(/already exists and is not a clone/);
  });

  it('a revoked token disconnects', async () => {
    fs.writeFileSync(path.join(cfg, 'users', 'u1', 'github.json'), JSON.stringify({ token: 'revoked', login: 'octo' }));
    const a = await app();
    const r = await a.inject({ url: '/api/github/repos?fresh=1' });
    expect(r.statusCode).toBe(409);
    expect((await a.inject({ url: '/api/github/status' })).json().connected).toBe(false);
  });
});
