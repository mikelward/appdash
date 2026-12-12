import { createHmac, timingSafeEqual } from 'node:crypto';

// Self-contained Vercel Node.js Web Fetch handler for /api/auth.
// Keep zero relative imports here: Vercel's function bundler drops
// underscore-prefixed paths and traces outside-api/ imports inconsistently.
// Session cookie parsing/verification is mirrored in api/status.ts.

export const SESSION_COOKIE_NAME = 'appdash_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function signPayload(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function verifyPassword(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Compare against itself to keep timing flat even on length mismatch.
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function createSessionToken(secret: string, nowMs = Date.now()): string {
  const expiresAt = Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS;
  const payload = `v1.${expiresAt}`;
  const sig = signPayload(payload, secret);
  return `${payload}.${sig}`;
}

export function verifySessionToken(
  token: string | undefined,
  secret: string,
  nowMs = Date.now(),
): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(nowMs / 1000)) {
    return false;
  }
  const payload = `${parts[0]}.${parts[1]}`;
  const expectedSig = signPayload(payload, secret);
  const actualBuf = Buffer.from(parts[2], 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function parseCookieHeader(
  header: string | null | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      // Ignore malformed percent-encoding rather than failing the request.
      result[key] = val;
    }
  }
  return result;
}

export function isRequestAuthorized(
  cookieHeader: string | null | undefined,
  password: string | undefined,
  nowMs = Date.now(),
): boolean {
  if (!password || !password.trim()) return true;
  const cookies = parseCookieHeader(cookieHeader);
  return verifySessionToken(cookies[SESSION_COOKIE_NAME], password, nowMs);
}

export function buildSessionCookie(token: string, secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function buildClearSessionCookie(secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

function isSecureRequest(request: Request): boolean {
  const proto = request.headers.get('x-forwarded-proto');
  if (proto) {
    return proto.split(',')[0]?.trim() === 'https';
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}

export async function handleAuthRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): Promise<Response> {
  const password = env.APPDASH_PASSWORD?.trim();
  const required = Boolean(password);

  if (request.method === 'GET') {
    return jsonResponse({
      required,
      authenticated: isRequestAuthorized(request.headers.get('cookie'), password),
    });
  }

  if (request.method === 'POST') {
    if (!required || !password) {
      return jsonResponse({ required: false, authenticated: true });
    }

    let candidate = '';
    try {
      const body = (await request.json()) as { password?: unknown };
      candidate = typeof body.password === 'string' ? body.password : '';
    } catch (err) {
      console.error('appdash: /api/auth POST invalid JSON', err);
      return jsonResponse({ error: 'Invalid request body' }, 400);
    }

    if (!verifyPassword(candidate, password)) {
      return jsonResponse({ error: 'Incorrect passcode' }, 401);
    }

    const token = createSessionToken(password);
    return jsonResponse(
      { required: true, authenticated: true },
      200,
      { 'set-cookie': buildSessionCookie(token, isSecureRequest(request)) },
    );
  }

  if (request.method === 'DELETE') {
    return jsonResponse(
      { required, authenticated: !required },
      200,
      { 'set-cookie': buildClearSessionCookie(isSecureRequest(request)) },
    );
  }

  return jsonResponse({ error: 'Method not allowed' }, 405);
}

export async function GET(request: Request): Promise<Response> {
  return handleAuthRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleAuthRequest(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleAuthRequest(request);
}
