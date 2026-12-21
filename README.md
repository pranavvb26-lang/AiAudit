# AgentAudit (`AiAudit`)

AgentAudit is a deterministic, read-only evidence-verification Forge app for Jira and GitHub (Atlassian Codegeist 2026). It checks whether a Jira issue's acceptance criteria are supported by evidence from Jira and an optional linked GitHub pull request, reporting each criterion as `VERIFIED`, `MISSING`, `CONTRADICTED`, or `NEEDS_REVIEW`.

It never writes to Jira or GitHub. Unavailable evidence is reported as `MISSING`, never as a failure.

See [`CONTRACT.md`](CONTRACT.md) for the frozen MVP technical contract **v1.1** (emitted reports carry `auditVersion: "1.0"`).

## What It Audits & Architecture

- **Acceptance criteria (`src/core/criteria.js`):** Extracted from the Jira issue ADF description under an `Acceptance Criteria` heading or an `AC:` paragraph, supporting bullet, numbered, and checkbox lists.
- **Deterministic core engine (`src/core/`):** Framework-independent criterion classification (`ci_pass`, `test_coverage`, `delivery`, `behavioural`), C1–C6 claim checks, requirement evaluation, schema validation, aggregation, and `runAudit()`.
  - Overall verdicts: `VERIFIED`, `INCOMPLETE`, `FAILED`, or `NO_CRITERIA`.
  - `counts` tallies `requirements` only; claim checks (`C1`–`C6`) are diagnostic signals and are excluded from `counts`.
  - Behavioural criteria are always `NEEDS_REVIEW` and never auto-verified.
- **Jira adapter (`src/adapters/jira.js`):** Read-only Jira REST API v3 adapter (`getIssue`, `getRemoteLinks`, `getComments`) using `api.asUser().requestJira(...)` and the `read:jira-work` scope.
- **GitHub adapter & Forge transport (`src/adapters/github.js`, `src/adapters/github-transport.js`):** Optional read-only provider (`parsePrUrl`, `getPr`, `getFiles`, `getChecks`) backed by `@forge/api` `fetch` against `https://api.github.com` (GET-only, strict `/repos/...` path validation, sanitized error mapping).
- **Shared execution path (`src/resolvers/jira-issue-data.js`):** Both the Jira issue panel (`src/resolvers/jira-issue-panel.js`, resolver `runAudit`) and the Rovo action (`src/actions/audit-work-item.js`, action `audit-work-item`) delegate through `createRunAuditHandler()` -> `runAudit()`, producing consistent verdicts for the same issue.
- **Issue-panel UI (`src/frontend/main-ui-kit/jira-issue-panel.jsx`):** UI Kit panel displaying context loading, current issue key, error/retry, overall verdict, counts, criteria, claim checks, evidence (including `ci_run` status and conclusion as supplied by the backend), missing-evidence notices, recommendations, and disclaimer.

## Current Status (`main`, production `v2.0.0` — 21 December 2026)

