# AgentAudit (`AiAudit`)

AgentAudit is a deterministic, read-only evidence-verification Forge app for Jira (Atlassian Codegeist 2026).

See [`CONTRACT.md`](CONTRACT.md) for the frozen MVP technical contract v1.0.

## Current status (branch `feature/forge-jira`)

- **Jira adapter (`src/adapters/jira.js`):** Read-only Jira REST API v3 adapter (`getIssue`, `getRemoteLinks`, `getComments`) using `api.asUser().requestJira(...)` and `read:jira-work`.
- **Deterministic core engine (`src/core/`):** Framework-independent ADF extraction, criterion classification, C1–C6 claim checks, requirement evaluation, report validation, aggregation, and `runAudit()`.
- **Issue-panel resolver (`src/resolvers/jira-issue-panel.js`, `src/resolvers/jira-issue-data.js`):** Preserves `getText` and `getJiraIssueData`, and exposes `runAudit` in Jira-only mode (`provider: null`).
- **Issue-panel UI (`src/frontend/main-ui-kit/jira-issue-panel.jsx`):** Functional UI Kit panel displaying initial, loading, error/retry, overall verdict, counts, criteria, claim checks, evidence, missing-evidence notices, recommendations, and disclaimer.
- **GitHub adapter:** Not yet connected on `feature/forge-jira`. Missing GitHub evidence is reported honestly as `MISSING`, never `FAILED`.

## Local verification

```powershell
node --test
forge lint
```

## 24. Forge Spike Findings (S1 & S2)

Full spike logs and details are preserved under [`docs/spikes/S1-rovo-action-roundtrip.md`](docs/spikes/S1-rovo-action-roundtrip.md) and [`docs/spikes/S2-jira-issue-retrieval.md`](docs/spikes/S2-jira-issue-retrieval.md). Temporary spike handlers (`src/actions/rovo-spike.js`, `src/actions/s2-jira-retrieval-spike.js`) are retained on disk for reference and removed from the production `manifest.yml`.

### S1 — Rovo Action Roundtrip (`PASS`, app version `2.1.0`, `development`)

- Rovo Chat successfully invoked the Forge action `agentaudit-rovo-spike` via `AgentAudit Spike Tester` and passed explicit input `issueKey: "TEST-123"`.
- Observed `payload.context` keys: `agentId`, `cloudId`, `moduleKey`, and `userAccess` (alongside action inputs).
- **Assumption that failed:** Jira issue context (`payload.context.jira`) was **not** automatically supplied by Rovo (`jiraContextPresent: false`).
- **Solution implemented:** Require an explicit `issueKey` input on Rovo actions; never assume implicit Jira context is present.
- **Additional observation:** Rovo Chat reformatted/omitted fields in its displayed JSON (`jiraIssueContext: {}`, omitted `notice` and `matchesContextIssueKey`). Authoritative verification must rely on sanitized Forge runtime logs.

### S2 — Live Jira Retrieval (`PASS`, app version `3.0.0`, `one-atlas-fvcb.atlassian.net`)

