import { describe, expect, it, vi } from 'vitest';
import {
  fetchGitHubAppData,
  fetchReleaseWorthyCountSince,
  isReleaseWorthyCommitSubject,
  parseLastPageFromLinkHeader,
  parsePrereleaseVersionCode,
  selectActiveAndLatestRuns,
} from '../../api/status.ts';

describe('parseLastPageFromLinkHeader', () => {
  it('extracts page number from rel="last"', () => {
    const header =
      '<https://api.github.com/repositories/123/commits?sha=main&per_page=1&page=2>; rel="next", <https://api.github.com/repositories/123/commits?sha=main&per_page=1&page=2004>; rel="last"';
    expect(parseLastPageFromLinkHeader(header)).toBe(2004);
  });

  it('returns null when rel="last" is missing or header is null', () => {
    expect(parseLastPageFromLinkHeader(null)).toBeNull();
    expect(
      parseLastPageFromLinkHeader(
        '<https://api.github.com/repositories/123/commits?per_page=1&page=1>; rel="first"',
      ),
    ).toBeNull();
  });
});

describe('parsePrereleaseVersionCode', () => {
  it('parses v<digits> tags and ignores semver or arbitrary tags', () => {
    expect(parsePrereleaseVersionCode('v1998')).toBe(1998);
    expect(parsePrereleaseVersionCode('v1')).toBe(1);
    expect(parsePrereleaseVersionCode('v1.2.3')).toBeNull();
    expect(parsePrereleaseVersionCode('latest')).toBeNull();
  });
});

describe('selectActiveAndLatestRuns', () => {
  it('returns active run separately from latest completed run', () => {
    const runs = [
      {
        id: 1,
        status: 'completed',
        conclusion: 'success',
        head_sha: 'aaa1111',
        html_url: 'https://github.com/o/r/actions/runs/1',
        created_at: '2026-12-12T10:00:00Z',
        updated_at: '2026-12-12T10:15:00Z',
      },
      {
        id: 2,
        status: 'in_progress',
        conclusion: null,
        head_sha: 'bbb2222',
        html_url: 'https://github.com/o/r/actions/runs/2',
        created_at: '2026-12-12T11:00:00Z',
        updated_at: '2026-12-12T11:05:00Z',
      },
    ];
    const picked = selectActiveAndLatestRuns(runs);
    expect(picked.active?.id).toBe(2);
    expect(picked.latest?.id).toBe(1);
  });
});

