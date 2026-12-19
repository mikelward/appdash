import type { AppStatus, CiRunSummary, PlayTrackRelease } from './types.ts';

export function formatRelativeTime(
  isoString: string | null | undefined,
  nowMs = Date.now(),
): string {
  if (!isoString) return '—';
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return '—';
  const diffSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSeconds < 45) return 'just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  return `${diffMonths}mo ago`;
}

export function formatVersionCode(code: number | null | undefined): string {
  if (code == null || !Number.isFinite(code)) return '—';
  return `v${code}`;
}

export function formatPlayStatusLabel(release: PlayTrackRelease): string {
  switch (release.status) {
    case 'completed':
      return 'Live';
    case 'inProgress':
      return release.userFraction != null
        ? `Rollout ${Math.round(release.userFraction * 100)}%`
        : 'Rolling out';
    case 'halted':
      return 'Halted';
    case 'draft':
      return 'Draft';
    default:
      return release.status;
  }
}

export type CiTone = 'running' | 'success' | 'failure' | 'neutral';

export function getCiDisplay(run: CiRunSummary | null): {
  label: string;
  tone: CiTone;
} {
  if (!run) {
    return { label: 'No runs', tone: 'neutral' };
  }
  if (run.status === 'in_progress') {
    return { label: 'Building', tone: 'running' };
  }
  if (
    run.status === 'queued' ||
    run.status === 'waiting' ||
    run.status === 'pending' ||
    run.status === 'requested'
  ) {
    return { label: 'Queued', tone: 'running' };
  }
  switch (run.conclusion) {
    case 'success':
      return { label: 'Passed', tone: 'success' };
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return { label: 'Failed', tone: 'failure' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    case 'skipped':
      return { label: 'Skipped', tone: 'neutral' };
    default:
      return { label: run.conclusion || run.status, tone: 'neutral' };
  }
}

export function getCommitsAheadOfInternal(app: AppStatus): number | null {
  if (app.main.releaseWorthyBehindInternal != null) {
    return app.main.releaseWorthyBehindInternal;
  }
  const mainCode = app.main.versionCode;
  const internalCode =
    app.play.tracks.internal?.versionCode ?? app.githubRelease?.versionCode ?? null;
  if (mainCode == null || internalCode == null) return null;
  const delta = mainCode - internalCode;
  return delta > 0 ? delta : 0;
}

export function isFailedRun(run: CiRunSummary | null | undefined): boolean {
  if (!run) return false;
  return (
    run.conclusion === 'failure' ||
    run.conclusion === 'timed_out' ||
    run.conclusion === 'startup_failure'
  );
}

export function appNeedsAttention(app: AppStatus): boolean {
  if (app.ci.error || app.play.state === 'error') return true;
  if (!app.ci.activeRun && isFailedRun(app.ci.latestRun)) {
    return true;
  }
  if (app.play.tracks.internal?.status === 'halted') return true;
  return false;
}

export type DotTone = 'running' | 'failure' | 'warning' | 'success' | 'neutral';

export function getAppDotTone(app: AppStatus): DotTone {
  if (app.ci.activeRun) return 'running';
  if (appNeedsAttention(app)) return 'failure';
  if (app.play.state === 'upload_in_progress') return 'warning';
  if ((getCommitsAheadOfInternal(app) ?? 0) > 0) return 'warning';
  if (app.ci.latestRun?.conclusion === 'success') return 'success';
  return 'neutral';
}

export function getAppUrgencyRank(app: AppStatus): number {
  if (app.ci.activeRun) return 0;
  if (appNeedsAttention(app)) return 1;
  if (app.play.state === 'upload_in_progress') return 2;
  if ((getCommitsAheadOfInternal(app) ?? 0) > 0) return 3;
  return 4;
}

export function partitionAppsForOps(apps: AppStatus[]): {
  active: AppStatus[];
  upToDate: AppStatus[];
} {
  const active: AppStatus[] = [];
  const upToDate: AppStatus[] = [];

  for (const app of apps) {
    if (getAppUrgencyRank(app) < 4) {
      active.push(app);
    } else {
      upToDate.push(app);
    }
  }

  active.sort((a, b) => {
    const rankDiff = getAppUrgencyRank(a) - getAppUrgencyRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });

  upToDate.sort((a, b) => a.name.localeCompare(b.name));

  return { active, upToDate };
}

export function getAppPath(appId: string): string {
  return `/apps/${encodeURIComponent(appId)}`;
}

export function getAppIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/apps\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded || null;
  } catch {
    return null;
  }
}
