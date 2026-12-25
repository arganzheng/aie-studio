import { registerTerminalRoutes } from './terminal.js';
import './env.js'; // must stay first: loads .env before any module reads process.env at top level
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import cookie from '@fastify/cookie';
import staticPlugin from '@fastify/static';
import compress from '@fastify/compress';
import nodeFs from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerFsRoutes } from './fs.js';
import { registerSessionRoutes } from './session.js';
import { recoverChildReports, registerSdkSessionRoutes, startQuotaGuard, takeLostWork, wakeForLostWork } from './sdk-session.js';
import { startWatches } from './watch-service.js';
import { registerDevinRoutes } from './devin.js';
import { registerNotifyRoutes } from './notify.js';
import { registerDuplexRoutes } from './duplex.js';
import { registerSessionIndexRoutes } from './sessions-index.js';
import { registerSessionLibraryRoutes, startSessionLibrary } from './session-library-service.js';
import { registerDevinUsageRoutes } from './devin-usage.js';
import { registerClaudeUsageRoutes } from './claude-usage.js';
import { registerSubagentRoutes } from './subagents.js';
import { registerWorktreeRoutes } from './worktrees.js';
import { registerChangesRoutes } from './changes.js';
import { registerProjectFilesRoutes } from './project-files.js';
import { registerAutomationRoutes, startAutomationScheduler } from './automations.js';
import { registerSideChatRoutes } from './side-chat.js';
import { registerPreviewRoutes } from './preview.js';
import { registerPushRoutes } from './push.js';
import { registerSessionSummaryRoutes } from './session-summary.js';
import { registerDevinVersionRoutes } from './devin-versions.js';
import { registerProjectRoutes } from './projects.js';
import { registerGitHubRoutes } from './github.js';
import { registerGitCodeRoutes } from './gitcode.js';
import { registerExportRoutes } from './export-routes.js';
import { registerAieRoutes } from './aie.js';
import { registerObserveRoutes } from './observe/routes.js';
import { startWireProxy } from './observe/wire-proxy.js';
import { registerModelRoutes, initModelCatalog } from './models.js';
import { registerAuth, authRequired } from './auth.js';
import { migrateLegacyIfNeeded, sanitizeAllWorkspaces } from './store.js';
import { startAttachmentSweep } from './attachments.js';

const PORT = Number(process.env.PORT || 9991);
const HOST = process.env.HOST || '0.0.0.0';

const __dirname = nodePath.dirname(fileURLToPath(import.meta.url));
// src/index.ts → server/src → server → repo → repo/web/dist
const WEB_DIST = nodePath.resolve(__dirname, '../../web/dist');

const app = Fastify({ logger: { level: 'info' } });

// Puppeteer's CDP CallbackRegistry rejects every pending callback when Chrome
// disconnects (e.g. tab/renderer crash mid-screenshot). The awaited promise is
// caught at the route, but the other pending callbacks become unhandled
// rejections which crash Node by default. Log and continue instead so a single
// failed export doesn't take the whole service down.
process.on('unhandledRejection', (reason) => {
  app.log.error({ err: reason }, 'unhandled rejection');
});

await migrateLegacyIfNeeded();
{
  const { rewritten } = await sanitizeAllWorkspaces();
  if (rewritten > 0) app.log.info({ rewritten }, 'sanitized legacy workspace.json files');
}

await app.register(cors, { origin: true, credentials: true });
await app.register(cookie);
// gzip/br for transcript and other large JSON; default threshold 1KB.
await app.register(compress, { encodings: ['gzip', 'deflate'] });
await app.register(websocket);
await registerAuth(app);

registerProjectRoutes(app);
registerGitHubRoutes(app);
registerGitCodeRoutes(app);
registerTerminalRoutes(app, { port: PORT });
registerFsRoutes(app);
registerSessionRoutes(app);
registerSdkSessionRoutes(app);
registerDevinRoutes(app);
registerNotifyRoutes(app);
registerDuplexRoutes(app);
registerSessionIndexRoutes(app);
registerSessionLibraryRoutes(app);
registerDevinUsageRoutes(app);
registerClaudeUsageRoutes(app);
registerSubagentRoutes(app);
registerWorktreeRoutes(app);
registerChangesRoutes(app);
registerProjectFilesRoutes(app);
registerAutomationRoutes(app);
registerSideChatRoutes(app);
registerPreviewRoutes(app, { ownPorts: [PORT, Number(process.env.REMOTE_IDE_WIRE_PORT ?? 9992)] });
registerPushRoutes(app);
registerSessionSummaryRoutes(app);
registerDevinVersionRoutes(app);
registerExportRoutes(app, WEB_DIST);
registerAieRoutes(app);
registerObserveRoutes(app);
registerModelRoutes(app);
initModelCatalog();

