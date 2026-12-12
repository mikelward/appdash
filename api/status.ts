import type { VercelRequest, VercelResponse } from '@vercel/node';
import { isRequestAuthorized } from '../src/lib/auth.ts';
import { buildStatusResponse } from '../src/lib/status.ts';

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  if (!isRequestAuthorized(req.headers.cookie, process.env.APPDASH_PASSWORD)) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const refreshParam = req.query.refresh;
  const forceRefresh =
    refreshParam === '1' ||
    refreshParam === 'true' ||
    (Array.isArray(refreshParam) && refreshParam.includes('1'));

  try {
    const payload = await buildStatusResponse({ forceRefresh });
    res.status(200).json(payload);
  } catch (err) {
    console.error('appdash: /api/status failed', err);
    res.status(500).json({ error: 'Failed to load release status' });
  }
}