describe('fetchGitHubAppData', () => {
  it('resolves active run versionCode, main HEAD, release, and uploadInProgress', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/actions/workflows/ci.yml/runs')) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 50,
                name: 'ci',
                status: 'in_progress',
                conclusion: null,
                head_sha: 'abcdef1234567890',
                display_title: 'Improve widget refresh',
                html_url: 'https://github.com/owner/example/actions/runs/50',
                created_at: '2026-12-12T12:00:00Z',
                updated_at: '2026-12-12T12:04:00Z',
              },
              {
                id: 49,
                name: 'ci',
                status: 'completed',
                conclusion: 'failure',
                head_sha: '1111111234567890',
                display_title: 'Fix crash on startup',
                html_url: 'https://github.com/owner/example/actions/runs/49',
                created_at: '2026-12-12T11:00:00Z',
                updated_at: '2026-12-12T11:10:00Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/commits?sha=main')) {
        return new Response(
          JSON.stringify([
            {
              sha: 'abcdef1234567890',
              html_url: 'https://github.com/owner/example/commit/abcdef1',
              commit: {
                message: 'Improve widget refresh\n\nDetails',
                committer: { date: '2026-12-12T11:59:00Z' },
              },
            },
          ]),
          {
            status: 200,
            headers: {
              Link: '<https://api.github.com/repos/owner/example/commits?sha=main&per_page=1&page=120>; rel="last"',
            },
          },
        );
      }
      if (url.includes('/commits?sha=1111111234567890')) {
        return new Response(
          JSON.stringify([{ sha: '1111111234567890', html_url: '', commit: { message: 'Fix crash' } }]),
          {
            status: 200,
            headers: {
              Link: '<https://api.github.com/repos/owner/example/commits?sha=1111111234567890&per_page=1&page=119>; rel="last"',
            },
          },
        );
      }
      if (url.includes('/releases')) {
        return new Response(
          JSON.stringify([
            {
              tag_name: 'v118',
              name: 'versionCode 118',
              prerelease: true,
              draft: false,
              published_at: '2026-12-11T09:00:00Z',
              html_url: 'https://github.com/owner/example/releases/tag/v118',
            },
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith('/repos/owner/example')) {
        return new Response(JSON.stringify({ open_issues_count: 7 }), {
          status: 200,
        });
      }
      if (url.includes('/pulls?state=open&per_page=1')) {
        return new Response(JSON.stringify([{ number: 10 }]), {
          status: 200,
          headers: {
            Link: '<https://api.github.com/repos/owner/example/pulls?state=open&per_page=1&page=2>; rel="last"',
          },
        });
      }
      if (url.includes('/actions/runs/49/jobs')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 501,
                name: 'classify',
                status: 'completed',
                conclusion: 'success',
                html_url: 'https://github.com/owner/example/actions/runs/49/job/501',
                steps: [{ name: 'Checkout', conclusion: 'success' }],
              },
              {
                id: 502,
                name: 'check',
                status: 'completed',
                conclusion: 'failure',
                html_url: 'https://github.com/owner/example/actions/runs/49/job/502',
                steps: [
                  { name: 'Checkout', conclusion: 'success' },
                  { name: 'Run pnpm test', conclusion: 'failure' },
                ],
              },
              {
                id: 503,
                name: 'deploy',
                status: 'completed',
                conclusion: 'skipped',
                html_url: 'https://github.com/owner/example/actions/runs/49/job/503',
                steps: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const data = await fetchGitHubAppData(
      {
        id: 'example',
        name: 'Example',
        repo: 'owner/example',
        packageName: 'app.example',
      },
      'test-token',
      mockFetch as unknown as typeof fetch,
    );

    expect(data.error).toBeNull();
    expect(data.uploadInProgress).toBe(true);
    expect(data.main.versionCode).toBe(120);
    expect(data.activeRun?.versionCode).toBe(120);
    expect(data.latestRun?.versionCode).toBe(119);
    expect(data.latestRun?.conclusion).toBe('failure');
    expect(data.latestRun?.failedJobs).toEqual([
      {
        id: 502,
        name: 'check',
        conclusion: 'failure',
        url: 'https://github.com/owner/example/actions/runs/49/job/502',
        failedSteps: ['Run pnpm test'],
      },
    ]);
    expect(data.githubRelease?.versionCode).toBe(118);
    expect(data.githubCounts).toEqual({
      openIssues: 5,
      openPullRequests: 2,
    });
  });

  it('skips jobs lookup for passing runs and handles jobs API failures gracefully', async () => {
    const calledUrls: string[] = [];
    const passingFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('/actions/workflows/ci.yml/runs')) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 60,
                name: 'ci',
                status: 'completed',
                conclusion: 'success',
                head_sha: 'abcdef1234567890',
                display_title: 'Green build',
                html_url: 'https://github.com/owner/example/actions/runs/60',
                created_at: '2026-12-12T12:00:00Z',
                updated_at: '2026-12-12T12:04:00Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/commits?sha=main')) {
        return new Response(
          JSON.stringify([
            {
              sha: 'abcdef1234567890',
              html_url: 'https://github.com/owner/example/commit/abcdef1',
              commit: { message: 'Green build' },
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes('/releases')) return new Response('[]', { status: 200 });
      if (url.endsWith('/repos/owner/example')) {
        return new Response(JSON.stringify({ open_issues_count: 0 }), { status: 200 });
      }
      if (url.includes('/pulls?state=open&per_page=1')) {
        return new Response('[]', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const passing = await fetchGitHubAppData(
      { id: 'example', name: 'Example', repo: 'owner/example', packageName: 'app.example' },
      'test-token',
      passingFetch as unknown as typeof fetch,
    );
    expect(passing.latestRun?.failedJobs).toBeUndefined();
    expect(calledUrls.some((u) => u.includes('/jobs'))).toBe(false);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failingJobsFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/actions/workflows/ci.yml/runs')) {
          return new Response(
            JSON.stringify({
              workflow_runs: [
                {
                  id: 61,
                  name: 'ci',
                  status: 'completed',
                  conclusion: 'failure',
                  head_sha: 'abcdef1234567890',
                  display_title: 'Broken build',
                  html_url: 'https://github.com/owner/example/actions/runs/61',
                  created_at: '2026-12-12T12:00:00Z',
                  updated_at: '2026-12-12T12:04:00Z',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/actions/runs/61/jobs')) {
          return new Response('server error', { status: 502 });
        }
        if (url.includes('/commits?sha=main')) {
          return new Response(
            JSON.stringify([
              {
                sha: 'abcdef1234567890',
                html_url: 'https://github.com/owner/example/commit/abcdef1',
                commit: { message: 'Broken build' },
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes('/releases')) return new Response('[]', { status: 200 });
        if (url.endsWith('/repos/owner/example')) {
          return new Response(JSON.stringify({ open_issues_count: 0 }), { status: 200 });
        }
        if (url.includes('/pulls?state=open&per_page=1')) {
          return new Response('[]', { status: 200 });
        }
        return new Response('not found', { status: 404 });
      });

      const failed = await fetchGitHubAppData(
        { id: 'example', name: 'Example', repo: 'owner/example', packageName: 'app.example' },
        'test-token',
        failingJobsFetch as unknown as typeof fetch,
      );
      expect(failed.error).toBeNull();
      expect(failed.latestRun?.conclusion).toBe('failure');
      expect(failed.latestRun?.failedJobs).toBeUndefined();
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('release-worthy commit filtering', () => {
  it('skips docs/ci/internal/refactor/test/todo/build prefixes and keeps user-facing commits', () => {
    expect(isReleaseWorthyCommitSubject('docs: Sync AGENTS.md')).toBe(false);
    expect(isReleaseWorthyCommitSubject('ci: Coalesce main runs')).toBe(false);
    expect(isReleaseWorthyCommitSubject('internal: Bump lint baseline')).toBe(false);
    expect(isReleaseWorthyCommitSubject('tests: Add fixture')).toBe(false);
    expect(isReleaseWorthyCommitSubject('Fix crash on startup')).toBe(true);
    expect(isReleaseWorthyCommitSubject('Show live platform badge')).toBe(true);
  });

  it('returns 0 when compare shows only docs/dotfile changes or non-release prefixes', async () => {
    const docsOnlyFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ahead_by: 2,
          files: [{ filename: 'AGENTS.md' }, { filename: '.github/workflows/ci.yml' }],
          commits: [
            { commit: { message: 'Update workflow and AGENTS.md' } },
            { commit: { message: 'docs: Sync fleet conventions' } },
          ],
        }),
        { status: 200 },
      ),
    );
    expect(
      await fetchReleaseWorthyCountSince(
        'owner/app',
        100,
        2,
        undefined,
        docsOnlyFetch as unknown as typeof fetch,
      ),
    ).toBe(0);

    const mixedFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ahead_by: 3,
          files: [{ filename: 'app/src/Main.kt' }, { filename: 'README.md' }],
          commits: [
            { commit: { message: 'docs: Update README' } },
            { commit: { message: 'Fix departure sorting' } },
            { commit: { message: 'ci: Speed up cache' } },
          ],
        }),
        { status: 200 },
      ),
    );
    expect(
      await fetchReleaseWorthyCountSince(
        'owner/app',
        100,
        3,
        undefined,
        mixedFetch as unknown as typeof fetch,
      ),
    ).toBe(1);
  });
});
