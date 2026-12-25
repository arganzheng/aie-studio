import { describe, expect, it } from 'vitest';
import { fallsBackToApp, forwardCookie, injectIntoHtml, injectJs, looksLikePage, pageTitle, parseLsof, previewTarget, rewriteLocation } from '../preview.js';

describe('previewTarget', () => {
  it('splits port and rest', () => {
    expect(previewTarget('/preview/5173/src/main.ts?t=1')).toEqual({ port: 5173, rest: '/src/main.ts?t=1', bare: false });
    expect(previewTarget('/preview/5173/')).toEqual({ port: 5173, rest: '/', bare: false });
    expect(previewTarget('/preview/5173')).toEqual({ port: 5173, rest: '/', bare: true });
    expect(previewTarget('/preview/5173?x=1')).toEqual({ port: 5173, rest: '/?x=1', bare: true });
  });
  it('refuses privileged and impossible ports and other paths', () => {
    expect(previewTarget('/preview/80/')).toBeNull();
    expect(previewTarget('/preview/70000/')).toBeNull();
    expect(previewTarget('/preview/abc/')).toBeNull();
    expect(previewTarget('/api/x')).toBeNull();
  });
});

describe('rewriteLocation', () => {
  it('keeps redirects under the prefix', () => {
    expect(rewriteLocation('/login', 3000)).toBe('/preview/3000/login');
    expect(rewriteLocation('/preview/3000/x', 3000)).toBe('/preview/3000/x');
    expect(rewriteLocation('http://localhost:3000/a?b=1', 3000)).toBe('/preview/3000/a?b=1');
    expect(rewriteLocation('http://127.0.0.1:3000/', 3000)).toBe('/preview/3000/');
    expect(rewriteLocation('https://github.com/login', 3000)).toBe('https://github.com/login');
    expect(rewriteLocation('//cdn.example.com/x', 3000)).toBe('//cdn.example.com/x');
    expect(rewriteLocation('relative', 3000)).toBe('relative');
  });
});

describe('fallsBackToApp', () => {
  it("opening a page: a preview's own link to /post.html comes back through index.html", () => {
    expect(fallsBackToApp('/post.html', 'navigate')).toBe(true);
    expect(fallsBackToApp('/img/a.b/photo.png?x=1', 'navigate')).toBe(true);
    expect(fallsBackToApp('/about', 'navigate')).toBe(true);
    expect(fallsBackToApp('/about?v=1.2', undefined)).toBe(true);
  });
  it('a missing asset or API path stays a 404', () => {
    expect(fallsBackToApp('/assets/index-old.js', 'cors')).toBe(false);
    expect(fallsBackToApp('/assets/index-old.css', 'no-cors')).toBe(false);
    expect(fallsBackToApp('/robots.txt', undefined)).toBe(false);
    expect(fallsBackToApp('/api/nope', 'navigate')).toBe(false);
    expect(fallsBackToApp('/ws/nope', 'navigate')).toBe(false);
  });
});

describe('forwardCookie', () => {
  it("drops aie-studio's login cookie", () => {
    expect(forwardCookie('ride_session=abc; theme=dark')).toBe('theme=dark');
    expect(forwardCookie('ride_session=abc')).toBeUndefined();
    expect(forwardCookie(undefined)).toBeUndefined();
  });
});

describe('injectIntoHtml', () => {
  const tag = '<script src="/x.js"></script>';
  it('puts the script first in <head>, else after <html>, else first', () => {
    expect(injectIntoHtml('<!doctype html><html><head lang="en"><title>a</title></head></html>', tag)).toBe(`<!doctype html><html><head lang="en">${tag}<title>a</title></head></html>`);
    expect(injectIntoHtml('<html><body>x</body></html>', tag)).toBe(`<html>${tag}<body>x</body></html>`);
    expect(injectIntoHtml('<p>x</p>', tag)).toBe(`${tag}<p>x</p>`);
  });
});