- **Repository integration:** Rovo PR `#12` (`feature/rovo` → `feature/forge-jira`) and PR `#2` (`feature/forge-jira` → `main`) are merged into `main` (alongside PRs `#1`–`#10`).
- **Production deployment & installation:** AgentAudit **`v2.0.0`** deployed to `production` (`2026-12-21T14:58:20.567Z`, major version `2`, `Success`) and installed on `spit-team-fn39u7v9.atlassian.net: Jira` (installation `40b0e684-c3bf-47f6-b20c-1ac9d6da9e67`, Version `2`, `Up-to-date`).
- **Development deployment & installation:** Major version `4` (`2026-12-21T14:04:52.631Z`, `Active`) installed on `one-atlas-fvcb.atlassian.net: Jira` (installation `2d19acd0-6dbd-4ad4-901e-4f500fbacf80`, `Up-to-date`).
- **GitHub token configuration:** Encrypted `GITHUB_TOKEN` environment variables are configured separately in both `development` and `production`.
- **Privacy policy:** Publicly hosted at [`https://pranavvb26-lang.github.io/AiAudit/privacy-policy.html`](https://pranavvb26-lang.github.io/AiAudit/privacy-policy.html) (GitHub Pages from `main` / `/docs`, HTTPS enforced).
- **Jira panel & Rovo (`development`):** Live-verified on `MOBL-59` (panel + `Audit Work Item (development)` in Rovo Studio) and `MOBL-59` (`VERIFIED`), `MOBL-60` (`INCOMPLETE`), and `MOBL-61` (`FAILED`) via `AgentAudit` (`agentaudit-agent`).
- **Evidence UI (PR #10):** `ci_run` evidence displays backend-supplied `status` and `conclusion`.
- **External MCP (`rovo:mcp`):** Verified end-to-end via **MCP Inspector CLI** against `https://mcp.atlassian.com/forge/3276299c-6d01-49a1-ac5d-1795ef670f3d` (OAuth authorization completed, `tools/list` discovered `audit-work-item` with required `issueKey` string, and `tools/call` on `KAN-4` returned `VERIFIED` `2/2` with `sourceErrors: []`), proving external MCP endpoint authentication, tool discovery, and invocation (other clients such as Claude Code have not been verified end-to-end). Correlated with production Forge invocation `e2174d4b-a261-4c0b-859a-0ef923e2642b` (`2026-12-21T18:45:55.155Z` vs. MCP `generatedAt` `2026-12-21T18:45:53.377Z`; caller identity is not explicitly logged by the sanitized Forge summary log).
- **Production `KAN-4` independent panel verification:** Sampada independently confirmed the production Jira issue panel returned `VERIFIED`, `2/2` acceptance criteria, matching Rovo.
- **Not yet complete / unverified:**
  - The final release is **not** yet frozen (no Git tag or GitHub Release created yet).
  - `app.rovo` metadata remains pending because Forge CLI `16.2.0`'s bundled schema (`@forge/manifest@13.11.0`, `AppSchema` with `additionalProperties: false`) does not define `rovo` and rejects it. Update `manifest.yml` with `app.rovo` before the **5 January 2027** enforcement deadline once a compatible Forge CLI is released.
  - Post-`v2.0.0` `main` commit `c8da28b` (removes legacy `console.log(req)` from `src/resolvers/jira-global-page.js` and adds `docs/privacy-policy.html`) has not yet been redeployed to `production` (which is still running `cb3e3e4`).
  - Live restricted-issue (`403`/`not_found`) test remains pending if a restricted project/issue is available.
  - Independent live observation of the issue-panel loading spinner remains pending.
  - PR `#11` (`docs/readme-day2` → `feature/core-engine`) remains open; its content has already been reconciled into `main`.

## Using It

1. Open a Jira issue with acceptance criteria under `Acceptance Criteria` or `AC:`.
2. Open the **AgentAudit** Jira issue panel and click **Run Audit**.
3. Or open **Rovo Chat**, select the **`AgentAudit`** agent (`agentaudit-agent`), and provide an **explicit Jira issue key** (for example, `MOBL-59`). It invokes **`audit-work-item`**, returning a compact, redacted projection of the same deterministic audit report.
   - Do not expect Rovo to infer the issue key from implicit chat or page context.
   - For authoritative verification, inspect sanitized Forge logs (`[agentaudit-rovo-audit]`), as Rovo Chat may reformat displayed fields.

## Installation & Configuration

### Prerequisites

- Node.js compatible with the project test runner (`package.json` does not declare an `engines` field; local verification runs on Node.js `v24.22.1`, and `manifest.yml` targets Forge runtime `nodejs26.x`).
- Dependencies match `package.json` (`@forge/api@^8.6.1`, `@forge/bridge@^7.0.0`, `@forge/react@^12.0.0`, `@forge/resolver@^2.0.0`, `react@^18.2.0`) and `package-lock.json` (`lockfileVersion: 3`).
- Forge CLI logged in with `forge login`.

### Permissions (`manifest.yml`)

- Jira scope: `read:jira-work`
- GitHub backend egress:
  ```yaml
  permissions:
    scopes:
      - read:jira-work
    external:
      fetch:
        backend:
          - address: https://api.github.com
  ```
  *(Note: adding or changing backend egress triggers `MAJOR_VERSION_RULE` approval on deploy and removes Runs on Atlassian eligibility.)*

### Setup, Deployment & Installation

`forge deploy` and installing the app on a Jira site are **separate steps**: deploying uploads code to a Forge environment (`development`, `staging`, or `production`), while installing attaches that environment to a specific Jira site.

```powershell
npm ci
forge lint --non-interactive
forge deploy -e development
```

- **Fresh Jira site installation:**
  ```powershell
  forge install -e development -s <your-site>.atlassian.net -p Jira
  ```
- **Upgrading an existing installation:** Run `forge install --upgrade -e development` (with `-s <your-site>.atlassian.net -p Jira` in non-interactive mode) **only** when Forge reports that the installation is outdated or when permissions, scopes, egress URLs, or major versions change.
- **Note:** Deploying from an older branch that omits `main`'s `manifest.yml` entries (`rovo:agent`, `rovo:mcp`, `action`, `rovo-audit-fn`, and `https://api.github.com` egress) would remove them from the target environment.

### GitHub Token Configuration (Optional, Full Mode)

Create a **fine-grained personal access token** scoped strictly to the target repository (for the demo: `pranavvb26-lang/agentaudit-demo`) with **read-only** permissions:
- **Metadata:** Read-only
- **Pull requests:** Read-only
- **Checks:** Read-only

Store it as an **encrypted** Forge environment variable (never commit it or paste it into chat, source files, command arguments, or logs):

```powershell
forge variables set --encrypt -e development GITHUB_TOKEN
forge variables set --encrypt -e production GITHUB_TOKEN
```

- **Separate environments:** Configure `production` (and `staging`, if used) tokens separately from `development`. Do **not** reuse development test tokens in production.
- **Jira-only fallback:** When `GITHUB_TOKEN` is missing or blank, `createDefaultGitHubProvider()` returns `null` and audits run in Jira-only mode (`ci_pass`, `test_coverage`, and `delivery` report `MISSING`; `behavioural` reports `NEEDS_REVIEW`; a `github / unreachable` source error is added only if a GitHub PR link is present).

### External MCP Endpoint & Administration

The app-specific Forge MCP endpoint (`rovo:mcp` key `agentaudit-mcp`, tool `audit-work-item`) is:

`https://mcp.atlassian.com/forge/3276299c-6d01-49a1-ac5d-1795ef670f3d`

Site administrators manage exposed MCP tools per Jira site in Atlassian Administration:

1. Open **Atlassian Admin → Apps → Sites →** select the target Jira site **→ Connected apps**.
2. Select **View app details** for **AgentAudit**.
3. Under **Tools** / **Tools selection**, enable tool exposure to MCP-compatible apps (disabled by default per site installation) and verify `audit-work-item` is enabled.

**Authentication & verified status:** External MCP clients connect over Streamable HTTP using **OAuth 2.1** authorization under the invoking user's Atlassian permissions. End-to-end verification passed using **MCP Inspector CLI** against production `KAN-4` (see below), proving external MCP endpoint authentication, tool discovery, and invocation; other clients such as Claude Code have not been verified end-to-end.

## Local Verification & Testing

```powershell
node --test
forge lint --non-interactive
git diff --check
```

The test suite (`159/159` passing on `main`) covers ADF criteria extraction, criterion classification, C1–C6 deterministic rules, overall aggregation, report schema validation, Jira adapter/resolver flows, the GitHub adapter, the Forge GitHub transport wrapper, the `audit-work-item` Rovo action, and end-to-end `CONTRACT.md` v1.1 scenarios.

## Live Demo Scenarios (`agentaudit-demo`)

Three verified Jira tasks in project `MOBL` are linked to pull requests in `pranavvb26-lang/agentaudit-demo`:

| Scenario | Jira Issue | Linked PR | PR & CI State | Verified Overall Result |
|---|---|---|---|---|
| **A — Verified** | `MOBL-59` | `#1` | Merged, passing `test` CheckRun on PR `head.sha` | `VERIFIED` |
| **B — Incomplete** | `MOBL-60` | `#2` | Open, CI skipped via `[skip ci]` (`0` CheckRuns) | `INCOMPLETE` |
| **C — Failed** | `MOBL-61` | `#3` | Merged, failing `test` CheckRun on PR `head.sha` *(conditional on `GITHUB_EVENT_NAME === 'pull_request'` so `main` stays green)* | `FAILED` |

Each issue carries the acceptance criteria `CI pipeline passes.` and `Pull request is merged.` Run the audit from the Jira issue panel or from Rovo (`agentaudit-agent` -> `audit-work-item`).

### Production Smoke Test (`KAN-4`, `spit-team-fn39u7v9.atlassian.net`)

- **Linked PR:** [`agentaudit-demo#4`](https://github.com/pranavvb26-lang/agentaudit-demo/pull/4) (`MERGED`)
- **PR head SHA:** `587642abed9bd3c27601a7545d43930cfe807228`
- **CI run:** [`test` CheckRun `156909205520` (`success`)](https://github.com/pranavvb26-lang/agentaudit-demo/actions/runs/50839960151/job/156909205520)
- **Jira issue panel result:** `VERIFIED`, `2/2` acceptance criteria.
- **Production Rovo Forge log result (`audit-work-item`):** `VERIFIED`, `2/2` acceptance criteria (`ok: true`, `mode: "full"`, `githubConfigured: true`, `verified: 2`, `missing: 0`, `contradicted: 0`, `needsReview: 0`, `claimCheckCount: 6`, `evidenceCount: 3`, `sourceErrors: []`), invocation `a8e0ce54-7a3a-492a-98e8-99251169ad05` at `2026-12-21T17:16:35.270Z` (`2026-12-21 22:46:35 IST`, after remote link ID `10000` was created around `21:54 IST`). *(The sanitized log records aggregate counts only and does not enumerate individual C1–C6 or evidence items.)*
- **External MCP end-to-end result (`MCP Inspector CLI`):**
  - Endpoint: `https://mcp.atlassian.com/forge/3276299c-6d01-49a1-ac5d-1795ef670f3d`
  - OAuth authorization completed; `tools/list` discovered `audit-work-item` with required `issueKey` string input; `tools/call` audited `KAN-4` (proves external MCP endpoint authentication, tool discovery, and invocation via MCP Inspector CLI; other clients such as Claude Code are not claimed as verified).
  - Result: `overall: VERIFIED`, `verified: 2`, `missing: 0`, `contradicted: 0`, `needsReview: 0`, `sourceErrors: []` (`generatedAt`: `2026-12-21T18:45:53.377Z`).
  - Correlated production Forge log: invocation `e2174d4b-a261-4c0b-859a-0ef923e2642b` at `2026-12-21T18:45:55.155Z` (`+1.778s`, matching action, issue key, status, counts, and empty `sourceErrors`). *(Qualification: the sanitized Forge log does not explicitly record the external caller identity, so correlation is based on timestamp and report fields.)*
- **Issue status:** `KAN-4` remains in `To Do`.
- **`C6` (`completion_claim`):** `MISSING` because no relevant completion claim existed in Jira comments.
- **Independent panel verification:** Sampada independently confirmed the production Jira issue panel returned `VERIFIED`, `2/2` acceptance criteria, matching Rovo.

### Manual Issue Creation Fallback

If no sample-data helper is available, create demo issues manually:
1. Create a Jira `Task` in the target project (`To Do`).
2. Add an `Acceptance Criteria` heading in the description with a bulleted list of criteria.
3. Add a Jira remote link pointing to the GitHub pull request URL (`https://github.com/<owner>/<repo>/pull/<number>`).
4. Put the exact Jira issue key in the PR **title or body** (not only the branch name).
5. For an open `INCOMPLETE` demo issue, avoid adding unnegated comments claiming the work was `merged`, `shipped`, `deployed`, or `released`, or delivery contradiction logic will report `FAILED`.

## Privacy Policy

The public privacy policy for AgentAudit is published via GitHub Pages (`main` / `/docs`) at:

[https://pranavvb26-lang.github.io/AiAudit/privacy-policy.html](https://pranavvb26-lang.github.io/AiAudit/privacy-policy.html)

## Limitations

- Jira-only mode (no `GITHUB_TOKEN`) cannot verify CI, changed files, or PR merge state; those requirements report `MISSING`.
- `behavioural` criteria are always `NEEDS_REVIEW` and are never verified automatically.
- `test_coverage` criteria never auto-verify to `VERIFIED` (at best `NEEDS_REVIEW` when CI passes and a test/spec path changed).
- `C2` checks PR title and body only (branch name is not supplied by `getPr`).
- This audit evaluates available evidence; it does not prove the absence of defects.

## 24. Forge Spike Findings (S1 & S2 — Historical Record)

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
  - Live GitHub REST integration — **subsequently verified** on `MOBL-59`, `MOBL-60`, and `MOBL-61` with AgentAudit `4.2.0`.

## Day 1 Live Jira UI Verification (AgentAudit `3.2.0`, commit `da74067` — Historical Record)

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

### Verification categories (Day 1 snapshot)

- **Live Jira UI verification:** `MOBL-58` and `MOBL-57` **AgentAudit** issue-panel runs on AgentAudit `3.2.0` (`development`, `one-atlas-fvcb.atlassian.net`).
- **Local automated tests:** `21/21` passing `node --test` tests (`jira-adapter.test.mjs`, `jira-issue-flow.test.mjs`, `run-audit-resolver.test.mjs`) using mocked Jira REST responses with the real `src/core/run-audit.js`, plus `forge lint` (`No issues found.`) and `git diff --check` (clean).
- **Code-level inspection:** UI Kit panel (`jira-issue-panel.jsx`), resolver (`jira-issue-data.js`, `jira-issue-panel.js`), Jira adapter (`jira.js`), and pure `src/core/` modules reviewed on `feature/forge-jira`.