app.get('/api/health', async () => ({ ok: true, authRequired: authRequired() }));

// Static hosting of the built SPA. Only registered when dist exists so
// `pnpm dev` (no build) still works via the Vite proxy as before.
if (nodeFs.existsSync(WEB_DIST)) {
  await app.register(staticPlugin, {
    root: WEB_DIST,
    prefix: '/',
    // wildcard:true (default) recurses into /assets/* — Vite emits hashed
    // bundles there. Setting false breaks subdirectory access.
    cacheControl: false, // we set Cache-Control manually below
    setHeaders(res, p) {
      // Hashed assets (Vite emits /assets/index-<hash>.{js,css}) are
      // content-addressed: cache forever. index.html must revalidate so a
      // deploy that changes asset hashes propagates immediately.
      if (p.endsWith('/index.html')) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else if (p.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  });
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?', 1)[0];
    if (url.startsWith('/api/') || url.startsWith('/ws/')) {
      return reply.code(404).send({ error: 'not found' });
    }
    // Don't fallback for asset-shaped paths: returning index.html as HTML for a
    // missing /assets/x.js makes the browser blow up with a MIME-type error.
    const tail = url.slice(url.lastIndexOf('/') + 1);
    if (tail.includes('.')) {
      return reply.code(404).send({ error: 'not found' });
    }
    return reply
      .type('text/html')
      .header('Cache-Control', 'no-cache, must-revalidate')
      .sendFile('index.html');
  });
  app.log.info(`serving web/dist from ${WEB_DIST}`);
} else {
  app.log.warn(`web/dist not found at ${WEB_DIST} — run \`pnpm --filter web build\` to enable static hosting`);
}

// Model: server.ObserveWireSession. Local proxy for wire-captured Claude
// sessions; failure to bind only disables capture (sessions go direct).
const WIRE_PORT = Number(process.env.REMOTE_IDE_WIRE_PORT ?? 9992);
if (WIRE_PORT > 0) {
  try {
    const wire = await startWireProxy({ port: WIRE_PORT });
    app.log.info(`wire proxy listening on ${wire.baseUrl} → https://api.anthropic.com`);
  } catch (err) {
    app.log.warn({ err }, `wire proxy failed to start on port ${WIRE_PORT}; wire capture disabled`);
  }
}

startAttachmentSweep((msg) => app.log.info(msg));
if (process.env.AIE_AUTOMATIONS !== 'off') startAutomationScheduler((msg) => app.log.info(msg));

// Background work that went with the last process: read before any page can
// resume its session.
const lostWork = await takeLostWork().catch(() => new Map());

app.listen({ port: PORT, host: HOST }).then((addr) => {
  setTimeout(() => { void wakeForLostWork(lostWork).then((n) => { if (n > 0) app.log.info(`background work: ${n} interrupted session(s) woken`); }).catch((err) => app.log.warn({ err }, 'waking interrupted sessions failed')); }, 5000);
  // Children that were mid-turn when the server last went down: tell their parents.
  setTimeout(() => { void recoverChildReports().then((n) => { if (n > 0) app.log.info(`child sessions: ${n} interrupted report(s) delivered`); }).catch(() => {}); }, 3000);
  // Watches: carry on looking; deliver what settled before the restart.
  setTimeout(() => { void startWatches().then((n) => { if (n > 0) app.log.info(`watches: ${n} settled report(s) delivered`); }).catch((err) => app.log.warn({ err }, 'watches failed to start')); }, 4000);
  // Model: server.SessionLibrary — keep what is said in every session.
  setTimeout(startSessionLibrary, 6000);
  // Model: server.QuotaGuard — watch the plan quota while sessions work.
  startQuotaGuard();
  app.log.info(`remote-ide server listening on ${addr}`);
});
