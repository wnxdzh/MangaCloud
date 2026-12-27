import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import type { DriveProvider, ProtectionProfile } from './src/types';
import { assertSafeOutboundUrl, CloudDriveHub, type UserSession } from './server/driveEngine';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';
const ALLOW_LAN_DRIVES = process.env.ALLOW_LAN_DRIVES === 'true';
const PERSIST_DRIVES = process.env.PERSIST_DRIVES === 'true';

const hub = new CloudDriveHub();

function extractBearerToken(req: express.Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const queryToken = typeof req.query.st === 'string' ? req.query.st : undefined;
  return queryToken;
}

function requireSession(
  req: express.Request,
  res: express.Response
): UserSession | null {
  const token = extractBearerToken(req);
  const session = hub.getSession(token);
  if (!session) {
    res.status(401).json({ error: '会话已过期，请刷新页面重新初始化' });
    return null;
  }
  return session;
}

const VALID_PROVIDERS = new Set<DriveProvider>([
  'demo',
  'quark',
  'baidu',
  'gdrive',
  'alist',
  'webdav',
  'aliyun',
  'drive115',
]);

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Allow Capacitor iOS/Android WebViews & LAN PWAs to talk to this backend cleanly
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'mangacloud',
      allowLanDrives: ALLOW_LAN_DRIVES,
      persistDrives: PERSIST_DRIVES,
    });
  });

  // 1. Initialize ephemeral in-memory session (returns opaque Bearer token)
  app.post('/api/session', (_req, res) => {
    const created = hub.createSession();
    res.json(created);
  });

  // 2. List connected drives (metadata only — never returns secrets/cookies)
  app.get('/api/drives', (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const drives = Array.from(session.drives.values()).map((d) => d.account);
    res.json({ drives, telemetry: session.engine.getTelemetry() });
  });

  // 3. Initiate QR code login (Quark / Baidu)
  app.post('/api/drives/qr/init', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const provider = req.body?.provider as DriveProvider;
    const rootPath = typeof req.body?.rootPath === 'string' ? req.body.rootPath : '/漫画';
    if (!VALID_PROVIDERS.has(provider)) {
      res.status(400).json({ error: '不支持的网盘类型' });
      return;
    }
    try {
      const result = await hub.initQrLogin(session, provider, rootPath);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '二维码生成失败' });
    }
  });

  // 4. Poll QR code scan status
  app.get('/api/drives/qr/poll', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const qrId = typeof req.query.qrId === 'string' ? req.query.qrId : '';
    if (!qrId) {
      res.status(400).json({ error: '缺少 qrId 参数' });
      return;
    }
    try {
      const result = await hub.pollQrLogin(session, qrId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '扫码状态查询失败' });
    }
  });

  // 5. Connect drive via Cookie / Access Token / AList / WebDAV
  app.post('/api/drives/connect', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;

    const provider = req.body?.provider as DriveProvider;
    if (!VALID_PROVIDERS.has(provider) || provider === 'demo') {
      res.status(400).json({ error: '请选择有效的云端网盘类型' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 40) : '';
    const rootPath = typeof req.body?.rootPath === 'string' && req.body.rootPath.trim() ? req.body.rootPath.slice(0, 200) : '/';
    const cookie = typeof req.body?.cookie === 'string' ? req.body.cookie.slice(0, 8192) : undefined;
    const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.slice(0, 2048) : undefined;
    const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.slice(0, 500) : undefined;
    const username = typeof req.body?.username === 'string' ? req.body.username.slice(0, 200) : undefined;
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : undefined;
    const rootFolderId = typeof req.body?.rootFolderId === 'string' ? req.body.rootFolderId.slice(0, 200) : undefined;

    if ((provider === 'alist' || provider === 'webdav') && !baseUrl) {
      res.status(400).json({ error: '请填写服务器地址（例如 https://your-server.example.com）' });
      return;
    }

    if (baseUrl) {
      try {
        await assertSafeOutboundUrl(baseUrl, provider, {
          allowLan: ALLOW_LAN_DRIVES && (provider === 'alist' || provider === 'webdav'),
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '无效的服务器地址' });
        return;
      }
    }

    if (provider === 'quark' && !cookie) {
      res.status(400).json({ error: '请填写夸克网盘完整 Cookie 或使用扫码登录' });
      return;
    }
    if (provider === 'baidu' && !cookie && !accessToken) {
      res.status(400).json({ error: '请填写百度网盘 Access Token 或 Cookie' });
      return;
    }
    if (provider === 'gdrive' && !accessToken) {
      res.status(400).json({ error: '请填写 Google Drive Access Token' });
      return;
    }

    const accountLabel =
      provider === 'alist' || provider === 'webdav'
        ? new URL(baseUrl!).hostname
        : provider === 'quark'
          ? 'Cookie 直连 · 防风控代理'
          : provider === 'baidu'
            ? accessToken
              ? 'OpenAPI Token 加速'
              : 'Cookie 代理模式'
            : provider === 'gdrive'
              ? 'Drive v3 API 直连'
              : '云端挂载';

    const drive = hub.attachDrive(session, {
      provider,
      name,
      accountLabel,
      rootPath,
      cookie,
      accessToken,
      baseUrl,
      username,
      password,
      rootFolderId,
    });

    // Immediately verify real connectivity & list root folders for visual folder picking
    try {
      const rootBrowse = await hub.browseFolders(session, drive.id, {
        folderId: drive.rootFolderId,
        path: drive.rootPath,
      });
      res.json({ drive, rootBrowse });
    } catch (err) {
      hub.removeDrive(session, drive.id);
      res.status(401).json({
        error: err instanceof Error ? err.message : '网盘凭证验证失败，请检查 Cookie / Token 是否正确',
      });
    }
  });

  // 5b. Browse cloud folders visually for any connected drive
  app.post('/api/drives/:driveId/browse', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId.slice(0, 200) : undefined;
    const dirPath = typeof req.body?.path === 'string' ? req.body.path.slice(0, 400) : undefined;
    try {
      const result = await hub.browseFolders(session, req.params.driveId, {
        folderId,
        path: dirPath,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : '目录读取失败' });
    }
  });

  // 5c. Update selected manga root directory for a connected drive
  app.patch('/api/drives/:driveId/root', (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const rootPath = typeof req.body?.rootPath === 'string' ? req.body.rootPath.slice(0, 400) : '/';
    const rootFolderId =
      typeof req.body?.rootFolderId === 'string' ? req.body.rootFolderId.slice(0, 200) : undefined;
    try {
      const drive = hub.updateDriveRoot(session, req.params.driveId, { rootPath, rootFolderId });
      res.json({ drive });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '根目录更新失败' });
    }
  });

  // 6. Disconnect drive
  app.delete('/api/drives/:driveId', (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const ok = hub.removeDrive(session, req.params.driveId);
    if (!ok) {
      res.status(400).json({ error: '无法移除内置示例书库或网盘不存在' });
      return;
    }
    res.json({ ok: true });
  });

  // 7. List Author -> Year -> Image hierarchy for a drive
  app.get('/api/library/:driveId', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    try {
      const authors = await hub.listLibrary(session, req.params.driveId);
      res.json({ authors, telemetry: session.engine.getTelemetry() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '网盘目录读取失败，请检查凭证或网络',
      });
    }
  });

  // 8. Multi-select batch delete images
  app.post('/api/library/:driveId/delete', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const rawTargets = Array.isArray(req.body?.targets) ? req.body.targets : [];
    const targets = rawTargets
      .filter(
        (t: unknown): t is { id: string; fullPath: string; remoteFid?: string } =>
          typeof t === 'object' &&
          t !== null &&
          typeof (t as { id?: unknown }).id === 'string' &&
          typeof (t as { fullPath?: unknown }).fullPath === 'string'
      )
      .slice(0, 200);

    if (targets.length === 0) {
      res.status(400).json({ error: '请至少选择一张要删除的图片' });
      return;
    }

    try {
      const result = await hub.deleteImages(session, req.params.driveId, targets);
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : '云端删除失败' });
    }
  });

  // 9. Undo restore for demo library
  app.post('/api/library/:driveId/restore', (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.filter((v: unknown): v is string => typeof v === 'string')
      : [];
    const restored = hub.restoreDemoImages(session, req.params.driveId, ids);
    res.json({ restored });
  });

  // 10. Anti-risk-control profile & cache control
  app.post('/api/engine/profile', (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const profile = req.body?.profile as ProtectionProfile;
    if (profile !== 'safe' && profile !== 'balanced' && profile !== 'fast') {
      res.status(400).json({ error: '无效的防风控策略档位' });
      return;
    }
    session.engine.setProfile(profile);
    res.json({ telemetry: session.engine.getTelemetry() });
  });

  app.post('/api/engine/cache/clear', (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    session.engine.clearCache();
    res.json({ telemetry: session.engine.getTelemetry() });
  });

  // 11. Authenticated anti-risk-control dual-channel (thumb/original) image proxy
  app.get('/api/proxy/image', async (req, res) => {
    const session = requireSession(req, res);
    if (!session) return;
    const driveId = typeof req.query.driveId === 'string' ? req.query.driveId : '';
    const filePath = typeof req.query.path === 'string' ? req.query.path : undefined;
    const fid = typeof req.query.fid === 'string' ? req.query.fid : undefined;
    const id = typeof req.query.id === 'string' ? req.query.id : undefined;
    const variant = req.query.variant === 'thumb' ? 'thumb' : 'original';

    if (!driveId) {
      res.status(400).json({ error: '缺少 driveId 参数' });
      return;
    }

    try {
      const { buffer, contentType, fromCache, channel } = await hub.fetchProxiedImage(session, driveId, {
        path: filePath,
        fid,
        id,
        variant,
      });
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=1800');
      res.setHeader('X-MangaCloud-Cache', fromCache ? 'HIT' : 'MISS');
      res.setHeader('X-MangaCloud-Channel', channel);
      res.send(buffer);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : '图片代理拉取失败' });
    }
  });

  // Mount Vite middleware in dev or serve built dist/ in production
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distPath, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('App not built yet.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MangaCloud server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
