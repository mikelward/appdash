import { describe, expect, it } from 'vitest';
import {
  createSessionToken,
  handleAuthRequest,
  isRequestAuthorized,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  verifyPassword,
  verifySessionToken,
} from '../../api/auth.ts';
import { handleStatusRequest, parseAppsConfig } from '../../api/status.ts';

describe('parseAppsConfig', () => {
  it('returns unconfigured when env is empty', () => {
    expect(parseAppsConfig(undefined)).toEqual({
      apps: [],
      configured: false,
      error: null,
    });
  });

  it('validates a well-formed apps array', () => {
    const raw = JSON.stringify([
      {
        id: 'example',
        name: 'Example',
        repo: 'owner/example',
        packageName: 'app.example',
        releaseWorkflow: 'release.yml',
      },
    ]);
    const parsed = parseAppsConfig(raw);
    expect(parsed.configured).toBe(true);
    expect(parsed.error).toBeNull();
    expect(parsed.apps).toHaveLength(1);
    expect(parsed.apps[0]?.releaseWorkflow).toBe('release.yml');
  });

  it('rejects duplicate ids and malformed repo names', () => {
    const dup = parseAppsConfig(
      JSON.stringify([
        { id: 'a', name: 'A', repo: 'o/a', packageName: 'app.a' },
        { id: 'a', name: 'B', repo: 'o/b', packageName: 'app.b' },
      ]),
    );
    expect(dup.configured).toBe(false);
    expect(dup.error).toContain('duplicate id');

    const badRepo = parseAppsConfig(
      JSON.stringify([
        { id: 'a', name: 'A', repo: 'not-a-repo', packageName: 'app.a' },
      ]),
    );
    expect(badRepo.configured).toBe(false);
    expect(badRepo.error).toContain('owner/name');
  });
});

describe('auth helpers', () => {
  it('verifies passwords and signed session tokens', () => {
    expect(verifyPassword('secret', 'secret')).toBe(true);
    expect(verifyPassword('wrong', 'secret')).toBe(false);

    const now = 1_700_000_000_000;
    const token = createSessionToken('secret', now);
    expect(verifySessionToken(token, 'secret', now + 1000)).toBe(true);
    expect(verifySessionToken(token, 'other', now + 1000)).toBe(false);
    expect(verifySessionToken(`${token}x`, 'secret', now + 1000)).toBe(false);
    expect(
      verifySessionToken(token, 'secret', now + 60 * 60 * 24 * 31 * 1000),
    ).toBe(false);
  });

  it('authorizes requests with valid cookie or when password is unset', () => {
    expect(isRequestAuthorized(undefined, undefined)).toBe(true);
    expect(isRequestAuthorized(undefined, 'secret')).toBe(false);
    const token = createSessionToken('secret', 1_700_000_000_000);
    const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
    expect(parseCookieHeader(cookie)[SESSION_COOKIE_NAME]).toBe(token);
    expect(isRequestAuthorized(cookie, 'secret', 1_700_000_001_000)).toBe(true);
  });

  it('serves /api/auth and /api/status via Web Fetch handlers without APPDASH_PASSWORD', async () => {
    const authRes = await handleAuthRequest(
      new Request('https://appdash.example/api/auth'),
      {},
    );
    expect(authRes.status).toBe(200);
    expect(await authRes.json()).toEqual({
      required: false,
      authenticated: true,
    });

    const statusRes = await handleStatusRequest(
      new Request('https://appdash.example/api/status'),
      {},
    );
    expect(statusRes.status).toBe(200);
    const body = (await statusRes.json()) as {
      configured: boolean;
      hasPlayCredentials: boolean;
    };
    expect(body.configured).toBe(false);
    expect(body.hasPlayCredentials).toBe(false);
  });
});
