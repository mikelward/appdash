import { describe, expect, it } from 'vitest';
import {
  getAppDotTone,
  getAppIdFromPath,
  getAppPath,
  isFailedRun,
  partitionAppsForOps,
} from './format.ts';
import type { AppStatus } from './types.ts';

function makeApp(
  id: string,
  name: string,
  overrides: Partial<AppStatus> = {},
): AppStatus {
  return {
    id,
    name,
    repo: `owner/${id}`,
    packageName: `app.${id}`,
    repoUrl: `https://github.com/owner/${id}`,
    actionsUrl: `https://github.com/owner/${id}/actions`,
    issuesUrl: `https://github.com/owner/${id}/issues`,
    pullsUrl: `https://github.com/owner/${id}/pulls`,
    playConsoleUrl: `https://play.google.com/console/u/0/developers?q=app.${id}`,
    playStoreUrl: `https://play.google.com/store/apps/details?id=app.${id}`,
    main: {
      versionCode: 100,
      shortSha: 'abc1234',
      commitTitle: 'Update app',
      committedAt: '2026-12-12T10:00:00Z',
      url: `https://github.com/owner/${id}/commit/abc1234`,
    },
    ci: {
      activeRun: null,
      latestRun: {
        id: 1,
        workflow: 'ci',
        status: 'completed',
        conclusion: 'success',
        headSha: 'abc1234567890',
        shortSha: 'abc1234',
        commitTitle: 'Update app',
        versionCode: 100,
        url: `https://github.com/owner/${id}/actions/runs/1`,
        createdAt: '2026-12-12T10:00:00Z',
        updatedAt: '2026-12-12T10:05:00Z',
      },
      error: null,
    },
    githubRelease: {
      tagName: 'v100',
      versionCode: 100,
      name: 'versionCode 100',
      prerelease: true,
      publishedAt: '2026-12-12T10:05:00Z',
      url: `https://github.com/owner/${id}/releases/tag/v100`,
    },
    githubCounts: {
      openIssues: 0,
      openPullRequests: 0,
    },
    play: {
      state: 'ok',
      tracks: {
        internal: {
          track: 'internal',
          versionCode: 100,
          versionCodes: [100],
          versionName: '1.0.0',
          status: 'completed',
          userFraction: null,
          releaseNotes: null,
        },
      },
      error: null,
      cachedAt: '2026-12-12T10:06:00Z',
    },
    ...overrides,
  };
}

describe('partitionAppsForOps', () => {
  it('partitions active/failing/behind apps ahead of up-to-date apps in urgency order', () => {
    const syncedZ = makeApp('z', 'Zeta');
    const syncedA = makeApp('a', 'Alpha');
    const behind = makeApp('behind', 'Behind', {
      main: {
        versionCode: 105,
        shortSha: 'bbb1234',
        commitTitle: 'Ahead commit',
        committedAt: '2026-12-12T11:00:00Z',
        url: null,
      },
    });
    const failed = makeApp('failed', 'Failed', {
      ci: {
        activeRun: null,
        latestRun: {
          id: 2,
          workflow: 'ci',
          status: 'completed',
          conclusion: 'failure',
          headSha: 'fff1234567890',
          shortSha: 'fff1234',
          commitTitle: 'Broken build',
          versionCode: 100,
          url: 'https://github.com/owner/failed/actions/runs/2',
          createdAt: '2026-12-12T11:00:00Z',
          updatedAt: '2026-12-12T11:05:00Z',
        },
        error: null,
      },
    });
    const building = makeApp('building', 'Building', {
      ci: {
        activeRun: {
          id: 3,
          workflow: 'ci',
          status: 'in_progress',
          conclusion: null,
          headSha: 'ccc1234567890',
          shortSha: 'ccc1234',
          commitTitle: 'In progress',
          versionCode: 101,
          url: 'https://github.com/owner/building/actions/runs/3',
          createdAt: '2026-12-12T12:00:00Z',
          updatedAt: '2026-12-12T12:01:00Z',
        },
        latestRun: null,
        error: null,
      },
    });

    const { active, upToDate } = partitionAppsForOps([
      syncedZ,
      behind,
      syncedA,
      failed,
      building,
    ]);

    expect(active.map((a) => a.id)).toEqual(['building', 'failed', 'behind']);
    expect(upToDate.map((a) => a.id)).toEqual(['a', 'z']);
    expect(getAppDotTone(building)).toBe('running');
    expect(getAppDotTone(failed)).toBe('failure');
    expect(getAppDotTone(behind)).toBe('warning');
    expect(getAppDotTone(syncedA)).toBe('success');
  });

  it('treats an app with only non-release commits ahead of Internal Beta as up to date', () => {
    const docsOnlyAhead = makeApp('docs-only', 'DocsOnly', {
      main: {
        versionCode: 106,
        shortSha: 'ddd1234',
        commitTitle: 'docs: Sync AGENTS.md',
        committedAt: '2026-12-12T12:00:00Z',
        url: null,
        releaseWorthyBehindInternal: 0,
      },
    });
    const { active, upToDate } = partitionAppsForOps([docsOnlyAhead]);
    expect(active).toEqual([]);
    expect(upToDate.map((a) => a.id)).toEqual(['docs-only']);
    expect(getAppDotTone(docsOnlyAhead)).toBe('success');
  });
});

describe('isFailedRun', () => {
  it('identifies failure, timed_out, and startup_failure conclusions', () => {
    const base = makeApp('a', 'Alpha').ci.latestRun!;
    expect(isFailedRun({ ...base, conclusion: 'failure' })).toBe(true);
    expect(isFailedRun({ ...base, conclusion: 'timed_out' })).toBe(true);
    expect(isFailedRun({ ...base, conclusion: 'startup_failure' })).toBe(true);
    expect(isFailedRun({ ...base, conclusion: 'success' })).toBe(false);
    expect(isFailedRun({ ...base, conclusion: 'cancelled' })).toBe(false);
    expect(isFailedRun(null)).toBe(false);
  });
});

describe('app detail routes', () => {
  it('builds and parses /apps/<id> paths safely', () => {
    expect(getAppPath('travelmo')).toBe('/apps/travelmo');
    expect(getAppPath('my app')).toBe('/apps/my%20app');
    expect(getAppIdFromPath('/apps/travelmo')).toBe('travelmo');
    expect(getAppIdFromPath('/apps/travelmo/')).toBe('travelmo');
    expect(getAppIdFromPath('/apps/my%20app')).toBe('my app');
    expect(getAppIdFromPath('/')).toBeNull();
    expect(getAppIdFromPath('/apps/')).toBeNull();
    expect(getAppIdFromPath('/apps/a/b')).toBeNull();
    expect(getAppIdFromPath('/apps/%E0%A4%A')).toBeNull();
  });
});
