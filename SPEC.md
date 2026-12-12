# appdash specification

`appdash` is a web dashboard showing the release and CI status of Android apps across Google Play and GitHub Actions.

## What it shows per app

1. **Google Play Internal Beta (primary)**
   - Latest release `versionCode` (and `versionName` when set) and status (`Live`, `Rollout N%`, `Halted`, `Draft`) from the Google Play Developer API `internal` track.
   - Commits ahead on `main` (`main` `versionCode - internal versionCode`) when `main` has unreleased commits.
   - Fallback to the latest GitHub `v<versionCode>` prerelease when Play credentials are not configured.
2. **Other Google Play tracks**
   - `production`, `beta` (open testing), and `alpha` (closed testing) `versionCode` and rollout percentage.
3. **CI status**
   - If a `main` workflow run is currently `in_progress`, `queued`, `waiting`, `pending`, or `requested`, shows that active run and the exact `versionCode` it is building (`git rev-list --count <head_sha>` derived from GitHub's commits API `Link` header `rel="last"`).
   - Otherwise shows the most recent `main` CI run's conclusion (`Passed`, `Failed`, `Cancelled`), its `versionCode`, commit title, short SHA, and relative timestamp.
   - When an active run exists, also shows the last completed run's conclusion in the card footer.

## Google Play edit safety

Reading tracks from the Google Play Developer API requires opening an edit (`POST /edits`), reading `GET /edits/{id}/tracks`, and deleting the edit (`DELETE /edits/{id}`) without committing. Because opening an edit invalidates any open edit for that app under the same service account:

- `appdash` **never** opens a Play edit for an app while that app has an active `main` CI or release workflow run. Instead it returns `state: "upload_in_progress"` (along with any cached tracks).
- `DELETE /edits/{id}` always runs in a `finally` block so no dangling edit is left behind.
- Play track results are cached in memory for 60 seconds unless `?refresh=1` is requested.

## Configuration and privacy

- Tracked apps are configured via the `APPDASH_APPS` environment variable (JSON array) rather than committed to this public repository, keeping private repository names out of version control.
- Credentials (`GITHUB_TOKEN`, `PLAY_SERVICE_ACCOUNT_JSON`, optional per-app Play service account env vars, and optional `APPDASH_PASSWORD`) live only on the server (Vercel environment variables) and are never sent to the browser or logged.
- Optional passcode gate: when `APPDASH_PASSWORD` is set, `/api/status` requires a valid HMAC-signed `HttpOnly; SameSite=Lax` session cookie obtained via `POST /api/auth`.

## Cost and reliability

- **Hosting**: Vercel Hobby (free tier); Vite static bundle plus two lightweight Node.js serverless functions (`/api/status`, `/api/auth`).
- **Runtime dependencies**: React and ReactDOM on the client; Node.js built-in `node:crypto` and `fetch` on the server (zero third-party backend dependencies).
- **Failure isolation**: GitHub and Play requests run per app; a failure on one app is reported inline on that app's card without breaking the rest of the dashboard.
