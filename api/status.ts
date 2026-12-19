import { createHmac, createSign, timingSafeEqual } from 'node:crypto';

// Self-contained Vercel Node.js Web Fetch handler for /api/status.
// Keep zero relative imports here: Vercel's function bundler drops
// underscore-prefixed paths and traces outside-api/ imports inconsistently.
// Session cookie verification is mirrored from api/auth.ts.

export interface AppConfig {
  id: string;
  name: string;
  repo: string;
  packageName: string;
  workflow?: string;
  releaseWorkflow?: string;
  playSecretEnv?: string;
}

export type PlayTrackName = 'internal' | 'alpha' | 'beta' | 'production';

export interface PlayTrackRelease {
  track: PlayTrackName | string;
  versionCode: number | null;
  versionCodes: number[];
  versionName: string | null;
  status: string;
  userFraction: number | null;
  releaseNotes: string | null;
}

export interface PlayStatus {
  state: 'ok' | 'unconfigured' | 'upload_in_progress' | 'error';
  tracks: Partial<Record<PlayTrackName, PlayTrackRelease>>;
  error: string | null;
  cachedAt: string | null;
}

export interface CiFailedJob {
  id: number;
  name: string;
  conclusion: string;
  url: string;
  failedSteps: string[];
}

export interface CiRunSummary {
  id: number;
  workflow: string;
  status: string;
  conclusion: string | null;
  headSha: string;
  shortSha: string;
  commitTitle: string;
  versionCode: number | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  failedJobs?: CiFailedJob[];
}

export interface MainBranchSummary {
  versionCode: number | null;
  shortSha: string | null;
  commitTitle: string | null;
  committedAt: string | null;
  url: string | null;
  releaseWorthyBehindInternal?: number | null;
}

export interface GitHubReleaseSummary {
  tagName: string;
  versionCode: number | null;
  name: string;
  prerelease: boolean;
  publishedAt: string | null;
  url: string;
}

export interface GitHubCountsSummary {
  openIssues: number | null;
  openPullRequests: number | null;
}

export interface AppStatus {
  id: string;
  name: string;
  repo: string;
  packageName: string;
  repoUrl: string;
  actionsUrl: string;
  issuesUrl: string;
  pullsUrl: string;
  playConsoleUrl: string;
  playStoreUrl: string;
  main: MainBranchSummary;
  ci: {
    activeRun: CiRunSummary | null;
    latestRun: CiRunSummary | null;
    error: string | null;
  };
  githubRelease: GitHubReleaseSummary | null;
  githubCounts: GitHubCountsSummary;
  play: PlayStatus;
}

export interface StatusResponse {
  generatedAt: string;
  apps: AppStatus[];
  configured: boolean;
  hasGitHubToken: boolean;
  hasPlayCredentials: boolean;
  configError: string | null;
}

// ---------------------------------------------------------------------------
// Auth verification (mirrors api/auth.ts)
// ---------------------------------------------------------------------------

const SESSION_COOKIE_NAME = 'appdash_session';

