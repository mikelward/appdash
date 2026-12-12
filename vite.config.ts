import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleAuthRequest } from './api/auth.ts';
import { handleCommitsRequest } from './api/commits.ts';
import { handleStatusRequest } from './api/status.ts';

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const url = new URL(req.url || '/', 'http://localhost');
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  const method = req.method || 'GET';
  const body =
    method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  return new Request(url, {
    method,
    headers,
    body: body && body.length > 0 ? new Uint8Array(body) : undefined,
  });
}

async function sendWebResponse(
  res: ServerResponse,
  response: Response,
): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const text = await response.text();
  res.end(text);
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
        if (url.pathname === '/api/auth') {
          const webReq = await toWebRequest(req);
          await sendWebResponse(res, await handleAuthRequest(webReq, env));
          return;
        }
        if (url.pathname === '/api/status') {
          const webReq = await toWebRequest(req);
          await sendWebResponse(res, await handleStatusRequest(webReq, env));
          return;
        }
        if (url.pathname === '/api/commits') {
          const webReq = await toWebRequest(req);
          await sendWebResponse(res, await handleCommitsRequest(webReq, env));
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
