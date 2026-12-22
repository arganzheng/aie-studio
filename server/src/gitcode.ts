import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import * as hosts from './git-hosts.js';
import { CONFIG_DIR, hostFetch, type GitHost, type Grant, type OAuthApp, type RemoteRepo } from './git-hosts.js';

// Model: server.GitCode — the GitCode (gitcode.com) side of server.GitHosts.
// An OAuth app (web flow, https://docs.gitcode.com/docs/apis/oauth); its
// tokens run out after about 15 days and come with a refresh token. The API
// is Gitee-style v5 on api.gitcode.com. Personal repositories only.

export const GITCODE_OAUTH_APP_FILE = path.join(CONFIG_DIR, 'gitcode-oauth.json');
const GITCODE_WEB = () => process.env.AIE_GITCODE_WEB || 'https://gitcode.com';
const GITCODE_API = () => process.env.AIE_GITCODE_API || 'https://api.gitcode.com';
const MAX_REPO_PAGES = 10;
const PER_PAGE = 100;

export function gitcodeAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', state });
  return `${GITCODE_WEB()}/oauth/authorize?${q}`;
}

// Token endpoint: the parameters go in the query, the secret in the form body.
async function tokenRequest(query: Record<string, string>, form: Record<string, string>): Promise<Grant> {
  const r = await fetch(`${GITCODE_WEB()}/oauth/token?${new URLSearchParams(query)}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'aie-studio' },
    body: new URLSearchParams(form).toString(),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error_message || j.message || j.error || `HTTP ${r.status}`);
  return {
    token: String(j.access_token),
    refreshToken: typeof j.refresh_token === 'string' ? j.refresh_token : undefined,
    expiresIn: Number(j.expires_in) > 0 ? Number(j.expires_in) : undefined,
    scope: typeof j.scope === 'string' ? j.scope : undefined,
  };
}

const api = (token: string, pathAndQuery: string) => hostFetch('GitCode', `${GITCODE_API()}/api/v5${pathAndQuery}`, {
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'aie-studio' },
});

// Pure: one repository as GitCode lists it, in our shape. `private` comes as
// a boolean or a number.
export function gitcodeRepo(r: any): RemoteRepo | null {
  const fullName = typeof r?.full_name === 'string' ? r.full_name : typeof r?.path_with_namespace === 'string' ? r.path_with_namespace : null;
  if (!fullName) return null;
  const [owner, name] = fullName.split('/');
  return {
    fullName,
    name: String(r.path ?? name),
    owner: String(r.namespace?.path ?? r.owner?.login ?? owner),
    private: r.private === true || r.private === 1 || r.public === false || r.public === 0,
    description: r.description || null,
    defaultBranch: r.default_branch || 'main',
    pushedAt: r.pushed_at ?? r.updated_at ?? null,
  };
}

export const gitcode: GitHost = {
  id: 'gitcode',
  label: 'GitCode',
  web: GITCODE_WEB,
  hostname: 'gitcode.com',
  oauthFile: GITCODE_OAUTH_APP_FILE,
  authorizeUrl: gitcodeAuthorizeUrl,
  exchange: (app: OAuthApp, code: string, redirectUri: string) =>
    tokenRequest({ grant_type: 'authorization_code', code, client_id: app.clientId }, { client_secret: app.clientSecret, redirect_uri: redirectUri }),
  refresh: (app: OAuthApp, refreshToken: string) =>
    tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }, { client_id: app.clientId, client_secret: app.clientSecret }),
  async login(token) {
    const { body } = await api(token, '/user');
    return String(body?.login ?? body?.username ?? '');
  },
  async listRepos(token) {
    const all: RemoteRepo[] = [];
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const { body } = await api(token, `/user/repos?type=owner&sort=updated&per_page=${PER_PAGE}&page=${page}`);
      if (!Array.isArray(body)) break;
      for (const r of body) { const x = gitcodeRepo(r); if (x) all.push(x); }
      if (body.length < PER_PAGE) break;
    }
    return all;
  },
  gitUser: 'oauth2',
  manageUrl: () => null,
};

export function registerGitCodeRoutes(app: FastifyInstance) {
  hosts.registerGitHostRoutes(app, gitcode);
}
