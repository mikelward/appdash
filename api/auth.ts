import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionToken,
  isRequestAuthorized,
  verifyPassword,
} from '../src/lib/auth.ts';
import type { AuthStatusResponse } from '../src/lib/types.ts';

function isSecureRequest(req: VercelRequest): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0]?.trim() === 'https';
  }
  return process.env.NODE_ENV === 'production';
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const password = process.env.APPDASH_PASSWORD?.trim();
  const required = Boolean(password);

  if (req.method === 'GET') {
    const body: AuthStatusResponse = {
      required,
      authenticated: isRequestAuthorized(req.headers.cookie, password),
    };
    res.status(200).json(body);
    return;
  }

  if (req.method === 'POST') {
    if (!required || !password) {
      res.status(200).json({ required: false, authenticated: true });
      return;
    }

    const body =
      typeof req.body === 'string'
        ? (JSON.parse(req.body || '{}') as { password?: unknown })
        : ((req.body ?? {}) as { password?: unknown });
    const candidate = typeof body.password === 'string' ? body.password : '';

    if (!verifyPassword(candidate, password)) {
      res.status(401).json({ error: 'Incorrect passcode' });
      return;
    }

    const token = createSessionToken(password);
    res.setHeader('Set-Cookie', buildSessionCookie(token, isSecureRequest(req)));
    res.status(200).json({ required: true, authenticated: true });
    return;
  }

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', buildClearSessionCookie(isSecureRequest(req)));
    res.status(200).json({ required, authenticated: !required });
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}
