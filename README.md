# appdash

Web dashboard for tracking Android app release status across Google Play tracks (especially Internal Beta) and GitHub Actions CI.

## Features

- **Internal Beta at a glance**: Live `versionCode`, `versionName`, release status, and how many commits `main` is ahead.
- **All Play tracks**: Production, Open (`beta`), Closed (`alpha`), and Internal (`internal`) tracks via the Google Play Developer API.
- **Upload-safe Play reads**: Skips opening a Google Play edit whenever an app has an active `main` CI/release run so in-flight uploads are never invalidated, and always deletes read-only edits in `finally`.
- **Live CI + versionCode**: Shows the exact `versionCode` currently being built on `main` (or the most recent completed CI status), derived via GitHub's API without cloning repositories.
- **Private repo support**: Runs server-side on Vercel using a fine-grained read-only GitHub PAT and an optional passcode gate (`APPDASH_PASSWORD`).

## Environment variables

Copy `.env.example` to `.env.local` for local development, or configure these in Vercel Project Settings → Environment Variables:

| Variable | Required | Description |
| --- | --- | --- |
| `APPDASH_APPS` | Yes | JSON array of `{ id, name, repo, packageName, workflow?, releaseWorkflow?, playSecretEnv? }`. |
| `GITHUB_TOKEN` | Recommended | Fine-grained GitHub PAT with read-only **Metadata**, **Contents**, **Actions**, **Issues**, and **Pull requests** on tracked repos (required for private repos and higher rate limits). |
| `PLAY_SERVICE_ACCOUNT_JSON` | Recommended | Single-line Google Play service account JSON key with access to the tracked apps. |
| `APPDASH_PASSWORD` | Optional | Passcode to protect the dashboard with an `HttpOnly` signed session cookie. |

## Development

```bash
npm install
npm run dev
```

`npm run dev` serves both the Vite frontend and local `/api/status` and `/api/auth` endpoints using your `.env.local` or shell environment.

## Checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Deploying to Vercel

1. Import `mikelward/appdash` in Vercel (framework preset: **Vite**).
2. Add `APPDASH_APPS`, `GITHUB_TOKEN`, `PLAY_SERVICE_ACCOUNT_JSON`, and optionally `APPDASH_PASSWORD` in Project Settings → Environment Variables.
3. Deploy.