function isRequestAuthorized(
  cookieHeader: string | null | undefined,
  password: string | undefined,
  nowMs = Date.now(),
): boolean {
  if (!password || !password.trim()) return true;
  if (!cookieHeader) return false;
  let token: string | undefined;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key !== SESSION_COOKIE_NAME) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      token = decodeURIComponent(raw);
    } catch {
      token = raw;
    }
    break;
  }
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const expiresAt = Number(parts[1]);
  if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(nowMs / 1000)) {
    return false;
  }
  const payload = `${parts[0]}.${parts[1]}`;
  const expectedSig = createHmac('sha256', password)
    .update(payload)
    .digest('base64url');
  const actualBuf = Buffer.from(parts[2], 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

// ---------------------------------------------------------------------------
// Config parsing
// ---------------------------------------------------------------------------

export interface ParsedAppsConfig {
  apps: AppConfig[];
  configured: boolean;
  error: string | null;
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export function parseAppsConfig(raw: string | undefined): ParsedAppsConfig {
  if (!raw || !raw.trim()) {
    return { apps: [], configured: false, error: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'invalid JSON';
    return {
      apps: [],
      configured: false,
      error: `APPDASH_APPS is not valid JSON: ${message}`,
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      apps: [],
      configured: false,
      error: 'APPDASH_APPS must be a JSON array of app objects.',
    };
  }

  const apps: AppConfig[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        apps: [],
        configured: false,
        error: `APPDASH_APPS[${i}] must be an object.`,
      };
    }

    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const repo = typeof record.repo === 'string' ? record.repo.trim() : '';
    const packageName =
      typeof record.packageName === 'string' ? record.packageName.trim() : '';

    if (!id || !name || !repo || !packageName) {
      return {
        apps: [],
        configured: false,
        error: `APPDASH_APPS[${i}] must include non-empty id, name, repo, and packageName.`,
      };
    }
    if (seenIds.has(id)) {
      return {
        apps: [],
        configured: false,
        error: `APPDASH_APPS contains duplicate id "${id}".`,
      };
    }
    if (!REPO_PATTERN.test(repo)) {
      return {
        apps: [],
        configured: false,
        error: `APPDASH_APPS[${i}].repo must have owner/name format.`,
      };
    }
    if (!PACKAGE_PATTERN.test(packageName)) {
      return {
        apps: [],
        configured: false,
        error: `APPDASH_APPS[${i}].packageName must be a valid Android applicationId.`,
      };
    }

    const app: AppConfig = { id, name, repo, packageName };

    if (typeof record.workflow === 'string' && record.workflow.trim()) {
      app.workflow = record.workflow.trim();
    }
    if (
      typeof record.releaseWorkflow === 'string' &&
      record.releaseWorkflow.trim()
    ) {
      app.releaseWorkflow = record.releaseWorkflow.trim();
    }
    if (
      typeof record.playSecretEnv === 'string' &&
      record.playSecretEnv.trim()
    ) {
      const envName = record.playSecretEnv.trim();
      if (!ENV_NAME_PATTERN.test(envName)) {
        return {
          apps: [],
          configured: false,
          error: `APPDASH_APPS[${i}].playSecretEnv must be an uppercase environment variable name.`,
        };
      }
      app.playSecretEnv = envName;
    }

    seenIds.add(id);
    apps.push(app);
  }

  return { apps, configured: apps.length > 0, error: null };
}

// ---------------------------------------------------------------------------
// GitHub REST API
// ---------------------------------------------------------------------------

const GITHUB_API = 'https://api.github.com';
const ACTIVE_STATUSES = new Set([
  'in_progress',
  'queued',
  'waiting',
  'pending',
  'requested',
]);

const FAILED_CONCLUSIONS = new Set([
  'failure',
  'timed_out',
  'startup_failure',
]);

export interface RawWorkflowRun {
  id: number;
  name?: string;
  path?: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  display_title?: string;
  head_commit?: {
    message?: string;
  };
  html_url: string;
  created_at: string;
  updated_at: string;
}

interface RawWorkflowJobStep {
  name?: string;
  status?: string;
  conclusion?: string | null;
}

interface RawWorkflowJob {
  id: number;
  name?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  steps?: RawWorkflowJobStep[];
}

interface RawCommit {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    committer?: { date?: string };
    author?: { date?: string };
  };
}

interface RawRelease {
  tag_name: string;
  name: string | null;
  prerelease: boolean;
  draft: boolean;
  published_at: string | null;
  html_url: string;
}

export interface GitHubAppData {
  main: MainBranchSummary;
  activeRun: CiRunSummary | null;
  latestRun: CiRunSummary | null;
  githubRelease: GitHubReleaseSummary | null;
  githubCounts: GitHubCountsSummary;
  uploadInProgress: boolean;
  error: string | null;
}

