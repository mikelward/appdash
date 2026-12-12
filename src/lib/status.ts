import { parseAppsConfig } from './config.ts';
import { fetchGitHubAppData } from './github.ts';
import { fetchPlayStatus } from './play.ts';
import type { AppConfig, AppStatus, StatusResponse } from './types.ts';

export interface BuildStatusOptions {
  env?: Record<string, string | undefined>;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

function resolvePlayCredentials(
  app: AppConfig,
  env: Record<string, string | undefined>,
): string | undefined {
  if (app.playSecretEnv) {
    return env[app.playSecretEnv];
  }
  return env.PLAY_SERVICE_ACCOUNT_JSON;
}

export async function buildStatusResponse(
  options: BuildStatusOptions = {},
): Promise<StatusResponse> {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const parsed = parseAppsConfig(env.APPDASH_APPS);
  const githubToken = env.GITHUB_TOKEN?.trim() || undefined;
  const hasPlayCredentials = Boolean(
    env.PLAY_SERVICE_ACCOUNT_JSON?.trim() ||
      parsed.apps.some((app) => app.playSecretEnv && env[app.playSecretEnv]?.trim()),
  );

  if (!parsed.configured) {
    return {
      generatedAt: new Date(nowMs).toISOString(),
      apps: [],
      configured: false,
      hasGitHubToken: Boolean(githubToken),
      hasPlayCredentials,
      configError: parsed.error,
    };
  }

  const apps: AppStatus[] = await Promise.all(
    parsed.apps.map(async (app) => {
      const gh = await fetchGitHubAppData(app, githubToken, options.fetchImpl);
      const play = await fetchPlayStatus(
        app.packageName,
        resolvePlayCredentials(app, env),
        {
          uploadInProgress: gh.uploadInProgress,
          forceRefresh: options.forceRefresh,
          fetchImpl: options.fetchImpl,
          nowMs,
        },
      );

      return {
        id: app.id,
        name: app.name,
        repo: app.repo,
        packageName: app.packageName,
        repoUrl: `https://github.com/${app.repo}`,
        actionsUrl: `https://github.com/${app.repo}/actions`,
        issuesUrl: `https://github.com/${app.repo}/issues`,
        pullsUrl: `https://github.com/${app.repo}/pulls`,
        playConsoleUrl: `https://play.google.com/console/u/0/developers?q=${encodeURIComponent(app.packageName)}`,
        playStoreUrl: `https://play.google.com/store/apps/details?id=${encodeURIComponent(app.packageName)}`,
        main: gh.main,
        ci: {
          activeRun: gh.activeRun,
          latestRun: gh.latestRun,
          error: gh.error,
        },
        githubRelease: gh.githubRelease,
        githubCounts: gh.githubCounts,
        play,
      };
    }),
  );

  return {
    generatedAt: new Date(nowMs).toISOString(),
    apps,
    configured: true,
    hasGitHubToken: Boolean(githubToken),
    hasPlayCredentials,
    configError: null,
  };
}
