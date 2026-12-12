import { createSign } from 'node:crypto';
import type { PlayStatus, PlayTrackName, PlayTrackRelease } from './types.ts';

const PLAY_API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const KNOWN_TRACKS = new Set<PlayTrackName>([
  'internal',
  'alpha',
  'beta',
  'production',
]);

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  token_uri: string;
}

export interface RawPlayRelease {
  name?: string;
  versionCodes?: Array<string | number>;
  status?: string;
  userFraction?: number;
  releaseNotes?: Array<{ language?: string; text?: string }>;
}

export interface RawPlayTrack {
  track?: string;
  releases?: RawPlayRelease[];
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

interface CachedPlayEntry {
  tracks: Partial<Record<PlayTrackName, PlayTrackRelease>>;
  cachedAt: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedToken>();
const playTrackCache = new Map<string, CachedPlayEntry>();
const PLAY_CACHE_TTL_MS = 60_000;

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

export function parseServiceAccount(raw: string): ServiceAccountCredentials {
  const parsed = JSON.parse(raw) as Partial<ServiceAccountCredentials>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('Play service account JSON is missing client_email or private_key.');
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
  };
}

export function createGoogleJwt(
  account: ServiceAccountCredentials,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: PLAY_SCOPE,
      aud: account.token_uri,
      iat: nowSeconds,
      exp: nowSeconds + 600,
    }),
  );
  const unsigned = `${header}.${claims}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(account.private_key).toString('base64url');
  return `${unsigned}.${signature}`;
}

async function getAccessToken(
  account: ServiceAccountCredentials,
  fetchImpl: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<string> {
  const cached = tokenCache.get(account.client_email);
  if (cached && cached.expiresAtMs - 60_000 > nowMs) {
    return cached.accessToken;
  }

  const assertion = createGoogleJwt(account, Math.floor(nowMs / 1000));
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetchImpl(account.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    throw new Error(`Google OAuth token exchange returned ${res.status}`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!data.access_token) {
    throw new Error('Google OAuth token response did not include access_token.');
  }

  const ttlMs = Math.max(60, data.expires_in ?? 600) * 1000;
  tokenCache.set(account.client_email, {
    accessToken: data.access_token,
    expiresAtMs: nowMs + ttlMs,
  });
  return data.access_token;
}

const RELEASE_STATUS_PRIORITY: Record<string, number> = {
  inProgress: 4,
  completed: 3,
  halted: 2,
  draft: 1,
};

function extractVersionCodes(raw: Array<string | number> | undefined): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => Number(v))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .sort((a, b) => b - a);
}

function pickReleaseNotes(
  notes: Array<{ language?: string; text?: string }> | undefined,
): string | null {
  if (!Array.isArray(notes) || notes.length === 0) return null;
  const preferred =
    notes.find((n) => n.language === 'en-GB' && n.text?.trim()) ??
    notes.find((n) => n.language === 'en-US' && n.text?.trim()) ??
    notes.find((n) => n.text?.trim());
  return preferred?.text?.trim() ?? null;
}

export function pickTrackRelease(
  trackName: string,
  releases: RawPlayRelease[] | undefined,
): PlayTrackRelease | null {
  if (!Array.isArray(releases) || releases.length === 0) return null;

  const scored = releases.map((release) => {
    const versionCodes = extractVersionCodes(release.versionCodes);
    const maxCode = versionCodes[0] ?? 0;
    const status = release.status || 'unknown';
    const priority = RELEASE_STATUS_PRIORITY[status] ?? 0;
    return { release, versionCodes, maxCode, status, priority };
  });

  scored.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.maxCode - a.maxCode;
  });

  const best = scored[0];
  return {
    track: trackName,
    versionCode: best.versionCodes[0] ?? null,
    versionCodes: best.versionCodes,
    versionName: best.release.name?.trim() || null,
    status: best.status,
    userFraction:
      typeof best.release.userFraction === 'number'
        ? best.release.userFraction
        : null,
    releaseNotes: pickReleaseNotes(best.release.releaseNotes),
  };
}

export function parsePlayTracks(
  tracks: RawPlayTrack[] | undefined,
): Partial<Record<PlayTrackName, PlayTrackRelease>> {
  const result: Partial<Record<PlayTrackName, PlayTrackRelease>> = {};
  if (!Array.isArray(tracks)) return result;

  for (const track of tracks) {
    const name = track.track as PlayTrackName | undefined;
    if (!name || !KNOWN_TRACKS.has(name)) continue;
    const picked = pickTrackRelease(name, track.releases);
    if (picked) {
      result[name] = picked;
    }
  }
  return result;
}

export interface FetchPlayOptions {
  uploadInProgress: boolean;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

export function clearPlayCaches(): void {
  tokenCache.clear();
  playTrackCache.clear();
}

export async function fetchPlayStatus(
  packageName: string,
  serviceAccountRaw: string | undefined,
  options: FetchPlayOptions,
): Promise<PlayStatus> {
  if (!serviceAccountRaw || !serviceAccountRaw.trim()) {
    return {
      state: 'unconfigured',
      tracks: {},
      error: null,
      cachedAt: null,
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const cached = playTrackCache.get(packageName);

  // Opening a Play edit invalidates any open edit for the same app under the
  // same service account. Never open one while a main CI/deploy run is active.
  if (options.uploadInProgress) {
    return {
      state: 'upload_in_progress',
      tracks: cached?.tracks ?? {},
      error: null,
      cachedAt: cached?.cachedAt ?? null,
    };
  }

  if (!options.forceRefresh && cached && cached.expiresAtMs > nowMs) {
    return {
      state: 'ok',
      tracks: cached.tracks,
      error: null,
      cachedAt: cached.cachedAt,
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const account = parseServiceAccount(serviceAccountRaw);
    const token = await getAccessToken(account, fetchImpl, nowMs);
    const baseUrl = `${PLAY_API}/${encodeURIComponent(packageName)}/edits`;
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    const editRes = await fetchImpl(baseUrl, {
      method: 'POST',
      headers: authHeaders,
      body: '{}',
    });
    if (!editRes.ok) {
      throw new Error(`Play edits.insert returned ${editRes.status} for ${packageName}`);
    }
    const edit = (await editRes.json()) as { id?: string };
    if (!edit.id) {
      throw new Error(`Play edits.insert returned no edit id for ${packageName}`);
    }

    let tracks: Partial<Record<PlayTrackName, PlayTrackRelease>> = {};
    try {
      const tracksRes = await fetchImpl(`${baseUrl}/${encodeURIComponent(edit.id)}/tracks`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!tracksRes.ok) {
        throw new Error(`Play tracks.list returned ${tracksRes.status} for ${packageName}`);
      }
      const data = (await tracksRes.json()) as { tracks?: RawPlayTrack[] };
      tracks = parsePlayTracks(data.tracks);
    } finally {
      try {
        const delRes = await fetchImpl(`${baseUrl}/${encodeURIComponent(edit.id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!delRes.ok) {
          console.error(
            `appdash: Play edits.delete returned ${delRes.status} for ${packageName}`,
          );
        }
      } catch (delErr) {
        console.error(
          `appdash: Play edits.delete failed for ${packageName}`,
          delErr,
        );
      }
    }

    const cachedAt = new Date(nowMs).toISOString();
    playTrackCache.set(packageName, {
      tracks,
      cachedAt,
      expiresAtMs: nowMs + PLAY_CACHE_TTL_MS,
    });

    return {
      state: 'ok',
      tracks,
      error: null,
      cachedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Google Play lookup failed';
    console.error(`appdash: Play lookup failed for ${packageName}: ${message}`);
    return {
      state: 'error',
      tracks: cached?.tracks ?? {},
      error: message,
      cachedAt: cached?.cachedAt ?? null,
    };
  }
}
