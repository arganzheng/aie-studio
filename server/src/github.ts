import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import * as hosts from './git-hosts.js';
import { CONFIG_DIR, hostFetch, type GitHost, type RemoteRepo } from './git-hosts.js';

// Model: server.GitHub — the GitHub side of server.GitHosts: an OAuth App
// (web flow); tokens do not expire.

export const OAUTH_APP_FILE = path.join(CONFIG_DIR, 'github-oauth.json');
const GITHUB_WEB = () => process.env.AIE_GITHUB_WEB || 'https://github.com';
const GITHUB_API = () => process.env.AIE_GITHUB_API || 'https://api.github.com';
// What the token may do: list and clone private repositories (repo), and see
// the repositories of the organizations the user is in (read:org).
export const OAUTH_SCOPE = 'repo read:org';
const MAX_REPO_PAGES = 10;

export function authorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: OAUTH_SCOPE, state, allow_signup: 'false' });
  return `${GITHUB_WEB()}/login/oauth/authorize?${q}`;
}

const gh = (token: string, pathAndQuery: string) => hostFetch('GitHub', `${GITHUB_API()}${pathAndQuery}`, {
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aie-studio' },
});

export const github: GitHost = {
  id: 'github',
  label: 'GitHub',
  web: GITHUB_WEB,
  hostname: 'github.com',
  oauthFile: OAUTH_APP_FILE,
  authorizeUrl,
  async exchange(app, code, redirectUri) {
    const r = await fetch(`${GITHUB_WEB()}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'aie-studio' },
      body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: redirectUri }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error || `HTTP ${r.status}`);
    return { token: j.access_token, scope: String(j.scope ?? '') };
  },
  async login(token) {
    const { body } = await gh(token, '/user');
    return String(body?.login ?? '');
  },
  async listRepos(token) {
    const all: RemoteRepo[] = [];
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const { body, headers } = await gh(token, `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
      if (!Array.isArray(body)) break;
      for (const r of body) {
        if (typeof r?.full_name !== 'string') continue;
        all.push({
          fullName: r.full_name,
          name: String(r.name ?? r.full_name.split('/')[1]),
          owner: r.owner?.login ?? r.full_name.split('/')[0],
          private: !!r.private,
          description: r.description ?? null,
          defaultBranch: r.default_branch ?? 'main',
          pushedAt: r.pushed_at ?? null,
        });
      }
      const link = headers.get('link');
      if (!link || !/rel="next"/.test(link)) break;
    }
    return all;
  },
  gitUser: 'x-access-token',
  // Where the user grants this app access to an organization's repositories.
  manageUrl: (clientId) => `${GITHUB_WEB()}/settings/connections/applications/${clientId}`,
};

// GitHub-flavoured shorthands of the shared helpers.
export const { isFullName, planClones, lastProgress, expandHome, DEFAULT_CLONE_DIR } = hosts;
export const remoteMatches = (url: string, fullName: string) => hosts.remoteMatches(url, fullName, 'github.com');
export const callbackUrl = (headers: Record<string, string | string[] | undefined>, publicUrl?: string) => hosts.callbackUrl('github', headers, publicUrl);
export const localState = (dir: string, fullName: string) => hosts.localState(dir, fullName, 'github.com');

export function registerGitHubRoutes(app: FastifyInstance) {
  hosts.registerGitHostRoutes(app, github);
}
