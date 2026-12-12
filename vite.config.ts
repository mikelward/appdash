import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionToken,
  isRequestAuthorized,
  verifyPassword,
} from './src/lib/auth.ts';
import { buildStatusResponse } from './src/lib/status.ts';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function localApiPlugin(env: Record<string, string | undefined>): Plugin {
  return {
    name: 'appdash-local-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) {
          next();
          return;
        }

        const url = new URL(req.url, 'http://localhost');
        const password = env.APPDASH_PASSWORD?.trim();
        const required = Boolean(password);

        if (url.pathname === '/api/auth') {
          if (req.method === 'GET') {
            sendJson(res, 200, {
              required,
              authenticated: isRequestAuthorized(req.headers.cookie, password),
            });
            return;
          }
          if (req.method === 'POST') {
            if (!required || !password) {
              sendJson(res, 200, { required: false, authenticated: true });
              return;
            }
            try {
              const raw = await readBody(req);
              const parsed = JSON.parse(raw || '{}') as { password?: unknown };
              const candidate =
                typeof parsed.password === 'string' ? parsed.password : '';
              if (!verifyPassword(candidate, password)) {
                sendJson(res, 401, { error: 'Incorrect passcode' });
                return;
              }
              const token = createSessionToken(password);
              res.setHeader('Set-Cookie', buildSessionCookie(token, false));
              sendJson(res, 200, { required: true, authenticated: true });
            } catch (err) {
              console.error('appdash: local /api/auth POST failed', err);
              sendJson(res, 400, { error: 'Invalid request body' });
            }
            return;
          }
          if (req.method === 'DELETE') {
            res.setHeader('Set-Cookie', buildClearSessionCookie(false));
            sendJson(res, 200, { required, authenticated: !required });
            return;
          }
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }

        if (url.pathname === '/api/status') {
          if (req.method !== 'GET') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return;
          }
          if (!isRequestAuthorized(req.headers.cookie, password)) {
            sendJson(res, 401, { error: 'Authentication required' });
            return;
          }
          const forceRefresh =
            url.searchParams.get('refresh') === '1' ||
            url.searchParams.get('refresh') === 'true';
          try {
            const payload = await buildStatusResponse({ env, forceRefresh });
            sendJson(res, 200, payload);
          } catch (err) {
            console.error('appdash: local /api/status failed', err);
            sendJson(res, 500, { error: 'Failed to load release status' });
          }
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), '');
  const mergedEnv: Record<string, string | undefined> = {
    ...fileEnv,
    ...process.env,
  };
  return {
    plugins: [react(), localApiPlugin(mergedEnv)],
  };
});
