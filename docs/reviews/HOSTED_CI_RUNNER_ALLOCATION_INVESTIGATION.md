# Hosted CI runner allocation — investigation record (2026-11-30)

Status: **EXTERNAL BLOCKER — root cause established 2026-11-30: GitHub account billing lock.**

## Update 2026-11-30 (PR #597, run #585)

GitHub's own check-run annotation now states the cause. For PR #597's reconciled
candidate `206b431a`, workflow run 46427547709 (`Milano Seal PR CI` #585), job
`validate` (check run 141878325728, `runner_id: 0`, 0 steps) carries the failure
annotation:

> The job was not started because your account is locked due to a billing issue.

(read via `GET /repos/{owner}/{repo}/check-runs/141878325728/annotations`). GitGuardian
Security Checks passed on the same commit. This is the same 3–4 s no-runner pattern as
runs #570–#583, so those failures are attributable to the same account-level lock.

## Effective branch governance (read 2026-11-30)

- `GET /repos/{owner}/{repo}/branches/main` → `protected: false`.
- Ruleset 21671475 "Milano Seal OS": `enforcement: active`, rules `deletion`,
  `non_fast_forward`, `pull_request`, `required_status_checks`, **but
  `conditions.ref_name.include` is empty**, so it targets no branch.
- `GET /repos/{owner}/{repo}/rules/branches/main` → `[]` (no effective rules on main).

Owner action: in Settings → Rules → Rulesets → "Milano Seal OS", add the target
"Include default branch" (`~DEFAULT_BRANCH`), keep enforcement Active, and confirm the
required status check `validate` and the required approving review are set. Not changed
from this session: governance changes require the owner.

## Original record (2026-11-30, earlier)

## Observed facts

| Run | Created (UTC) | Conclusion | Duration | Notes |
|---|---|---|---|---|
| `Milano Seal PR CI` #563 | 2026-11-29 08:11 | success | ~11 min | |
| #566 | 2026-11-29 08:25 | success | ~17 min | |
| #569 (`7653882f`) | 2026-11-29 09:47 | success | ~12 min | last successful run |
| #570 (`8dbdce9d`) | 2026-11-29 17:52 | failure | 4 s | first failing run |
| #570–#583 | 2026-11-29 17:52 → 2026-11-30 00:44 | failure (all 14) | 3–4 s each | includes PR #593 run 46330143625 and PR #594 run 46330695267 |

For PR #593's `validate` job 141557839745: `runner_id: 0`, empty `runner_name`,
started and completed within 2 seconds, and the check run's output
title/summary/text are empty. The job never reached a runner, so no step ran
and no step log exists. That matches the earlier `BlobNotFound` log result.

## Repository-controlled causes ruled out

- `.github/workflows/pr-ci.yml` last changed in `371f2507` (2026-11-26). The
  same file produced the successful runs #563–#569 and the failing #570–#583.
- A workflow syntax or permission error is reported before any job is created.
  Here the `validate` job exists and simply has no runner assigned.
- `runs-on: ubuntu-latest` and the `postgres:17` service are unchanged.

## Not accessible from this session

- Check-run annotations and the run's annotation banner text (the available
  tools return an empty check-run output).
- Repository and organization Actions settings, Actions usage, spending limits
  and billing state.
- Ruleset 21671475 and effective `main` branch rules.

## Earlier hypothesis (now confirmed by the annotation above)

An account-level restriction on GitHub-hosted runner minutes, for example a
billing lock or an exhausted spending limit. A prior hosted annotation quoted
in the owner directive reads: "The job was not started because your account is
locked due to a billing issue." It has not been re-observed in this session.

## Owner actions

1. Open https://github.com/milanoseal-principle/milano-seal-platform/actions/runs/46330143625
   and read the annotation banner on the `validate` job.
2. If it cites billing or spending limits, resolve it at
   https://github.com/settings/billing (the account owner is required). No paid
   spending was changed from this session.
3. Re-run only the exact final candidate once runners allocate. Note that
   `pr-ci.yml` triggers only for pull requests into `main`, so PR #595
   (stacked on PR #594's branch) gets no hosted run until it is retargeted
   to `main`.
4. In ruleset 21671475, confirm that `main` is targeted, enforcement is
   active, and an independent approval plus the `validate` check are
   required.