export function isActiveRunStatus(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function isFailedRunConclusion(
  conclusion: string | null | undefined,
): boolean {
  return Boolean(conclusion && FAILED_CONCLUSIONS.has(conclusion));
}

export function parseLastPageFromLinkHeader(
  linkHeader: string | null,
): number | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="last"/);
    if (!match) continue;
    try {
      const url = new URL(match[1]);
      const page = Number(url.searchParams.get('page'));
      if (Number.isInteger(page) && page > 0) {
        return page;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function parsePrereleaseVersionCode(tagName: string): number | null {
  const match = tagName.match(/^v(\d+)$/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function firstLine(text: string | undefined): string {
  if (!text) return '';
  return text.split('\n')[0]?.trim() ?? '';
}

function githubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'appdash',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchCommitCountAndHead(
  repo: string,
  ref: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ versionCode: number | null; commit: RawCommit | null }> {
  const url = `${GITHUB_API}/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&per_page=1`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (!res.ok) {
    throw new Error(
      `GitHub commits API returned ${res.status} for ${repo}@${ref.slice(0, 7)}`,
    );
  }
  const commits = (await res.json()) as RawCommit[];
  const head = Array.isArray(commits) && commits.length > 0 ? commits[0] : null;
  const lastPage = parseLastPageFromLinkHeader(res.headers.get('link'));
  const versionCode = lastPage ?? (head ? 1 : null);
  return { versionCode, commit: head };
}

async function fetchWorkflowRuns(
  repo: string,
  workflow: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RawWorkflowRun[]> {
  const url = `${GITHUB_API}/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&per_page=10`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (res.status === 404) return [];
  if (!res.ok) {
    throw new Error(
      `GitHub Actions API returned ${res.status} for ${repo} (${workflow})`,
    );
  }
  const data = (await res.json()) as { workflow_runs?: RawWorkflowRun[] };
  return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
}

async function fetchLatestGitHubRelease(
  repo: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubReleaseSummary | null> {
  const url = `${GITHUB_API}/repos/${repo}/releases?per_page=10`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`GitHub Releases API returned ${res.status} for ${repo}`);
  }
  const releases = (await res.json()) as RawRelease[];
  if (!Array.isArray(releases) || releases.length === 0) return null;

  const published = releases.filter((r) => !r.draft);
  if (published.length === 0) return null;

  let best: RawRelease | null = null;
  let bestCode = -1;
  for (const rel of published) {
    const code = parsePrereleaseVersionCode(rel.tag_name);
    if (code !== null && code > bestCode) {
      bestCode = code;
      best = rel;
    }
  }

  const chosen = best ?? published[0];
  return {
    tagName: chosen.tag_name,
    versionCode: parsePrereleaseVersionCode(chosen.tag_name),
    name: chosen.name?.trim() || chosen.tag_name,
    prerelease: chosen.prerelease,
    publishedAt: chosen.published_at,
    url: chosen.html_url,
  };
}

export function selectActiveAndLatestRuns(runs: RawWorkflowRun[]): {
  active: RawWorkflowRun | null;
  latest: RawWorkflowRun | null;
} {
  if (runs.length === 0) return { active: null, latest: null };
  const sorted = [...runs].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  );
  const active = sorted.find((r) => isActiveRunStatus(r.status)) ?? null;
  const completed = sorted.find((r) => r.status === 'completed') ?? null;
  return {
    active,
    latest: completed ?? sorted[0] ?? null,
  };
}

function toCiRunSummary(
  run: RawWorkflowRun,
  versionCode: number | null,
  fallbackWorkflow: string,
  failedJobs?: CiFailedJob[],
): CiRunSummary {
  const workflowName =
    run.name?.trim() || run.path?.split('/').pop() || fallbackWorkflow;
  const summary: CiRunSummary = {
    id: run.id,
    workflow: workflowName,
    status: run.status,
    conclusion: run.conclusion,
    headSha: run.head_sha,
    shortSha: run.head_sha.slice(0, 7),
    commitTitle:
      run.display_title?.trim() ||
      firstLine(run.head_commit?.message) ||
      run.head_sha.slice(0, 7),
    versionCode,
    url: run.html_url,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  };
  if (failedJobs && failedJobs.length > 0) {
    summary.failedJobs = failedJobs;
  }
  return summary;
}

export async function fetchFailedJobs(
  repo: string,
  runId: number,
  runUrl: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CiFailedJob[]> {
  const url = `${GITHUB_API}/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (!res.ok) {
    console.error(
      `appdash: GitHub Actions jobs API returned ${res.status} for ${repo} run ${runId}`,
    );
    return [];
  }
  const data = (await res.json()) as { jobs?: RawWorkflowJob[] };
  if (!Array.isArray(data.jobs)) return [];

  const failed: CiFailedJob[] = [];
  for (const job of data.jobs) {
    if (!isFailedRunConclusion(job.conclusion)) continue;
    const failedSteps = Array.isArray(job.steps)
      ? job.steps
          .filter(
            (s) =>
              s.conclusion === 'failure' || s.conclusion === 'timed_out',
          )
          .map((s) => s.name?.trim() || '')
          .filter(Boolean)
      : [];
    failed.push({
      id: job.id,
      name: job.name?.trim() || `Job ${job.id}`,
      conclusion: job.conclusion!,
      url: job.html_url?.trim() || runUrl,
      failedSteps,
    });
  }
  return failed;
}

export async function fetchGitHubCounts(
  repo: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubCountsSummary> {
  const [repoRes, pullsRes] = await Promise.all([
    fetchImpl(`${GITHUB_API}/repos/${repo}`, { headers: githubHeaders(token) }),
    fetchImpl(`${GITHUB_API}/repos/${repo}/pulls?state=open&per_page=1`, {
      headers: githubHeaders(token),
    }),
  ]);

  let openPullRequests: number | null = null;
  if (pullsRes.ok) {
    const lastPage = parseLastPageFromLinkHeader(pullsRes.headers.get('link'));
    if (lastPage != null) {
      openPullRequests = lastPage;
    } else {
      const pulls = (await pullsRes.json()) as unknown[];
      openPullRequests = Array.isArray(pulls) ? pulls.length : 0;
    }
  } else {
    console.error(
      `appdash: GitHub pulls API returned ${pullsRes.status} for ${repo}`,
    );
  }

  let openIssues: number | null = null;
  if (repoRes.ok) {
    const repoData = (await repoRes.json()) as { open_issues_count?: number };
    if (
      typeof repoData.open_issues_count === 'number' &&
      openPullRequests != null
    ) {
      openIssues = Math.max(0, repoData.open_issues_count - openPullRequests);
    }
  } else {
    console.error(
      `appdash: GitHub repo API returned ${repoRes.status} for ${repo}`,
    );
  }

  return { openIssues, openPullRequests };
}

export async function fetchGitHubAppData(
  app: AppConfig,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubAppData> {
  const workflow = app.workflow ?? 'ci.yml';
  const workflows = app.releaseWorkflow
    ? [workflow, app.releaseWorkflow]
    : [workflow];

  try {
    const [runLists, mainInfo, githubRelease, githubCounts] = await Promise.all([
      Promise.all(
        workflows.map((wf) => fetchWorkflowRuns(app.repo, wf, token, fetchImpl)),
      ),
      fetchCommitCountAndHead(app.repo, 'main', token, fetchImpl),
      fetchLatestGitHubRelease(app.repo, token, fetchImpl),
      fetchGitHubCounts(app.repo, token, fetchImpl).catch((err) => {
        console.error(
          `appdash: open issues/PRs count failed for ${app.id}`,
          err,
        );
        return { openIssues: null, openPullRequests: null };
      }),
    ]);

    const allRuns = runLists.flat();
    const { active, latest } = selectActiveAndLatestRuns(allRuns);
    const uploadInProgress = allRuns.some((r) => isActiveRunStatus(r.status));

    const shaVersionCodes = new Map<string, number | null>();
    if (mainInfo.commit?.sha) {
      shaVersionCodes.set(mainInfo.commit.sha, mainInfo.versionCode);
    }

    const shasToResolve = new Set<string>();
    if (active && !shaVersionCodes.has(active.head_sha)) {
      shasToResolve.add(active.head_sha);
    }
    if (latest && !shaVersionCodes.has(latest.head_sha)) {
      shasToResolve.add(latest.head_sha);
    }

    const failedJobsPromise =
      latest && isFailedRunConclusion(latest.conclusion)
        ? fetchFailedJobs(
            app.repo,
            latest.id,
            latest.html_url,
            token,
            fetchImpl,
          ).catch((err) => {
            console.error(
              `appdash: failed jobs lookup failed for ${app.id} run ${latest.id}`,
              err,
            );
            return [] as CiFailedJob[];
          })
        : Promise.resolve<CiFailedJob[]>([]);

    const [, latestFailedJobs] = await Promise.all([
      Promise.all(
        [...shasToResolve].map(async (sha) => {
          try {
            const info = await fetchCommitCountAndHead(
              app.repo,
              sha,
              token,
              fetchImpl,
            );
            shaVersionCodes.set(sha, info.versionCode);
          } catch (err) {
            console.error(
              `appdash: commit count lookup failed for ${app.id}@${sha.slice(0, 7)}`,
              err,
            );
            shaVersionCodes.set(sha, null);
          }
        }),
      ),
      failedJobsPromise,
    ]);

    const main: MainBranchSummary = {
      versionCode: mainInfo.versionCode,
      shortSha: mainInfo.commit ? mainInfo.commit.sha.slice(0, 7) : null,
      commitTitle: mainInfo.commit
        ? firstLine(mainInfo.commit.commit.message)
        : null,
      committedAt:
        mainInfo.commit?.commit.committer?.date ??
        mainInfo.commit?.commit.author?.date ??
        null,
      url: mainInfo.commit?.html_url ?? null,
    };

    return {
      main,
      activeRun: active
        ? toCiRunSummary(
            active,
            shaVersionCodes.get(active.head_sha) ?? null,
            workflow,
          )
        : null,
      latestRun: latest
        ? toCiRunSummary(
            latest,
            shaVersionCodes.get(latest.head_sha) ?? null,
            workflow,
            latestFailedJobs,
          )
        : null,
      githubRelease,
      githubCounts,
      uploadInProgress,
      error: null,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'GitHub lookup failed';
    console.error(`appdash: GitHub lookup failed for ${app.id}: ${message}`);
    return {
      main: {
        versionCode: null,
        shortSha: null,
        commitTitle: null,
        committedAt: null,
        url: null,
      },
      activeRun: null,
      latestRun: null,
      githubRelease: null,
      githubCounts: { openIssues: null, openPullRequests: null },
      uploadInProgress: false,
      error: message,
    };
  }
}

// ---------------------------------------------------------------------------
// Google Play Developer API
// ---------------------------------------------------------------------------

const PLAY_API =
  'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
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
    throw new Error(
      'Play service account JSON is missing client_email or private_key.',
    );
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
    throw new Error(
      'Google OAuth token response did not include access_token.',
    );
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

function extractVersionCodes(
  raw: Array<string | number> | undefined,
): number[] {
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
      throw new Error(
        `Play edits.insert returned ${editRes.status} for ${packageName}`,
      );
    }
    const edit = (await editRes.json()) as { id?: string };
    if (!edit.id) {
      throw new Error(
        `Play edits.insert returned no edit id for ${packageName}`,
      );
    }

    let tracks: Partial<Record<PlayTrackName, PlayTrackRelease>> = {};
    try {
      const tracksRes = await fetchImpl(
        `${baseUrl}/${encodeURIComponent(edit.id)}/tracks`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!tracksRes.ok) {
        throw new Error(
          `Play tracks.list returned ${tracksRes.status} for ${packageName}`,
        );
      }
      const data = (await tracksRes.json()) as { tracks?: RawPlayTrack[] };
      tracks = parsePlayTracks(data.tracks);
    } finally {
      try {
        const delRes = await fetchImpl(
          `${baseUrl}/${encodeURIComponent(edit.id)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          },
        );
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
    const message =
      err instanceof Error ? err.message : 'Google Play lookup failed';
    console.error(`appdash: Play lookup failed for ${packageName}: ${message}`);
    return {
      state: 'error',
      tracks: cached?.tracks ?? {},
      error: message,
      cachedAt: cached?.cachedAt ?? null,
    };
  }
}

// ---------------------------------------------------------------------------
// Status aggregation & HTTP handler
// ---------------------------------------------------------------------------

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

// Matches the non-release commit prefixes skipped by the Android repos' deploy
// workflows (ci.yml "Build release notes").
const NON_RELEASE_PREFIX_RE =
  /^(ci|docs|internal|refactor|tests?|todo|build):/i;

export function isReleaseWorthyCommitSubject(subject: string): boolean {
  return !NON_RELEASE_PREFIX_RE.test(subject.trim());
}

export function isNonReleaseFile(filename: string): boolean {
  const normalized = filename.trim();
  if (!normalized) return true;
  if (normalized.startsWith('.')) return true;
  if (normalized.toLowerCase().endsWith('.md')) return true;
  return false;
}

export async function fetchReleaseWorthyCountSince(
  repo: string,
  fromVersionCode: number,
  delta: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  if (delta <= 0) return 0;

  const headers = githubHeaders(token);
  const tag = `v${fromVersionCode}`;
  const compareUrl = `${GITHUB_API}/repos/${repo}/compare/${encodeURIComponent(tag)}...main`;
  const compareRes = await fetchImpl(compareUrl, { headers });
  if (compareRes.ok) {
    const data = (await compareRes.json()) as {
      ahead_by?: number;
      files?: Array<{ filename?: string }>;
      commits?: Array<{ commit?: { message?: string } }>;
    };
    const files = Array.isArray(data.files) ? data.files : [];
    if (
      files.length > 0 &&
      files.every((f) => isNonReleaseFile(f.filename ?? ''))
    ) {
      return 0;
    }
    const commits = Array.isArray(data.commits) ? data.commits : [];
    const inspected = commits.filter((c) =>
      isReleaseWorthyCommitSubject(firstLine(c.commit?.message)),
    ).length;
    const aheadBy =
      typeof data.ahead_by === 'number' && data.ahead_by >= commits.length
        ? data.ahead_by
        : commits.length;
    const uninspected = Math.max(0, aheadBy - commits.length);
    return inspected + uninspected;
  }

  if (compareRes.status !== 404) {
    console.error(
      `appdash: GitHub compare API returned ${compareRes.status} for ${repo} (${tag}...main)`,
    );
    return null;
  }

  const limit = Math.min(delta, 50);
  const commitsRes = await fetchImpl(
    `${GITHUB_API}/repos/${repo}/commits?sha=main&per_page=${limit}`,
    { headers },
  );
  if (!commitsRes.ok) {
    console.error(
      `appdash: GitHub commits API returned ${commitsRes.status} for ${repo} (release-worthy check)`,
    );
    return null;
  }
  const list = (await commitsRes.json()) as Array<{
    commit?: { message?: string };
  }>;
  if (!Array.isArray(list)) return null;
  const sliced = list.slice(0, limit);
  const inspected = sliced.filter((c) =>
    isReleaseWorthyCommitSubject(firstLine(c.commit?.message)),
  ).length;
  const uninspected = Math.max(0, delta - sliced.length);
  return inspected + uninspected;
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
      parsed.apps.some(
        (app) => app.playSecretEnv && env[app.playSecretEnv]?.trim(),
      ),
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

      const internalCode =
        play.tracks.internal?.versionCode ?? gh.githubRelease?.versionCode ?? null;
      let releaseWorthyBehindInternal: number | null = null;
      if (gh.main.versionCode != null && internalCode != null) {
        const delta = gh.main.versionCode - internalCode;
        if (delta <= 0) {
          releaseWorthyBehindInternal = 0;
        } else {
          try {
            releaseWorthyBehindInternal = await fetchReleaseWorthyCountSince(
              app.repo,
              internalCode,
              delta,
              githubToken,
              options.fetchImpl,
            );
          } catch (err) {
            console.error(
              `appdash: release-worthy check failed for ${app.id}`,
              err,
            );
            releaseWorthyBehindInternal = null;
          }
        }
      }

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
        main: {
          ...gh.main,
          releaseWorthyBehindInternal,
        },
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export async function handleStatusRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (!isRequestAuthorized(request.headers.get('cookie'), env.APPDASH_PASSWORD)) {
    return jsonResponse({ error: 'Authentication required' }, 401);
  }

  let forceRefresh = false;
  try {
    const url = new URL(request.url);
    const refresh = url.searchParams.get('refresh');
    forceRefresh = refresh === '1' || refresh === 'true';
  } catch {
    forceRefresh = false;
  }

  try {
    const payload = await buildStatusResponse({ env, forceRefresh });
    return jsonResponse(payload, 200);
  } catch (err) {
    console.error('appdash: /api/status failed', err);
    return jsonResponse({ error: 'Failed to load release status' }, 500);
  }
}

export async function GET(request: Request): Promise<Response> {
  return handleStatusRequest(request);
}
