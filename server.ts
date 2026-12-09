import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { initDatabase } from './server/db.ts';
import { initRustfs } from './server/rustfs.ts';
import { authRouter } from './server/routes/auth.ts';
import { gisPublicRouter, gisRouter } from './server/routes/gis.ts';
import { uploadsRouter } from './server/routes/uploads.ts';
import { workspacePublicRouter, workspaceRouter } from './server/routes/workspace.ts';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Security headers compatible with iframe preview
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '6mb' }));

  const [dbHealth, rustfsHealth] = await Promise.all([initDatabase(), initRustfs()]);
  console.log(
    `[Web GIS] DB: ${dbHealth.engine} (${dbHealth.connected ? 'connected' : dbHealth.configured ? 'error: ' + dbHealth.error : 'unconfigured'}) | Storage: ${rustfsHealth.engine} (${rustfsHealth.connected ? 'connected' : rustfsHealth.configured ? 'error: ' + rustfsHealth.error : 'local-staging'})`
  );

  // API Routes
  app.use('/api/auth', authRouter);
  app.use('/api/uploads', uploadsRouter);
  app.use('/api/gis', gisPublicRouter);
  app.use('/api/gis', gisRouter);
  app.use('/api', workspacePublicRouter);
  app.use('/api', workspaceRouter);

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`[Web GIS] Full-stack server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('[Web GIS] Fatal server startup error:', err);
  process.exit(1);
});
