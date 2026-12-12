import { describe, expect, it, vi } from 'vitest';
import {
  fetchUnreleasedCommits,
  handleCommitsRequest,
} from '../../api/commits.ts';

describe('fetchUnreleasedCommits', () => {
  it('uses GitHub compare when v<versionCode> tag exists and returns newest-first subjects', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/compare/v1998...main')) {
        return new Response(
          JSON.stringify({
            ahead_by: 2,
            html_url: 'https://github.com/owner/app/compare/v1998...main',
            commits: [
              {
                sha: '1111111aaaaaaa',
                html_url: 'https://github.com/owner/app/commit/1111111',
                commit: {
                  message: 'Older commit subject\n\nBody details',
                  committer: { date: '2026-12-10T10:00:00Z' },
                },
              },
              {
                sha: '2222222bbbbbbb',
                html_url: 'https://github.com/owner/app/commit/2222222',
                commit: {
                  message: 'Newer commit subject\n\nMore body',
                  committer: { date: '2026-12-11T10:00:00Z' },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const result = await fetchUnreleasedCommits(
      { id: 'app', repo: 'owner/app' },
      {
        fromVersionCode: 1998,
        count: 2,
        fetchImpl: mockFetch as unknown as typeof fetch,
      },
    );

    expect(result.source).toBe('compare');
    expect(result.total).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.commits.map((c) => c.subject)).toEqual([
      'Newer commit subject',
      'Older commit subject',
    ]);
    expect(result.commits[0]?.shortSha).toBe('2222222');
  });

  it('falls back to main commits list when tag v<versionCode> returns 404', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/compare/')) {
        return new Response('not found', { status: 404 });
      }
      if (url.includes('/commits?sha=main&per_page=3')) {
        return new Response(
          JSON.stringify([
            {
              sha: 'aaaaaaa1111111',
              html_url: 'https://github.com/owner/app/commit/aaaaaaa',
              commit: { message: 'Third commit\n\nDetails' },
            },
            {
              sha: 'bbbbbbb2222222',
              html_url: 'https://github.com/owner/app/commit/bbbbbbb',
              commit: { message: 'Second commit' },
            },
            {
              sha: 'ccccccc3333333',
              html_url: 'https://github.com/owner/app/commit/ccccccc',
              commit: { message: 'First commit' },
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 500 });
    });

    const result = await fetchUnreleasedCommits(
      { id: 'app', repo: 'owner/app' },
      {
        fromVersionCode: 500,
        count: 3,
        fetchImpl: mockFetch as unknown as typeof fetch,
      },
    );

    expect(result.source).toBe('commits');
    expect(result.total).toBe(3);
    expect(result.commits.map((c) => c.subject)).toEqual([
      'Third commit',
      'Second commit',
      'First commit',
    ]);
  });
});

describe('handleCommitsRequest', () => {
  const env = {
    APPDASH_APPS: JSON.stringify([
      {
        id: 'demo',
        name: 'Demo',
        repo: 'owner/demo',
        packageName: 'app.demo',
      },
    ]),
    APPDASH_PASSWORD: 'secret',
  };

  it('rejects unauthenticated requests when APPDASH_PASSWORD is set', async () => {
    const res = await handleCommitsRequest(
      new Request('https://appdash.example/api/commits?appId=demo&from=10&count=2'),
      env,
    );
    expect(res.status).toBe(401);
  });

  it('rejects unknown appIds so the endpoint cannot proxy arbitrary repos', async () => {
    const res = await handleCommitsRequest(
      new Request('https://appdash.example/api/commits?appId=other&from=10&count=2'),
      { APPDASH_APPS: env.APPDASH_APPS },
    );
    expect(res.status).toBe(404);
  });
});
