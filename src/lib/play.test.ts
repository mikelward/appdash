import { createVerify, generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearPlayCaches,
  createGoogleJwt,
  fetchPlayStatus,
  parsePlayTracks,
} from '../../api/status.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const SAMPLE_SA_JSON = JSON.stringify({
  client_email: 'appdash@example.iam.gserviceaccount.com',
  private_key: privateKey,
  token_uri: 'https://oauth2.googleapis.com/token',
});

beforeEach(() => {
  clearPlayCaches();
});

describe('createGoogleJwt', () => {
  it('produces a valid RS256-signed JWT', () => {
    const jwt = createGoogleJwt(JSON.parse(SAMPLE_SA_JSON), 1_700_000_000);
    const [header, payload, signature] = jwt.split('.');
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${header}.${payload}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(signature, 'base64url'))).toBe(
      true,
    );
  });
});

describe('parsePlayTracks', () => {
  it('picks active/completed releases over drafts and extracts notes', () => {
    const tracks = parsePlayTracks([
      {
        track: 'internal',
        releases: [
          { name: '1.3.0', versionCodes: ['90'], status: 'draft' },
          {
            name: '1.2.0',
            versionCodes: ['88', '89'],
            status: 'completed',
            releaseNotes: [
              { language: 'en-US', text: 'US note' },
              { language: 'en-GB', text: 'UK note' },
            ],
          },
        ],
      },
      {
        track: 'production',
        releases: [
          {
            name: '1.1.0',
            versionCodes: ['80'],
            status: 'inProgress',
            userFraction: 0.25,
          },
        ],
      },
    ]);

    expect(tracks.internal?.versionCode).toBe(89);
    expect(tracks.internal?.status).toBe('completed');
    expect(tracks.internal?.releaseNotes).toBe('UK note');
    expect(tracks.production?.versionCode).toBe(80);
    expect(tracks.production?.userFraction).toBe(0.25);
  });
});

describe('fetchPlayStatus', () => {
  it('returns unconfigured when credentials are absent', async () => {
    const result = await fetchPlayStatus('app.example', undefined, {
      uploadInProgress: false,
    });
    expect(result.state).toBe('unconfigured');
  });

  it('never opens a Play edit while a CI upload is in progress', async () => {
    const mockFetch = vi.fn();
    const result = await fetchPlayStatus('app.example', SAMPLE_SA_JSON, {
      uploadInProgress: true,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(result.state).toBe('upload_in_progress');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('opens an edit, reads tracks, and always deletes the edit', async () => {
    const calls: Array<{ method: string; url: string }> = [];
    const mockFetch = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url });

        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({ access_token: 'tok-123', expires_in: 3600 }),
            { status: 200 },
          );
        }
        if (method === 'POST' && url.endsWith('/edits')) {
          return new Response(JSON.stringify({ id: 'edit-42' }), {
            status: 200,
          });
        }
        if (method === 'GET' && url.endsWith('/edits/edit-42/tracks')) {
          return new Response(
            JSON.stringify({
              tracks: [
                {
                  track: 'internal',
                  releases: [
                    { name: '2.0', versionCodes: ['512'], status: 'completed' },
                  ],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (method === 'DELETE' && url.endsWith('/edits/edit-42')) {
          return new Response(null, { status: 204 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );

    const result = await fetchPlayStatus('app.example', SAMPLE_SA_JSON, {
      uploadInProgress: false,
      fetchImpl: mockFetch as unknown as typeof fetch,
      nowMs: 1_700_000_000_000,
    });

    expect(result.state).toBe('ok');
    expect(result.tracks.internal?.versionCode).toBe(512);
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/edits/edit-42'))).toBe(
      true,
    );
  });

  it('deletes the edit even when tracks.list fails', async () => {
    const deleted: string[] = [];
    const mockFetch = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        if (url === 'https://oauth2.googleapis.com/token') {
          return new Response(
            JSON.stringify({ access_token: 'tok-123', expires_in: 3600 }),
            { status: 200 },
          );
        }
        if (method === 'POST' && url.endsWith('/edits')) {
          return new Response(JSON.stringify({ id: 'edit-99' }), {
            status: 200,
          });
        }
        if (method === 'GET' && url.endsWith('/edits/edit-99/tracks')) {
          return new Response('boom', { status: 503 });
        }
        if (method === 'DELETE' && url.endsWith('/edits/edit-99')) {
          deleted.push(url);
          return new Response(null, { status: 204 });
        }
        return new Response('unexpected', { status: 500 });
      },
    );

    const result = await fetchPlayStatus('app.example', SAMPLE_SA_JSON, {
      uploadInProgress: false,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result.state).toBe('error');
    expect(result.error).toContain('503');
    expect(deleted).toHaveLength(1);
  });
});
