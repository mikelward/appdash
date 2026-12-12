---
trigger: always_on
alwaysApply: true
last_modified: 2026-12-12
---

# appdash

A Vite + React + TypeScript web app with Vercel serverless API routes (`api/status.ts`,
`api/auth.ts`) showing Google Play track status (especially Internal Beta) and GitHub
Actions CI status for Android apps. `SPEC.md` is the contract.

## Fleet conventions

Shared by every mikelward repo and the user-level agent config; canonical in mikelward/conf
`agents/AGENTS.md`. A repo's Project section overrides it.

### This file

- **Session start**. At the start of every session, print the full absolute path of the
  `AGENTS.md` you loaded and its `last_modified` date.
- **Canonical**. AGENTS.md is canonical; `CLAUDE.md` and `GEMINI.md` point to it. Keep it
  brief, generic to all agents (noting per-agent exceptions), and under 22,000 bytes.
  Bump `last_modified` whenever you edit this file.

### Talking to the user

- **Questions**. One at a time; wait for the answer.
- **Messages**. Send one only for a question, a blocker, something to act on, or a change
  of plan. No progress reports or narrating events.
- **Replies**. Short, key point first, ending with open PR links and any pending question.
- **Commands and URLs**. Give ones that work as pasted, never placeholders: find each
  value in the repo first, and ask only for those it lacks.

### Git

- **Branches**. `<agent>/<topic>` off a fresh `origin/main` (fetch by refspec). Never
  commit to `main`.
- **Commits**. One per logical change; fold in review fixes.
- **Subjects**. Changelog lines: imperative, the user-visible change, ≤ 70 chars. PR
  titles match.
- **Prefixes**. `docs:`, `test:`, `build:`, `refactor:` mark what users won't notice. No
  `feat:` or `fix:`.
- **Language**. US English everywhere.

### Quality

- **Tests**. Every behavior change gets one; a bug fix's fails first. Assert behavior,
  not structure.
- **Docs**. Keep `SPEC.md` and `README.md` current.
- **Errors**. Never swallow one silently: log context without secrets or user data, clean
  up acquired resources (especially Google Play edits), and surface failures honestly.
- **Privacy**. No private repository names, tokens, or service account keys in this
  public repository; tracked apps come from `APPDASH_APPS`.
- **Screenshots**. Every UI change includes screenshots of the changed UI in both chat and
  the PR comments.

## Project

- **Checks**. `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` must
  pass before pushing.
- **Play edit safety**. Never open a Google Play edit while an app has an active `main`
  CI/release run, and always delete the edit in `finally`.
- **Runtime dependencies**. Keep backend code on Node.js standard library (`node:crypto`,
  `fetch`) with zero extra runtime packages.
