import type { AppConfig } from './types.ts';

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
    if (typeof record.releaseWorkflow === 'string' && record.releaseWorkflow.trim()) {
      app.releaseWorkflow = record.releaseWorkflow.trim();
    }
    if (typeof record.playSecretEnv === 'string' && record.playSecretEnv.trim()) {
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
