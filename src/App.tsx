import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  appNeedsAttention,
  formatPlayStatusLabel,
  formatRelativeTime,
  formatVersionCode,
  getAppDotTone,
  getAppIdFromPath,
  getAppPath,
  getCiDisplay,
  getCommitsAheadOfInternal,
  isFailedRun,
  partitionAppsForOps,
} from './lib/format.ts';
import type {
  AppStatus,
  AuthStatusResponse,
  PlayTrackName,
  StatusResponse,
  UnreleasedCommitsResponse,
} from './lib/types.ts';

type FilterMode = 'all' | 'building' | 'attention' | 'behind';
type ThemeMode = 'system' | 'light' | 'dark';

const AUTO_REFRESH_MS = 60_000;
const SECONDARY_TRACKS: Array<{ key: PlayTrackName; label: string }> = [
  { key: 'beta', label: 'Open (Beta)' },
  { key: 'alpha', label: 'Closed (Alpha)' },
];

function formatCount(n: number | null | undefined): string {
  return n == null ? '—' : String(n);
}

function isPlainLeftClick(e: React.MouseEvent): boolean {
  return (
    e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
  );
}

function AppRow({
  app,
  onOpen,
}: {
  app: AppStatus;
  onOpen: () => void;
}) {
  const dotTone = getAppDotTone(app);
  const activeRun = app.ci.activeRun;
  const primaryRun = activeRun ?? app.ci.latestRun;
  const ciDisplay = app.ci.error
    ? { label: 'CI error', tone: 'failure' as const }
    : getCiDisplay(primaryRun);
  const publicTrack = app.play.tracks.production;
  const internalCode =
    app.play.tracks.internal?.versionCode ?? app.githubRelease?.versionCode ?? null;
  const openBugs = app.githubCounts.openIssues;
  const openPrs = app.githubCounts.openPullRequests;

  return (
    <a
      href={getAppPath(app.id)}
      className="ops-row"
      onClick={(e) => {
        if (isPlainLeftClick(e)) {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="ops-row-left">
        <span
          className={`status-dot dot-${dotTone} ${dotTone === 'running' ? 'pulse-dot' : ''}`}
          aria-hidden="true"
        />
        <span className="ops-app-name">{app.name}</span>
        <span className="ops-app-pkg mono">{app.packageName}</span>
      </div>

      <div className="ops-row-right">
        <span className="ops-metric ops-public">
          <span className="ops-metric-label">Public</span>
          <strong className="mono">
            {formatVersionCode(publicTrack?.versionCode)}
          </strong>
          {publicTrack?.userFraction != null &&
            publicTrack.status === 'inProgress' && (
              <span className="rollout-pct">
                {Math.round(publicTrack.userFraction * 100)}%
              </span>
            )}
        </span>

        <span className="ops-metric">
          <span className="ops-metric-label">Internal</span>
          <strong className="mono">{formatVersionCode(internalCode)}</strong>
        </span>

        <span
          className={`ops-count mono ${openBugs != null && openBugs > 0 ? 'has-items' : ''}`}
          title="Open bugs / issues"
        >
          {formatCount(openBugs)}{' '}
          <span className="ops-count-unit">{openBugs === 1 ? 'bug' : 'bugs'}</span>
        </span>

        <span
          className={`ops-count mono ${openPrs != null && openPrs > 0 ? 'has-items' : ''}`}
          title="Open pull requests"
        >
          {formatCount(openPrs)}{' '}
          <span className="ops-count-unit">{openPrs === 1 ? 'PR' : 'PRs'}</span>
        </span>

        <span className={`badge badge-${ciDisplay.tone}`}>
          {ciDisplay.tone === 'running' && <span className="pulse-dot" />}
          {ciDisplay.label}
          {!app.ci.error && primaryRun?.versionCode != null && (
            <span className="mono">{formatVersionCode(primaryRun.versionCode)}</span>
          )}
        </span>

        <span className="ops-row-chevron" aria-hidden="true">
          ›
        </span>
      </div>
    </a>
  );
}

interface DiffTarget {
  key: string;
  label: string;
  fromVersionCode: number;
  count: number;
}

function getBehindCount(
  mainCode: number | null | undefined,
  trackCode: number | null | undefined,
): number | null {
  if (mainCode == null || trackCode == null) return null;
  const delta = mainCode - trackCode;
  return delta > 0 ? delta : 0;
}

function BehindButton({
  count,
  active,
  label,
  muted = false,
  suffix = 'behind',
  onClick,
}: {
  count: number;
  active: boolean;
  label: string;
  muted?: boolean;
  suffix?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`behind-btn mono ${muted ? 'muted' : ''} ${active ? 'active' : ''}`}
      onClick={onClick}
      aria-expanded={active}
      title={`Show commits since ${label}`}
    >
      {count} {suffix}
    </button>
  );
}

function AppInspector({ app }: { app: AppStatus }) {
  const publicTrack = app.play.tracks.production;
  const internalTrack = app.play.tracks.internal;
  const activeRun = app.ci.activeRun;
  const latestRun = app.ci.latestRun;
  const primaryRun = activeRun ?? latestRun;
  const ciDisplay = app.ci.error
    ? { label: 'CI error', tone: 'failure' as const }
    : getCiDisplay(primaryRun);
  const internalCode =
    internalTrack?.versionCode ?? app.githubRelease?.versionCode ?? null;
  const openBugs = app.githubCounts.openIssues;
  const openPrs = app.githubCounts.openPullRequests;

  const publicBehind = getBehindCount(app.main.versionCode, publicTrack?.versionCode);
  const internalRawBehind = getBehindCount(app.main.versionCode, internalCode);
  const internalReleaseWorthyBehind =
    app.main.releaseWorthyBehindInternal ?? internalRawBehind;

  const [activeDiff, setActiveDiff] = useState<DiffTarget | null>(null);
  const [diffCache, setDiffCache] = useState<
    Record<string, UnreleasedCommitsResponse>
  >({});
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  useEffect(() => {
    setActiveDiff(null);
    setDiffError(null);
    setDiffLoading(false);
  }, [app.id]);

  const toggleDiff = useCallback(
    async (target: DiffTarget) => {
      if (activeDiff?.key === target.key) {
        setActiveDiff(null);
        setDiffError(null);
        return;
      }

      setActiveDiff(target);
      setDiffError(null);

      const cacheKey = `${app.id}:${target.fromVersionCode}:${app.main.versionCode ?? ''}`;
      if (diffCache[cacheKey]) {
        setDiffLoading(false);
        return;
      }

      setDiffLoading(true);
      try {
        const params = new URLSearchParams({
          appId: app.id,
          from: String(target.fromVersionCode),
          count: String(target.count),
        });
        const res = await fetch(`/api/commits?${params.toString()}`, {
          credentials: 'same-origin',
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error || `Server returned ${res.status}`);
        }
        const payload = (await res.json()) as UnreleasedCommitsResponse;
        setDiffCache((prev) => ({ ...prev, [cacheKey]: payload }));
      } catch (err) {
        setDiffError(
          err instanceof Error
            ? err.message
            : 'Failed to load unreleased commits',
        );
      } finally {
        setDiffLoading(false);
      }
    },
    [activeDiff?.key, app.id, app.main.versionCode, diffCache],
  );

  const activeDiffCacheKey = activeDiff
    ? `${app.id}:${activeDiff.fromVersionCode}:${app.main.versionCode ?? ''}`
    : null;
  const activeDiffData = activeDiffCacheKey
    ? diffCache[activeDiffCacheKey]
    : null;

  return (
    <article
      className="inspector detail-card"
      aria-label={`${app.name} details`}
    >
      <div className="inspector-header">
        <div className="inspector-title-group">
          <h2>{app.name}</h2>
          <div className="app-package mono">{app.packageName}</div>
        </div>
        {!app.ci.error && primaryRun?.url ? (
          <a
            href={primaryRun.url}
            target="_blank"
            rel="noreferrer"
            className={`badge badge-${ciDisplay.tone} badge-link`}
            title={`Open ${primaryRun.workflow} run on GitHub`}
          >
            {ciDisplay.tone === 'running' && <span className="pulse-dot" />}
            {ciDisplay.label} ↗
          </a>
        ) : (
          <span className={`badge badge-${ciDisplay.tone}`}>
            {ciDisplay.tone === 'running' && <span className="pulse-dot" />}
            {ciDisplay.label}
          </span>
        )}
      </div>

      <div className="header-links">
        <a
          className="link-chip"
          href={app.repoUrl}
          target="_blank"
          rel="noreferrer"
        >
          GitHub
        </a>
        <a
          className="link-chip"
          href={app.actionsUrl}
          target="_blank"
          rel="noreferrer"
        >
          Actions
        </a>
        <a
          className="link-chip"
          href={app.issuesUrl}
          target="_blank"
          rel="noreferrer"
        >
          Bugs ({formatCount(openBugs)})
        </a>
        <a
          className="link-chip"
          href={app.pullsUrl}
          target="_blank"
          rel="noreferrer"
        >
          PRs ({formatCount(openPrs)})
        </a>
        <a
          className="link-chip"
          href={app.playConsoleUrl}
          target="_blank"
          rel="noreferrer"
        >
          Play Console
        </a>
        <a
          className="link-chip"
          href={app.playStoreUrl}
          target="_blank"
          rel="noreferrer"
        >
          Store
        </a>
      </div>

      {!app.ci.error && !activeRun && latestRun && isFailedRun(latestRun) && (
        <section
          className="ci-failure-panel"
          aria-label="Latest CI failure details"
        >
          <div className="ci-failure-header">
            <div className="ci-failure-heading">
              <span className="ci-failure-title">Latest CI failed</span>
              <span className="ci-failure-meta">
                {latestRun.workflow}
                {latestRun.versionCode != null && (
                  <>
                    {' '}
                    ·{' '}
                    <span className="mono">
                      {formatVersionCode(latestRun.versionCode)}
                    </span>
                  </>
                )}{' '}
                · {formatRelativeTime(latestRun.updatedAt)}
              </span>
            </div>
            <a
              className="ci-failure-run-link"
              href={latestRun.url}
              target="_blank"
              rel="noreferrer"
            >
              View run ↗
            </a>
          </div>
          <div className="ci-failure-commit">
            <span className="ci-failure-sha mono">{latestRun.shortSha}</span>
            {latestRun.commitTitle}
          </div>
          {latestRun.failedJobs && latestRun.failedJobs.length > 0 ? (
            <ul className="failed-job-list">
              {latestRun.failedJobs.map((job) => (
                <li key={job.id}>
                  <a
                    href={job.url}
                    target="_blank"
                    rel="noreferrer"
                    className="failed-job-link"
                  >
                    <span className="failed-job-info">
                      <span className="failed-job-name">{job.name}</span>
                      <span className="failed-job-step">
                        {job.failedSteps.length > 0
                          ? job.failedSteps.join(', ')
                          : job.conclusion.replaceAll('_', ' ')}
                      </span>
                    </span>
                    <span className="failed-job-arrow" aria-hidden="true">
                      ↗
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : latestRun.conclusion === 'startup_failure' ? (
            <div className="tile-sub">
              Workflow failed to start before running jobs.
            </div>
          ) : null}
        </section>
      )}

      <div className="inspector-tiles">
        <div className="tile">
          <div className="tile-label">
            <span>Public</span>
            {publicTrack ? (
              <span
                className={`badge ${
                  publicTrack.status === 'halted'
                    ? 'badge-failure'
                    : publicTrack.status === 'draft'
                      ? 'badge-neutral'
                      : 'badge-success'
                }`}
              >
                {formatPlayStatusLabel(publicTrack)}
              </span>
            ) : app.play.state === 'unconfigured' ? (
              <span className="badge badge-neutral">Play off</span>
            ) : null}
          </div>
          <div className="tile-value mono">
            {formatVersionCode(publicTrack?.versionCode)}
            {publicTrack?.versionName && (
              <span className="version-name">{publicTrack.versionName}</span>
            )}
          </div>
          <div className="tile-footer">
            {publicBehind != null &&
            publicBehind > 0 &&
            publicTrack?.versionCode != null ? (
              <BehindButton
                count={publicBehind}
                active={activeDiff?.key === 'production'}
                label="Public"
                onClick={() =>
                  void toggleDiff({
                    key: 'production',
                    label: 'Public',
                    fromVersionCode: publicTrack.versionCode!,
                    count: publicBehind,
                  })
                }
              />
            ) : (
              <span className="tile-sub">
                {publicTrack
                  ? 'Up to date'
                  : app.play.state === 'unconfigured'
                    ? 'Configure Play API'
                    : app.play.state === 'upload_in_progress'
                      ? 'Skipped while CI runs'
                      : 'Not on production'}
              </span>
            )}
          </div>
        </div>

        <div className="tile">
          <div className="tile-label">
            <span>Internal Beta</span>
            {app.play.state === 'ok' && internalTrack && (
              <span
                className={`badge ${
                  internalTrack.status === 'halted'
                    ? 'badge-failure'
                    : internalTrack.status === 'draft'
                      ? 'badge-neutral'
                      : 'badge-success'
                }`}
              >
                {formatPlayStatusLabel(internalTrack)}
              </span>
            )}
            {app.play.state === 'upload_in_progress' && (
              <span className="badge badge-warning">Upload active</span>
            )}
            {app.play.state === 'unconfigured' && (
              <span className="badge badge-neutral">GH fallback</span>
            )}
            {app.play.state === 'error' && (
              <span className="badge badge-failure">Play error</span>
            )}
          </div>
          <div className="tile-value mono">
            {formatVersionCode(internalCode)}
            {internalTrack?.versionName && (
              <span className="version-name">{internalTrack.versionName}</span>
            )}
          </div>
          {app.play.state === 'error' && app.play.error ? (
            <div className="error-inline">{app.play.error}</div>
          ) : (
            <div className="tile-footer">
              {internalReleaseWorthyBehind != null &&
              internalReleaseWorthyBehind > 0 &&
              internalCode != null ? (
                <BehindButton
                  count={internalReleaseWorthyBehind}
                  active={activeDiff?.key === 'internal'}
                  label="Internal Beta"
                  onClick={() =>
                    void toggleDiff({
                      key: 'internal',
                      label: 'Internal Beta',
                      fromVersionCode: internalCode,
                      count: internalRawBehind ?? internalReleaseWorthyBehind,
                    })
                  }
                />
              ) : internalRawBehind != null &&
                internalRawBehind > 0 &&
                internalCode != null ? (
                <BehindButton
                  count={internalRawBehind}
                  active={activeDiff?.key === 'internal'}
                  label="Internal Beta"
                  muted
                  suffix="non-release"
                  onClick={() =>
                    void toggleDiff({
                      key: 'internal',
                      label: 'Internal Beta',
                      fromVersionCode: internalCode,
                      count: internalRawBehind,
                    })
                  }
                />
              ) : (
                <span className="tile-sub">
                  {app.play.state === 'upload_in_progress'
                    ? 'Play edit skipped while CI runs'
                    : internalCode == null
                      ? 'No release found'
                      : app.play.cachedAt
                        ? `Up to date · ${formatRelativeTime(app.play.cachedAt)}`
                        : app.githubRelease
                          ? `Up to date · GH ${formatRelativeTime(app.githubRelease.publishedAt)}`
                          : 'Up to date'}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {activeDiff && (
        <section
          className="diff-panel"
          aria-label={`Unreleased commits for ${activeDiff.label}`}
        >
          <div className="diff-panel-header">
            <span className="section-heading">
              Unreleased to {activeDiff.label} ({activeDiffData?.total ?? activeDiff.count})
            </span>
            <div className="diff-panel-actions">
              {activeDiffData?.compareUrl && (
                <a
                  className="diff-link"
                  href={activeDiffData.compareUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  GitHub ↗
                </a>
              )}
              <button
                type="button"
                className="diff-close"
                onClick={() => setActiveDiff(null)}
                aria-label="Close unreleased commits"
              >
                ×
              </button>
            </div>
          </div>

          {diffLoading && !activeDiffData ? (
            <div className="tile-sub">Loading commits…</div>
          ) : diffError ? (
            <div className="error-inline">{diffError}</div>
          ) : activeDiffData && activeDiffData.commits.length > 0 ? (
            <>
              <ul className="commit-list">
                {activeDiffData.commits.map((commit) => (
                  <li
                    key={commit.sha}
                    className={`commit-item ${commit.releaseWorthy === false ? 'non-release' : ''}`}
                  >
                    <a
                      className="commit-sha mono"
                      href={commit.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {commit.shortSha}
                    </a>
                    <span className="commit-subject">{commit.subject}</span>
                  </li>
                ))}
              </ul>
              {activeDiffData.truncated && (
                <div className="tile-sub">
                  Showing latest {activeDiffData.commits.length} of{' '}
                  {activeDiffData.total}.{' '}
                  <a
                    href={activeDiffData.compareUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View all on GitHub
                  </a>
                </div>
              )}
            </>
          ) : (
            <div className="tile-sub">No unreleased commits found.</div>
          )}
        </section>
      )}

      <section className="inspector-section" aria-label="Tracks and repository status">
        <div className="section-heading">Tracks &amp; repo</div>
        <div className="kv-list">
          <div className="kv-row">
            <span className="kv-key">main HEAD</span>
            <span className="kv-val mono">
              {app.main.url ? (
                <a href={app.main.url} target="_blank" rel="noreferrer">
                  {formatVersionCode(app.main.versionCode)}
                  {app.main.shortSha ? ` (${app.main.shortSha})` : ''}
                </a>
              ) : (
                formatVersionCode(app.main.versionCode)
              )}
            </span>
          </div>
          {SECONDARY_TRACKS.map(({ key, label }) => {
            const track = app.play.tracks[key];
            const trackBehind = getBehindCount(
              app.main.versionCode,
              track?.versionCode,
            );
            return (
              <div className="kv-row" key={key}>
                <span className="kv-key">{label}</span>
                <span className="kv-val-group">
                  {trackBehind != null &&
                    trackBehind > 0 &&
                    track?.versionCode != null && (
                      <BehindButton
                        count={trackBehind}
                        active={activeDiff?.key === key}
                        label={label}
                        onClick={() =>
                          void toggleDiff({
                            key,
                            label,
                            fromVersionCode: track.versionCode!,
                            count: trackBehind,
                          })
                        }
                      />
                    )}
                  <span className="kv-val mono">
                    {formatVersionCode(track?.versionCode)}
                    {track?.userFraction != null &&
                      track.status === 'inProgress' && (
                        <span className="rollout-pct">
                          {' '}
                          ({Math.round(track.userFraction * 100)}%)
                        </span>
                      )}
                  </span>
                </span>
              </div>
            );
          })}
          <div className="kv-row">
            <span className="kv-key">GitHub release</span>
            <span className="kv-val-group">
              {(() => {
                const ghBehind = getBehindCount(
                  app.main.versionCode,
                  app.githubRelease?.versionCode,
                );
                if (
                  ghBehind != null &&
                  ghBehind > 0 &&
                  app.githubRelease?.versionCode != null
                ) {
                  return (
                    <BehindButton
                      count={ghBehind}
                      active={activeDiff?.key === 'githubRelease'}
                      label="GitHub release"
                      onClick={() =>
                        void toggleDiff({
                          key: 'githubRelease',
                          label: 'GitHub release',
                          fromVersionCode: app.githubRelease!.versionCode!,
                          count: ghBehind,
                        })
                      }
                    />
                  );
                }
                return null;
              })()}
              <span className="kv-val mono">
                {app.githubRelease ? (
                  <a
                    href={app.githubRelease.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {app.githubRelease.tagName}
                  </a>
                ) : (
                  '—'
                )}
              </span>
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Open bugs</span>
            <span className="kv-val mono">
              <a href={app.issuesUrl} target="_blank" rel="noreferrer">
                {formatCount(openBugs)}
              </a>
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Open PRs</span>
            <span className="kv-val mono">
              <a href={app.pullsUrl} target="_blank" rel="noreferrer">
                {formatCount(openPrs)}
              </a>
            </span>
          </div>
        </div>
      </section>

      <section className="inspector-section" aria-label="CI details">
        <div className="section-heading">
          {activeRun ? 'Active CI run' : 'Latest CI run'}
        </div>
        {app.ci.error ? (
          <div className="error-inline">{app.ci.error}</div>
        ) : primaryRun ? (
          <div className="ci-detail">
            <div className="ci-detail-top">
              <a
                href={primaryRun.url}
                target="_blank"
                rel="noreferrer"
                className="mono ci-run-link"
              >
                {formatVersionCode(primaryRun.versionCode)} · {primaryRun.shortSha}
              </a>
              <span className="tile-sub">
                {primaryRun.workflow} · {formatRelativeTime(primaryRun.updatedAt)}
              </span>
            </div>
            <div className="ci-commit-title">{primaryRun.commitTitle}</div>
            {activeRun && latestRun && (
              <>
                <div className="tile-sub">
                  Previous:{' '}
                  <a href={latestRun.url} target="_blank" rel="noreferrer">
                    {getCiDisplay(latestRun).label}{' '}
                    <span className="mono">
                      {formatVersionCode(latestRun.versionCode)}
                    </span>
                  </a>{' '}
                  · {formatRelativeTime(latestRun.updatedAt)}
                </div>
                {isFailedRun(latestRun) &&
                  latestRun.failedJobs &&
                  latestRun.failedJobs.length > 0 && (
                    <ul className="failed-job-list">
                      {latestRun.failedJobs.map((job) => (
                        <li key={job.id}>
                          <a
                            href={job.url}
                            target="_blank"
                            rel="noreferrer"
                            className="failed-job-link"
                          >
                            <span className="failed-job-info">
                              <span className="failed-job-name">
                                {job.name}
                              </span>
                              <span className="failed-job-step">
                                {job.failedSteps.length > 0
                                  ? job.failedSteps.join(', ')
                                  : job.conclusion.replaceAll('_', ' ')}
                              </span>
                            </span>
                            <span
                              className="failed-job-arrow"
                              aria-hidden="true"
                            >
                              ↗
                            </span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
              </>
            )}
          </div>
        ) : (
          <div className="tile-sub">No main CI runs yet</div>
        )}
      </section>

      {internalTrack?.releaseNotes && (
        <section className="inspector-section" aria-label="Release notes">
          <div className="section-heading">Internal beta notes</div>
          <pre className="notes-pre">{internalTrack.releaseNotes}</pre>
        </section>
      )}
    </article>
  );
}

export function App() {
  const [auth, setAuth] = useState<AuthStatusResponse | null>(null);
  const [passcode, setPasscode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [data, setData] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [activeAppId, setActiveAppId] = useState<string | null>(() =>
    getAppIdFromPath(window.location.pathname),
  );
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>('system');

  useEffect(() => {
    const onPopState = () => {
      setActiveAppId(getAppIdFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateToApp = useCallback((id: string) => {
    const nextPath = getAppPath(id);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setActiveAppId(id);
    window.scrollTo(0, 0);
  }, []);

  const navigateHome = useCallback(() => {
    if (window.location.pathname !== '/') {
      window.history.pushState(null, '', '/');
    }
    setActiveAppId(null);
  }, []);

  useEffect(() => {
    if (theme === 'system') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }, [theme]);

  const loadStatus = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshing(true);
    }
    try {
      const res = await fetch(
        forceRefresh ? '/api/status?refresh=1' : '/api/status',
        { credentials: 'same-origin' },
      );
      if (res.status === 401) {
        setAuth({ required: true, authenticated: false });
        setLoading(false);
        setRefreshing(false);
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Server returned ${res.status}`);
      }
      const payload = (await res.json()) as StatusResponse;
      setData(payload);
      setFetchError(null);
    } catch (err) {
      setFetchError(
        err instanceof Error ? err.message : 'Failed to load release status',
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const res = await fetch('/api/auth', { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`Auth check returned ${res.status}`);
        const status = (await res.json()) as AuthStatusResponse;
        if (cancelled) return;
        setAuth(status);
        if (status.authenticated) {
          await loadStatus(false);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        setFetchError(
          err instanceof Error ? err.message : 'Could not reach appdash API',
        );
        setLoading(false);
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [loadStatus]);

  useEffect(() => {
    if (!autoRefresh || !auth?.authenticated) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadStatus(false);
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, auth?.authenticated, loadStatus]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passcode }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setAuthError(body.error || 'Sign-in failed');
        return;
      }
      setPasscode('');
      setAuth({ required: true, authenticated: true });
      setLoading(true);
      await loadStatus(false);
    } catch {
      setAuthError('Could not reach server');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/auth', { method: 'DELETE', credentials: 'same-origin' });
    setData(null);
    setAuth({ required: true, authenticated: false });
  }

  const counts = useMemo(() => {
    const apps = data?.apps ?? [];
    return {
      total: apps.length,
      building: apps.filter((a) => Boolean(a.ci.activeRun)).length,
      attention: apps.filter((a) => appNeedsAttention(a)).length,
      behind: apps.filter((a) => (getCommitsAheadOfInternal(a) ?? 0) > 0).length,
      openBugs: apps.reduce(
        (sum, a) => sum + (a.githubCounts.openIssues ?? 0),
        0,
      ),
      openPrs: apps.reduce(
        (sum, a) => sum + (a.githubCounts.openPullRequests ?? 0),
        0,
      ),
    };
  }, [data]);

  const visibleApps = useMemo(() => {
    const apps = data?.apps ?? [];
    const q = query.trim().toLowerCase();
    return apps.filter((app) => {
      if (filter === 'building' && !app.ci.activeRun) return false;
      if (filter === 'attention' && !appNeedsAttention(app)) return false;
      if (filter === 'behind' && !((getCommitsAheadOfInternal(app) ?? 0) > 0)) {
        return false;
      }
      if (q) {
        return (
          app.name.toLowerCase().includes(q) ||
          app.packageName.toLowerCase().includes(q) ||
          app.repo.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, filter, query]);

  const grouped = useMemo(
    () => partitionAppsForOps(visibleApps),
    [visibleApps],
  );

  const orderedVisible = useMemo(
    () => [...grouped.active, ...grouped.upToDate],
    [grouped],
  );

  const activeApp = useMemo(() => {
    if (!activeAppId || !data) return null;
    return data.apps.find((a) => a.id === activeAppId) ?? null;
  }, [activeAppId, data]);

  useEffect(() => {
    document.title = activeApp ? `${activeApp.name} · appdash` : 'appdash';
  }, [activeApp]);

  if (auth && auth.required && !auth.authenticated) {
    return (
      <main className="auth-wrap">
        <form className="auth-card" onSubmit={handleLogin}>
          <h1>appdash</h1>
          <p>Enter your dashboard passcode to view Android release status.</p>
          <input
            type="password"
            className="auth-input"
            placeholder="Passcode"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            autoFocus
            required
          />
          {authError && <div className="error-inline">{authError}</div>}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={authBusy}
          >
            {authBusy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </main>
    );
  }

  return (
    <div className="shell">
      <header className="topbar">
        <a
          href="/"
          className="brand brand-link"
          onClick={(e) => {
            if (isPlainLeftClick(e)) {
              e.preventDefault();
              navigateHome();
            }
          }}
        >
          <div className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <rect x="3" y="14" width="4.5" height="7" rx="1.2" fill="#ef4444" />
              <rect x="9.75" y="9" width="4.5" height="12" rx="1.2" fill="#eab308" />
              <rect x="16.5" y="3" width="4.5" height="18" rx="1.2" fill="#3b82f6" />
            </svg>
          </div>
          <div>
            <h1>appdash</h1>
            <div className="brand-sub">Android Play tracks &amp; CI status</div>
          </div>
        </a>

        <div className="controls">
          <button
            type="button"
            className="btn"
            onClick={() => setAutoRefresh((v) => !v)}
            title="Refresh every 60 seconds while this tab is visible"
          >
            Auto: {autoRefresh ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              setTheme((prev) =>
                prev === 'system' ? 'dark' : prev === 'dark' ? 'light' : 'system',
              )
            }
          >
            Theme: {theme}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void loadStatus(true)}
            disabled={refreshing}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          {auth?.required && (
            <button
              type="button"
              className="btn"
              onClick={() => void handleLogout()}
            >
              Sign out
            </button>
          )}
        </div>
      </header>

      {fetchError && (
        <div className="banner banner-danger" role="alert">
          {fetchError}
        </div>
      )}

      {loading && !data ? (
        <div className="empty-state">Loading Android release status…</div>
      ) : data && !data.configured ? (
        <section className="empty-state">
          <strong>Configure APPDASH_APPS to start tracking apps.</strong>
          {data.configError && (
            <div className="error-inline">{data.configError}</div>
          )}
          <p>
            Set these environment variables in Vercel (or <code>.env.local</code>{' '}
            for local development):
          </p>
          <pre>{`APPDASH_APPS=[{"id":"example","name":"Example","repo":"owner/example","packageName":"app.example"}]
GITHUB_TOKEN=github_pat_...
PLAY_SERVICE_ACCOUNT_JSON={...}
APPDASH_PASSWORD=optional-passcode`}</pre>
        </section>
      ) : activeAppId ? (
        <main className="detail-page">
          <div className="detail-nav">
            <a
              href="/"
              className="btn back-link"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  navigateHome();
                }
              }}
            >
              ← All apps
            </a>
            {data && (
              <span className="metric">
                Updated {formatRelativeTime(data.generatedAt)}
              </span>
            )}
          </div>
          {activeApp ? (
            <AppInspector app={activeApp} />
          ) : (
            <div className="empty-state">
              <strong>App not found.</strong>
              <p>
                No configured app matches <code>{activeAppId}</code>.
              </p>
            </div>
          )}
        </main>
      ) : (
        <>
          {data && (
            <section className="summary-strip" aria-label="Summary">
              <div className="summary-metrics">
                <span className="metric">
                  <strong>{counts.total}</strong> apps
                </span>
                <span className="metric">
                  <span className="badge badge-running">
                    {counts.building} building
                  </span>
                </span>
                <span className="metric">
                  <span
                    className={`badge ${counts.attention > 0 ? 'badge-failure' : 'badge-success'}`}
                  >
                    {counts.attention} needs attention
                  </span>
                </span>
                <span className="metric">
                  <span className="badge badge-warning">
                    {counts.behind} behind main
                  </span>
                </span>
                <span className="metric">
                  <strong className="mono">{counts.openBugs}</strong> bugs
                </span>
                <span className="metric">
                  <strong className="mono">{counts.openPrs}</strong> PRs
                </span>
              </div>
              <div className="summary-metrics">
                <span className="metric">
                  Play API:{' '}
                  <strong>
                    {data.hasPlayCredentials ? 'Connected' : 'Not configured'}
                  </strong>
                </span>
                <span className="metric">
                  Updated {formatRelativeTime(data.generatedAt)}
                </span>
              </div>
            </section>
          )}

          <div className="toolbar">
            <div className="filter-pills" role="tablist" aria-label="Filter apps">
              {(
                [
                  ['all', `All (${counts.total})`],
                  ['building', `Building (${counts.building})`],
                  ['attention', `Needs attention (${counts.attention})`],
                  ['behind', `Behind main (${counts.behind})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  className={`pill-btn ${filter === key ? 'active' : ''}`}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              type="search"
              className="search-input"
              placeholder="Filter apps or packages…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {orderedVisible.length === 0 ? (
            <div className="empty-state">No apps match the current filter.</div>
          ) : (
            <main className="ops-lists">
              {grouped.active.length > 0 && (
                <section className="ops-group" aria-label="Active and behind main">
                  <div className="ops-group-header">
                    Active &amp; Behind main ({grouped.active.length})
                  </div>
                  {grouped.active.map((app) => (
                    <div className="ops-row-item" key={app.id}>
                      <AppRow
                        app={app}
                        onOpen={() => navigateToApp(app.id)}
                      />
                    </div>
                  ))}
                </section>
              )}

              {grouped.upToDate.length > 0 && (
                <section className="ops-group" aria-label="Up to date">
                  <div className="ops-group-header">
                    Up to date ({grouped.upToDate.length})
                  </div>
                  {grouped.upToDate.map((app) => (
                    <div className="ops-row-item" key={app.id}>
                      <AppRow
                        app={app}
                        onOpen={() => navigateToApp(app.id)}
                      />
                    </div>
                  ))}
                </section>
              )}
            </main>
          )}
        </>
      )}
    </div>
  );
}

export default App;
