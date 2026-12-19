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

export interface AuthStatusResponse {
  required: boolean;
  authenticated: boolean;
}

export interface UnreleasedCommit {
  sha: string;
  shortSha: string;
  subject: string;
  url: string;
  date: string | null;
  releaseWorthy?: boolean;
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
