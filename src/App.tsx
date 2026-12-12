import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  appNeedsAttention,
  formatPlayStatusLabel,
  formatRelativeTime,
  formatVersionCode,
  getCiDisplay,
  getCommitsAheadOfInternal,
} from './lib/format.ts';
import type {
  AppStatus,
  AuthStatusResponse,
  PlayTrackName,
  StatusResponse,
} from './lib/types.ts';

type FilterMode = 'all' | 'building' | 'attention' | 'behind';
type ThemeMode = 'system' | 'light' | 'dark';

const AUTO_REFRESH_MS = 60_000;
const OTHER_TRACKS: Array<{ key: PlayTrackName; label: string }> = [
  { key: 'production', label: 'Prod' },
  { key: 'beta', label: 'Open' },
  { key: 'alpha', label: 'Closed' },
];

function AppCard({ app }: { app: AppStatus }) {
  const [expanded, setExpanded] = useState(false);

  const internalTrack = app.play.tracks.internal;
  const activeRun = app.ci.activeRun;
  const latestRun = app.ci.latestRun;
  const primaryRun = activeRun ?? latestRun;
  const ciDisplay = getCiDisplay(primaryRun);
  const commitsAhead = getCommitsAheadOfInternal(app);
  const needsAttention = appNeedsAttention(app);

  const cardClass = [
    'card',
    activeRun ? 'building' : '',
    !activeRun && needsAttention ? 'attention' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article className={cardClass}>
      <div className="card-header">
        <div>
          <h2 className="app-title">{app.name}</h2>
          <div className="app-package mono">{app.packageName}</div>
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
            CI
          </a>
          <a
            className="link-chip"
            href={app.playConsoleUrl}
            target="_blank"
            rel="noreferrer"
          >
            Play
          </a>
        </div>
      </div>

      <div className="hero-row">
        <section className="panel" aria-label="Internal Beta">
          <div className="panel-label">
            <span>Internal beta</span>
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

          <div className="panel-value">
            <span className="version-big mono">
              {formatVersionCode(
                internalTrack?.versionCode ?? app.githubRelease?.versionCode,
              )}
            </span>
            {internalTrack?.versionName && (
              <span className="version-name mono">
                {internalTrack.versionName}
              </span>
            )}
          </div>

          {app.play.state === 'error' && app.play.error ? (
            <div className="error-inline" title={app.play.error}>
              {app.play.error}
            </div>
          ) : app.play.state === 'upload_in_progress' ? (
            <div className="panel-sub">
              Skipped Play edit while CI runs
            </div>
          ) : commitsAhead != null && commitsAhead > 0 ? (
            <div className="panel-sub">
              {app.main.url ? (
                <a href={app.main.url} target="_blank" rel="noreferrer">
                  <span className="badge badge-warning">
                    +{commitsAhead} on main ({formatVersionCode(app.main.versionCode)})
                  </span>
                </a>
              ) : (
                <span className="badge badge-warning">
                  +{commitsAhead} on main ({formatVersionCode(app.main.versionCode)})
                </span>
              )}
            </div>
          ) : commitsAhead === 0 && app.main.versionCode != null ? (
            <div className="panel-sub">Matches main ({formatVersionCode(app.main.versionCode)})</div>
          ) : (
            <div className="panel-sub">
              {app.githubRelease
                ? `GH ${app.githubRelease.tagName} · ${formatRelativeTime(app.githubRelease.publishedAt)}`
                : 'No release found'}
            </div>
          )}
        </section>

        <section className="panel" aria-label="CI status">
          <div className="panel-label">
            <span>{activeRun ? 'CI active' : 'Latest CI'}</span>
            <span className={`badge badge-${ciDisplay.tone}`}>
              {ciDisplay.tone === 'running' && <span className="pulse-dot" />}
              {ciDisplay.label}
            </span>
          </div>

          {app.ci.error ? (
            <div className="error-inline" title={app.ci.error}>
              {app.ci.error}
            </div>
          ) : primaryRun ? (
            <>
              <div className="panel-value">
                <a
                  href={primaryRun.url}
                  target="_blank"
                  rel="noreferrer"
                  className="version-big mono"
                >
                  {formatVersionCode(primaryRun.versionCode)}
                </a>
                <span className="version-name mono">{primaryRun.shortSha}</span>
              </div>
              <div className="panel-sub" title={primaryRun.commitTitle}>
                {primaryRun.commitTitle}
              </div>
            </>
          ) : (
            <div className="panel-sub">No main CI runs yet</div>
          )}
        </section>
      </div>

      <div className="tracks-row">
        {OTHER_TRACKS.map(({ key, label }) => {
          const track = app.play.tracks[key];
          return (
            <span className="track-chip" key={key}>
              <span>{label}</span>
              <strong className="mono">
                {formatVersionCode(track?.versionCode)}
              </strong>
              {track?.userFraction != null && track.status === 'inProgress' && (
                <span>{Math.round(track.userFraction * 100)}%</span>
              )}
            </span>
          );
        })}
        {app.githubRelease && (
          <a
            className="track-chip"
            href={app.githubRelease.url}
            target="_blank"
            rel="noreferrer"
          >
            <span>GH</span>
            <strong className="mono">{app.githubRelease.tagName}</strong>
          </a>
        )}
      </div>

      <div className="card-footer">
        <span>
          {activeRun && latestRun ? (
            <>
              Last CI:{' '}
              <a href={latestRun.url} target="_blank" rel="noreferrer">
                {getCiDisplay(latestRun).label}{' '}
                <span className="mono">
                  {formatVersionCode(latestRun.versionCode)}
                </span>
              </a>{' '}
              · {formatRelativeTime(latestRun.updatedAt)}
            </>
          ) : primaryRun ? (
            <>
              {primaryRun.workflow} · {formatRelativeTime(primaryRun.updatedAt)}
            </>
          ) : (
            'No recent CI activity'
          )}
        </span>

        <button
          type="button"
          className="details-toggle"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
        >
          {expanded ? 'Hide details' : 'Details'}
        </button>
      </div>

      {expanded && (
        <div className="details-box">
          <div>
            <strong>main HEAD:</strong>{' '}
            <span className="mono">
              {formatVersionCode(app.main.versionCode)}
            </span>{' '}
            {app.main.shortSha && (
              <span className="mono">({app.main.shortSha})</span>
            )}{' '}
            {app.main.commitTitle && `— ${app.main.commitTitle}`}
          </div>
          {internalTrack?.releaseNotes && (
            <div>
              <strong>Internal beta notes:</strong>
              <pre className="notes-pre">{internalTrack.releaseNotes}</pre>
            </div>
          )}
          {app.play.cachedAt && (
            <div>
              Play snapshot: {formatRelativeTime(app.play.cachedAt)}
            </div>
          )}
        </div>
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
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>('system');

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
    } else {
      setLoading((prev) => prev);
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
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path
                d="M5 17V7l7-4 7 4v10l-7 4-7-4z"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="12" r="2.5" fill="currentColor" />
            </svg>
          </div>
          <div>
            <h1>appdash</h1>
            <div className="brand-sub">Android Play tracks &amp; CI status</div>
          </div>
        </div>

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
            <button type="button" className="btn" onClick={() => void handleLogout()}>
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

      {data && (
        <section className="summary-strip" aria-label="Summary">
          <div className="summary-metrics">
            <span className="metric">
              <strong>{counts.total}</strong> apps
            </span>
            <span className="metric">
              <span className="badge badge-running">{counts.building} building</span>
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
      ) : (
        <>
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

          {visibleApps.length === 0 ? (
            <div className="empty-state">No apps match the current filter.</div>
          ) : (
            <main className="grid">
              {visibleApps.map((app) => (
                <AppCard key={app.id} app={app} />
              ))}
            </main>
          )}
        </>
      )}
    </div>
  );
}

export default App;
