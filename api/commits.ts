import { createHmac, timingSafeEqual } from 'node:crypto';

// Self-contained Vercel Node.js Web Fetch handler for /api/commits.
// Keep zero relative imports here: Vercel's function bundler drops
// underscore-prefixed paths and traces outside-api/ imports inconsistently.
// Session cookie verification is mirrored from api/auth.ts.

export interface UnreleasedCommit {
  sha: string;
  shortSha: string;
  subject: string;
  url: string;
  date: string | null;
  releaseWorthy: boolean;
}

export interface UnreleasedCommitsResponse {
  appId: string;
  repo: string;
  fromVersionCode: number | null;
  total: number;
  commits: UnreleasedCommit[];
  source: 'compare' | 'commits';
  compareUrl: string;
  truncated: boolean;
}

const SESSION_COOKIE_NAME = 'appdash_session';
const GITHUB_API = 'https://api.github.com';
const MAX_COMMITS = 100;
// Matches the non-release commit prefixes skipped by the Android repos' deploy
// workflows (ci.yml "Build release notes").
const NON_RELEASE_PREFIX_RE =
  /^(ci|docs|internal|refactor|tests?|todo|build):/i;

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

interface ConfiguredApp {
  id: string;
  repo: string;
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function findConfiguredApp(
  rawApps: string | undefined,
  appId: string,
): ConfiguredApp | null {
  if (!rawApps || !rawApps.trim()) return null;
  try {
    const parsed = JSON.parse(rawApps) as unknown;
    if (!Array.isArray(parsed)) return null;
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      const repo = typeof record.repo === 'string' ? record.repo.trim() : '';
      if (id === appId && REPO_PATTERN.test(repo)) {
        return { id, repo };
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface RawGitHubCommitItem {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    committer?: { date?: string };
    author?: { date?: string };
  };
}

function firstLine(message: string | undefined): string {
  if (!message) return '';
  return message.split('\n')[0]?.trim() ?? '';
}

function toUnreleasedCommit(item: RawGitHubCommitItem): UnreleasedCommit {
  const subject = firstLine(item.commit?.message) || item.sha.slice(0, 7);
  return {
    sha: item.sha,
    shortSha: item.sha.slice(0, 7),
    subject,
    url: item.html_url,
    date: item.commit?.committer?.date ?? item.commit?.author?.date ?? null,
    releaseWorthy: !NON_RELEASE_PREFIX_RE.test(subject),
  };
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

export async function fetchUnreleasedCommits(
  app: ConfiguredApp,
  options: {
    fromVersionCode: number | null;
    count: number;
    token?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<UnreleasedCommitsResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const boundedCount = Math.min(Math.max(1, options.count), MAX_COMMITS);
  const headers = githubHeaders(options.token);

  if (options.fromVersionCode != null && options.fromVersionCode > 0) {
    const tag = `v${options.fromVersionCode}`;
    const compareUrl = `${GITHUB_API}/repos/${app.repo}/compare/${encodeURIComponent(tag)}...main`;
    const compareRes = await fetchImpl(compareUrl, { headers });
    if (compareRes.ok) {
      const data = (await compareRes.json()) as {
        ahead_by?: number;
        html_url?: string;
        commits?: RawGitHubCommitItem[];
      };
      const rawCommits = Array.isArray(data.commits) ? data.commits : [];
      // GitHub compare returns oldest-first; reverse so newest commit is first.
      const newestFirst = [...rawCommits].reverse().map(toUnreleasedCommit);
      const total =
        typeof data.ahead_by === 'number' && data.ahead_by >= newestFirst.length
          ? data.ahead_by
          : newestFirst.length;
      const sliced = newestFirst.slice(0, MAX_COMMITS);
      return {
        appId: app.id,
        repo: app.repo,
        fromVersionCode: options.fromVersionCode,
        total,
        commits: sliced,
        source: 'compare',
        compareUrl:
          data.html_url || `https://github.com/${app.repo}/compare/${tag}...main`,
        truncated: total > sliced.length,
      };
    }
    if (compareRes.status !== 404) {
      throw new Error(
        `GitHub compare API returned ${compareRes.status} for ${app.repo} (${tag}...main)`,
      );
    }
  }

  const commitsUrl = `${GITHUB_API}/repos/${app.repo}/commits?sha=main&per_page=${boundedCount}`;
  const commitsRes = await fetchImpl(commitsUrl, { headers });
  if (!commitsRes.ok) {
    throw new Error(
      `GitHub commits API returned ${commitsRes.status} for ${app.repo}`,
    );
  }
  const rawList = (await commitsRes.json()) as RawGitHubCommitItem[];
  const commits = Array.isArray(rawList)
    ? rawList.slice(0, boundedCount).map(toUnreleasedCommit)
    : [];
  const total = Math.max(options.count, commits.length);

  return {
    appId: app.id,
    repo: app.repo,
    fromVersionCode: options.fromVersionCode,
    total,
    commits,
    source: 'commits',
    compareUrl: `https://github.com/${app.repo}/commits/main`,
    truncated: total > commits.length,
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

export async function handleCommitsRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (!isRequestAuthorized(request.headers.get('cookie'), env.APPDASH_PASSWORD)) {
    return jsonResponse({ error: 'Authentication required' }, 401);
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return jsonResponse({ error: 'Invalid request URL' }, 400);
  }

  const appId = url.searchParams.get('appId')?.trim() ?? '';
  if (!appId) {
    return jsonResponse({ error: 'Missing appId query parameter' }, 400);
  }

  const app = findConfiguredApp(env.APPDASH_APPS, appId);
  if (!app) {
    return jsonResponse({ error: `Unknown appId "${appId}"` }, 404);
  }

  const fromRaw = url.searchParams.get('from');
  const fromParsed = fromRaw != null && fromRaw.trim() !== '' ? Number(fromRaw) : null;
  if (
    fromParsed !== null &&
    (!Number.isInteger(fromParsed) || fromParsed <= 0)
  ) {
    return jsonResponse({ error: 'Invalid from versionCode' }, 400);
  }

  const countRaw = url.searchParams.get('count');
  const countParsed = countRaw != null && countRaw.trim() !== '' ? Number(countRaw) : 20;
  if (!Number.isInteger(countParsed) || countParsed <= 0) {
    return jsonResponse({ error: 'Invalid count' }, 400);
  }

  try {
    const payload = await fetchUnreleasedCommits(app, {
      fromVersionCode: fromParsed,
      count: countParsed,
      token: env.GITHUB_TOKEN?.trim() || undefined,
      fetchImpl,
    });
    return jsonResponse(payload, 200);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to load unreleased commits';
    console.error(`appdash: /api/commits failed for ${app.id}: ${message}`);
    return jsonResponse({ error: message }, 502);
  }
}

export async function GET(request: Request): Promise<Response> {
  return handleCommitsRequest(request);
}