describe('parseLsof', () => {
  it('keeps ports reachable from loopback, once each', () => {
    const out = ['p100', 'cnode', 'n127.0.0.1:5173', 'n[::1]:5173', 'p200', 'cpython3', 'n*:8000', 'p300', 'crapportd', 'n192.168.1.5:7000', 'p400', 'claunchd', 'n*:22'].join('\n');
    expect(parseLsof(out)).toEqual([{ port: 5173, pid: 100, command: 'node' }, { port: 8000, pid: 200, command: 'python3' }]);
  });
});

describe('which ports are offered as pages', () => {
  it('a page: HTML with something in it, a redirect, or a sign-in page', () => {
    expect(looksLikePage(200, 'text/html; charset=utf-8', '<!doctype html><title>x</title>')).toBe(true);
    expect(looksLikePage(302, '', '')).toBe(true);
    expect(looksLikePage(401, 'text/html', '<form>sign in</form>')).toBe(true);
  });
  it('not a page: plain text / JSON (a metrics or API port), an empty answer, a server error', () => {
    expect(looksLikePage(404, 'text/plain; charset=utf-8', '404 page not found')).toBe(false); // cloudflared metrics
    expect(looksLikePage(200, 'text/html; charset=UTF-8', '')).toBe(false); // Chrome's debugging port
    expect(looksLikePage(200, 'application/json', '{}')).toBe(false);
    expect(looksLikePage(500, 'text/html', '<pre>boom</pre>')).toBe(false);
    expect(looksLikePage(404, 'text/html', '<title>Error response</title>')).toBe(false); // a root with no page
  });
  it('reads the title', () => {
    expect(pageTitle('<html><head><title>\n  My &amp; App </title>')).toBe('My & App');
    expect(pageTitle('<p>no title</p>')).toBeUndefined();
    expect(pageTitle('<title></title>')).toBeUndefined();
  });
});

describe('injectJs: a page opened without the boot page', () => {
  // Runs the script against a fake window; returns where it went.
  const run = (o: { href?: string; sw?: 'none' | 'idle' | 'controlling'; store?: Map<string, string> }) => {
    const l = new URL(o.href ?? 'https://a.test/preview/4761/post.html?x=1#s2');
    const store = o.store ?? new Map<string, string>();
    const out = { boot: null as string | null, path: null as string | null, store };
    const location = { href: l.href, host: l.host, pathname: l.pathname, search: l.search, hash: l.hash, replace: (u: string) => { out.boot = u; } };
    const window: any = { location, stop: () => {} };
    const navigator = o.sw === 'none' ? {} : { serviceWorker: { controller: o.sw === 'controlling' ? {} : null } };
    const history = { state: null, replaceState: (_s: unknown, _t: string, u: string) => { out.path = u; } };
    const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    new Function('window', 'navigator', 'history', 'sessionStorage', injectJs(4761))(window, navigator, history, sessionStorage);
    return out;
  };

  it('goes through the boot page, keeping path, query and hash', () => {
    const r = run({ sw: 'idle' });
    expect(r.path).toBeNull();
    const u = new URL(r.boot!, 'https://a.test');
    expect(u.pathname).toBe('/preview/4761/__aie/boot');
    expect(u.searchParams.get('to')).toBe('/post.html?x=1#s2');
  });
  it('stays when the service worker is in charge, and forgets the earlier try', () => {
    const store = new Map([['aie-preview-boot:4761', String(Date.now())]]);
    const r = run({ sw: 'controlling', store });
    expect(r.boot).toBeNull();
    expect(r.path).toBe('/post.html?x=1#s2');
    expect(store.size).toBe(0);
  });
  it('does not go round when the worker never takes over', () => {
    const store = run({ sw: 'idle' }).store;
    const r = run({ sw: 'idle', store });
    expect(r.boot).toBeNull();
    expect(r.path).toBe('/post.html?x=1#s2');
  });
  it('shows the page as before in a browser without service workers', () => {
    expect(run({ sw: 'none' })).toMatchObject({ boot: null, path: '/post.html?x=1#s2' });
  });
});
