import type {
  AppConfig,
  CiRunSummary,
  GitHubCountsSummary,
  GitHubReleaseSummary,
  MainBranchSummary,
} from './types.ts';

const GITHUB_API = 'https://api.github.com';
const ACTIVE_STATUSES = new Set([
  'in_progress',
  'queued',
  'waiting',
  'pending',
  'requested',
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

export interface RawCommit {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    committer?: {
      date?: string;
    };
    author?: {
      date?: string;
    };
  };
}

export interface RawRelease {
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

export async function fetchCommitCountAndHead(
  repo: string,
  ref: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ versionCode: number | null; commit: RawCommit | null }> {
  const url = `${GITHUB_API}/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&per_page=1`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (!res.ok) {
    throw new Error(`GitHub commits API returned ${res.status} for ${repo}@${ref.slice(0, 7)}`);
  }
  const commits = (await res.json()) as RawCommit[];
  const head = Array.isArray(commits) && commits.length > 0 ? commits[0] : null;
  const lastPage = parseLastPageFromLinkHeader(res.headers.get('link'));
  const versionCode = lastPage ?? (head ? 1 : null);
  return { versionCode, commit: head };
}

export async function fetchWorkflowRuns(
  repo: string,
  workflow: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RawWorkflowRun[]> {
  const url = `${GITHUB_API}/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&per_page=10`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(`GitHub Actions API returned ${res.status} for ${repo} (${workflow})`);
  }
  const data = (await res.json()) as { workflow_runs?: RawWorkflowRun[] };
  return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
}

export async function fetchLatestGitHubRelease(
  repo: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubReleaseSummary | null> {
  const url = `${GITHUB_API}/repos/${repo}/releases?per_page=10`;
  const res = await fetchImpl(url, { headers: githubHeaders(token) });
  if (res.status === 404) {
    return null;
  }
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
  if (runs.length === 0) {
    return { active: null, latest: null };
  }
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
): CiRunSummary {
  const workflowName =
    run.name?.trim() ||
    run.path?.split('/').pop() ||
    fallbackWorkflow;
  return {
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
    const repoData = (await repoRes.json()) as {
      open_issues_count?: number;
    };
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
        console.error(`appdash: open issues/PRs count failed for ${app.id}`, err);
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

    await Promise.all(
      [...shasToResolve].map(async (sha) => {
        try {
          const info = await fetchCommitCountAndHead(app.repo, sha, token, fetchImpl);
          shaVersionCodes.set(sha, info.versionCode);
        } catch (err) {
          console.error(`appdash: commit count lookup failed for ${app.id}@${sha.slice(0, 7)}`, err);
          shaVersionCodes.set(sha, null);
        }
      }),
    );

    const main: MainBranchSummary = {
      versionCode: mainInfo.versionCode,
      shortSha: mainInfo.commit ? mainInfo.commit.sha.slice(0, 7) : null,
      commitTitle: mainInfo.commit ? firstLine(mainInfo.commit.commit.message) : null,
      committedAt:
        mainInfo.commit?.commit.committer?.date ??
        mainInfo.commit?.commit.author?.date ??
        null,
      url: mainInfo.commit?.html_url ?? null,
    };

    return {
      main,
      activeRun: active
        ? toCiRunSummary(active, shaVersionCodes.get(active.head_sha) ?? null, workflow)
        : null,
      latestRun: latest
        ? toCiRunSummary(latest, shaVersionCodes.get(latest.head_sha) ?? null, workflow)
        : null,
      githubRelease,
      githubCounts,
      uploadInProgress,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'GitHub lookup failed';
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