- Deployed with `read:jira-work` (`MAJOR_VERSION_RULE` approved) and upgraded installation `2d19acd0-6dbd-4ad4-901e-4f500fbacf80`.
- **Invalid issue key test:** Rejected before calling Jira (`validationErrorCode: "INVALID_ISSUE_KEY"`, `sourceErrors: []`).
- **Live empty-issue test (`MOBL-57`):** Returned `ok: true`, `partial: false`, `returnedIssueKey: "MOBL-57"`, `hasSummary: true`, `statusCategory: "todo"` (confirming Jira `new` -> `todo` normalization), `hasDescription: false`, `descriptionFormat: "none"`, `remoteLinkCount: 0`, `commentCount: 0`, `sourceErrors: []`.
- **Live populated-issue test (`MOBL-58`):** Created one disposable task with an ADF `Acceptance Criteria` description, remote link `10133` (`chore: add initial Forge app scaffold`, `implements`), and comment `84900` (`Pranav Bhardwaj`). Forge log confirmed `ok: true`, `partial: false`, `hasDescription: true`, `descriptionFormat: "adf"`, `remoteLinkCount: 1`, `commentCount: 1`, `sourceErrors: []`. Read-only `twg context jira workitem MOBL-58 -o json` confirmed stored remote link `10133` points to literal URL `https://github.com/pranavvb26-lang/AiAudit/pull/1`.
- **Nonexistent issue test (`MOBL-99999`):** Returned `ok: false`, `partial: false`, `sourceErrors: [{ source: "jira", kind: "not_found", retryable: false }]`.
- **Log hygiene:** `[agentaudit-s2-jira-spike]` logs omit descriptions, comment bodies, summaries, URLs, emails, tokens, headers, and account IDs.
- **Fallback note:** When remote links are absent on a Jira issue, a remote-link PR URL extraction fallback remains necessary before GitHub evidence can be fetched.
- **Pending live checks (at S2 completion):**
  - Live rendering of the updated UI Kit issue panel (`jira-issue-panel.jsx`) and live `req.context.extension.issue.key` verification — **subsequently verified** on `MOBL-58` and `MOBL-57` with AgentAudit `3.2.0` (`da74067`); see below.
  - Live restricted-issue (`forbidden`/`not_found`) test (if a restricted project/issue is available on the site).
  - Live GitHub REST integration (awaiting Person B's `src/adapters/github.js`).

## Day 1 Live Jira UI Verification (AgentAudit `3.2.0`, commit `da74067`)

### Deployment and local check summary

- **Deployed version:** AgentAudit `3.2.0` (`development` environment)
- **Commit:** `da74067` (`feature/forge-jira`, authoritative `src/core/run-audit.js` integrated from `origin/run-c1-core-engine` @ `f726dcd`)
- **Installation:** `2d19acd0-6dbd-4ad4-901e-4f500fbacf80` on `one-atlas-fvcb.atlassian.net: Jira` confirmed `Up-to-date` (Version `3`)
- **Automated backend tests (`node --test`):** `21/21` passing (`0` failed, `0` skipped, `0` todo)
- **Forge lint (`forge lint`):** `No issues found.`
- **Whitespace check (`git diff --check`):** clean

### Live Jira UI verification (Jira Cloud, `development`)

#### Test 1 — `MOBL-58` (populated issue: ADF criteria, PR #1 remote link, comment)

- Live **AgentAudit** Jira issue panel opened and **Run Audit** executed.
- **Overall status:** `INCOMPLETE`
- **Counts:** `verified: 0`, `missing: 2`, `needsReview: 0`, `contradicted: 0`
- **Acceptance criteria:**
  1. `CI pipeline passes` — `MISSING`
  2. `Initial Forge app scaffold is merged` — `MISSING`
- **Claim checks:**
  - `C1`: `MISSING`
  - `C2`: `NEEDS_REVIEW`
  - `C3`: `MISSING`
  - `C4`: `MISSING`
  - `C5`: `MISSING`
  - `C6`: `NEEDS_REVIEW`
- GitHub provider unavailability was represented as `unreachable`.
- Missing evidence was not classified as `FAILED`.

#### Test 2 — `MOBL-57` (empty issue: no description, remote links, or comments)

- Live **AgentAudit** Jira issue panel opened and **Run Audit** executed.
- **Overall status:** `NO_CRITERIA`
- **Counts:** `verified: 0`, `missing: 0`, `needsReview: 0`, `contradicted: 0`
- Zero supported acceptance criteria found; empty acceptance criteria message displayed.
- `C1`–`C5` and `C6` evaluated as shown in the actual report.
- **Evidence:** one item (`ev-status-1`, `jira_status`, `To Do`).

*(Note: the loading spinner state was not independently observed live.)*

### Verification categories

- **Live Jira UI verification:** `MOBL-58` and `MOBL-57` **AgentAudit** issue-panel runs on AgentAudit `3.2.0` (`development`, `one-atlas-fvcb.atlassian.net`).
- **Local automated tests:** `21/21` passing `node --test` tests (`jira-adapter.test.mjs`, `jira-issue-flow.test.mjs`, `run-audit-resolver.test.mjs`) using mocked Jira REST responses with the real `src/core/run-audit.js`, plus `forge lint` (`No issues found.`) and `git diff --check` (clean).
- **Code-level inspection:** UI Kit panel (`jira-issue-panel.jsx`), resolver (`jira-issue-data.js`, `jira-issue-panel.js`), Jira adapter (`jira.js`), and pure `src/core/` modules reviewed on `feature/forge-jira`.

### Pending work (not complete)

- Simultaneous joint integration session with Person B has not occurred.
- `main` branch is not updated or verified as deployable (PR #2 remains open).
- Git branch consolidation is not complete (Person B's core tests/fixtures remain on `origin/run-c1-core-engine`; `CONTRACT.md` on `feature/forge-jira` is still v1.0 while finalized v1.1 lives on `origin/chore/contract-v1.1`, `origin/feature/core-engine`, and `origin/run-c1-core-engine`; Person B's S4 `jira-issue-panel.jsx` is not yet pushed for reconciliation).
- GitHub adapter integration (`src/adapters/github.js` and `api.github.com` egress permission) is not complete.
- Live restricted-issue (`403`/`not_found`) test remains pending if a restricted project/issue is available.
- Independent live observation of the loading spinner remains pending.
