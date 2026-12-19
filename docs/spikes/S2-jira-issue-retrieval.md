# S2 - Jira Issue Data Retrieval

- **Status:** PASS (deployment, `read:jira-work` upgrade, invalid-key rejection, `MOBL-57` empty-issue retrieval, `MOBL-58` live retrieval with ADF/remote-link/comment, and `MOBL-99999` `not_found` test all PASS; restricted-issue test pending only if a restricted project is available)
- **Date:** 19 December 2026
- **Environment:** development (`one-atlas-fvcb.atlassian.net`, Forge app version `3.0.0`, installation ID `2d19acd0-6dbd-4ad4-901e-4f500fbacf80`)
- **Owner:** Person A (Forge integration, manifest, Jira adapter, resolver)
- **Contract reference:** `CONTRACT.md` v1.0, sections 4.1, 6.1, 8, and 11

## Objective

Implement a strictly read-only Jira issue retrieval path conforming to `CONTRACT.md` v1.0 using `@forge/api` (`api.asUser().requestJira(...)`), isolated in a dedicated Jira adapter and integrated through the existing Jira issue-panel resolver without modifying S1, Person B-owned files, or the existing scaffold UI.

## Architecture

```text
Jira issue panel resolver (src/resolvers/jira-issue-panel.js)
  -> getJiraIssueData (src/resolvers/jira-issue-data.js)
       reads req.context.extension.issue.key
       validates/normalizes issue key
       -> createJiraAdapter() (src/adapters/jira.js)
            -> api.asUser().requestJira(route`...`, { method: 'GET', ... })
                 1. GET /rest/api/3/issue/{issueKey}?fields=summary,description,status
                 2. GET /rest/api/3/issue/{issueKey}/remotelink
                 3. GET /rest/api/3/issue/{issueKey}/comment?orderBy=created&maxResults=100
```

- `src/resolvers/jira-issue-panel.js` retains the scaffold `getText` resolver unchanged and registers `getJiraIssueData`.
- `src/resolvers/jira-issue-data.js` holds the testable `createGetJiraIssueDataHandler({ jira })` factory so unit tests run directly under native Node.js ESM without loading `@forge/resolver`'s CommonJS default export.
- S1 (`src/actions/rovo-spike.js`, `agentaudit-rovo-spike`, `agentaudit-spike-tester`, and `docs/spikes/S1-rovo-action-roundtrip.md`) remains completely untouched and frozen.

## Jira REST endpoints

| Adapter method | Method | Endpoint | Purpose |
| --- | --- | --- | --- |
| `getIssue(issueKey)` | `GET` | `/rest/api/3/issue/{issueKey}?fields=summary,description,status` | Core metadata and raw ADF description |
| `getRemoteLinks(issueKey)` | `GET` | `/rest/api/3/issue/{issueKey}/remotelink` | Remote issue links (e.g., linked GitHub PRs) |
| `getComments(issueKey)` | `GET` | `/rest/api/3/issue/{issueKey}/comment?orderBy=created&maxResults=100` | Issue comments ordered by creation timestamp (MVP single-page cap of 100) |

## Forge API method

- Calls `api.asUser().requestJira(route\`...\`, { method: 'GET', headers: { Accept: 'application/json' } })` from `@forge/api`.
- Uses `asUser()` so Jira enforces the authenticated user's project and issue permissions.
- Uses Forge's `route` tagged template literal for safe path interpolation.

## Required dependencies and scopes

- **Dependency added:** `@forge/api` (required for backend `requestJira` and `route`).
  - No test dependencies were added (`node:test` and `node:assert/strict` are used per `CONTRACT.md` section 12).
  - `npm audit fix --force` was not run, and no install scripts were approved.
- **Scope added in `manifest.yml`:**
  - `permissions.scopes`: `read:jira-work`
  - Justification: Single minimal classic read-only scope covering issue retrieval, remote links, and comments. No write scopes and no external fetch egress permissions were added.

## Data mapping (`CONTRACT.md` section 4.1)

### `getIssue(issueKey)`

| Output field | Jira REST v3 source | Normalization |
| --- | --- | --- |
| `key` | `data.key` | String |
| `url` | `data.self` origin + `/browse/{key}` | `http:`/`https:` origin only; `null` if unavailable/invalid |
| `summary` | `fields.summary` | String or `null` |
| `description` | `fields.description` | Preserved raw ADF object or `null` |
| `status.name` | `fields.status.name` | String or `null` |
| `status.category` | `fields.status.statusCategory.key` | `new`/`todo`/`to do` -> `todo`, `indeterminate`/`in progress`/`in_progress` -> `indeterminate`, `done` -> `done`, otherwise `unknown` |

### `getRemoteLinks(issueKey)`

Maps each link object to `{ id, url, title, relationship }`:

- `id`: stringified `link.id` or `null`
- `url`: `link.object.url` or `null`
- `title`: `link.object.title` or `null`
- `relationship`: `link.relationship` or `null`

### `getComments(issueKey)`

Maps each comment object to `{ id, body, createdAt, author }`:

- `id`: stringified `comment.id` or `null`
- `body`: plain text extracted from Jira v3 ADF `comment.body` (string passthrough if already text)
- `createdAt`: `comment.created` or `null`
- `author`: `comment.author.displayName` or `null` (`accountId` and `emailAddress` are omitted)

## Error handling

- **Input validation (`InvalidIssueKeyError`):** Rejects missing, non-string, overlong (>64 chars), or malformed keys (must match `/^[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*$/`; trimmed and uppercased). Never disguised as an upstream Jira outage.
- **Upstream errors (`JiraAdapterError` -> `CONTRACT.md` section 8 `{ source, kind, message, retryable }`):**
  - HTTP `404` -> `not_found`, `retryable: false`
  - HTTP `401`/`403` -> `forbidden`, `retryable: false`
  - HTTP `429` -> `rate_limited`, `retryable: true`
  - HTTP `5xx` -> `upstream_error`, `retryable: true`
  - Other non-2xx / invalid JSON / unexpected response shape -> `upstream_error`, `retryable: false`
  - Network/thrown request failure -> `unreachable`, `retryable: true`
- **Partial retrieval in resolver:** If `getIssue` succeeds but `getRemoteLinks` or `getComments` fails, `issue` is preserved, the failed collection is `[]`, `partial: true`, `ok: false`, and the failure is recorded in `sourceErrors`.
- **Issue retrieval failure in resolver:** Returns `ok: false`, `partial: false`, `issue: null`, `remoteLinks: []`, `comments: []`, and `sourceErrors: [...]`. No data is fabricated.

## Security and read-only guarantees

- Strictly HTTP `GET` requests against read-only Jira REST API v3 endpoints.
- Uses `api.asUser()`, never `asApp()`.
- Requests only `summary`, `description`, and `status` fields on `getIssue`.
- Does not log raw request payloads, auth headers, tokens, or user account IDs.
- Error messages are synthesized from static templates and HTTP status codes only — raw Jira error bodies and thrown error messages are never echoed.
- Never modifies, transitions, comments on, or labels Jira issues.
- Returns `notice: "Jira retrieval only. No audit verdict was calculated."` and never returns an `overall` audit verdict or requirement statuses.

## Tests and results

### Mocked unit tests (executed locally)

Command:

```powershell
node --test test/jira-adapter.test.mjs
```

Result: **12 passed, 0 failed** (`node:test` + `node:assert/strict`, Node v24.22.1).

Covered scenarios:

1. Valid issue-key acceptance and uppercase normalization.
2. Rejection of missing/malformed issue keys (empty, whitespace, non-string, path traversal, query injection, zero number, overlong).
3. `getIssue` field mapping, raw ADF preservation, `GET` method, and minimal `?fields=summary,description,status` query.
4. `statusCategory` normalization (`new` -> `todo`, `indeterminate`, `done`, unknown/null -> `unknown`).
5. `getRemoteLinks` mapping and `GET` method verification.
6. `getComments` ADF-to-plain-text normalization and omission of `accountId`/`emailAddress`.
7. HTTP error mapping (`404`, `401`, `403`, `429`, `500`, `503`, `400`) without leaking secret values from response bodies.
8. Network failure mapping to retryable `unreachable` source error without leaking thrown authorization strings.
9. Resolver rejection of malformed context issue keys with zero API calls.
10. Resolver full-success response with no audit verdict fields.
11. Resolver partial response when `getRemoteLinks` fails with `forbidden`.
12. Resolver failure response with `issue: null` when `getIssue` fails with `not_found`.

### Live Jira integration tests (executed on `one-atlas-fvcb.atlassian.net`, version `3.0.0`)

Deployment and scope-upgrade confirmation:

- Deployed `AgentAudit` version `3.0.0` to `development` with `forge deploy --non-interactive -e development --approve MAJOR_VERSION_RULE`.
- Upgraded installation `2d19acd0-6dbd-4ad4-901e-4f500fbacf80` on `one-atlas-fvcb.atlassian.net` with `read:jira-work` (`Up-to-date`, Version `3`).
- Executed via the temporary Option B Rovo agent `AgentAudit S2 Tester` (`agentaudit-s2-tester`) -> action `agentaudit-s2-jira-test` -> `src/actions/s2-jira-retrieval-spike.js` -> `createGetJiraIssueDataHandler()` -> `createJiraAdapter()` -> `api.asUser().requestJira(...)`.

Verbatim sanitized Forge runtime logs (`forge logs -e development --since 2h -n 100`):

```text
INFO    2026-12-19T13:26:44.554Z 06e352f0-0780-4f57-9e33-ca926a902707 [agentaudit-s2-jira-spike] {"ok":false,"partial":false,"requestedIssueKeyValid":false,"returnedIssuePresent":false,"returnedIssueKey":null,"hasSummary":false,"statusCategory":null,"hasDescription":false,"descriptionFormat":"none","remoteLinkCount":0,"commentCount":0,"validationErrorCode":"INVALID_ISSUE_KEY","sourceErrors":[]}
INFO    2026-12-19T13:40:19.134Z b85abf41-b8a0-4fab-a887-d193695f4eb1 [agentaudit-s2-jira-spike] {"ok":true,"partial":false,"requestedIssueKeyValid":true,"returnedIssuePresent":true,"returnedIssueKey":"MOBL-57","hasSummary":true,"statusCategory":"todo","hasDescription":false,"descriptionFormat":"none","remoteLinkCount":0,"commentCount":0,"validationErrorCode":null,"sourceErrors":[]}
INFO    2026-12-19T13:54:50.979Z 41888ec9-7e88-4325-af5e-bc95ba8c2742 [agentaudit-s2-jira-spike] {"ok":true,"partial":false,"requestedIssueKeyValid":true,"returnedIssuePresent":true,"returnedIssueKey":"MOBL-58","hasSummary":true,"statusCategory":"todo","hasDescription":true,"descriptionFormat":"adf","remoteLinkCount":1,"commentCount":1,"validationErrorCode":null,"sourceErrors":[]}
INFO    2026-12-19T13:55:04.674Z f42af1b8-632c-4fad-bae5-ba6c4536161d [agentaudit-s2-jira-spike] {"ok":false,"partial":false,"requestedIssueKeyValid":true,"returnedIssuePresent":false,"returnedIssueKey":null,"hasSummary":false,"statusCategory":null,"hasDescription":false,"descriptionFormat":"none","remoteLinkCount":0,"commentCount":0,"validationErrorCode":null,"sourceErrors":[{"source":"jira","kind":"not_found","retryable":false}]}
```

Live test matrix:

| Scenario | Result | Evidence |
| --- | --- | --- |
| Deployment (`3.0.0`, `development`) | PASS | `forge deploy` exited `0` (`MAJOR_VERSION_RULE` acknowledged) |
| Installation upgrade (`read:jira-work`) | PASS | `forge install --upgrade` exited `0`; `forge install list` shows `Version: 3`, `Up-to-date` |
| Malformed/invalid issue key | PASS | Log `06e352f0-0780-4f57-9e33-ca926a902707`: `validationErrorCode: "INVALID_ISSUE_KEY"`, `sourceErrors: []` |
| Real Jira issue retrieval (`MOBL-57`, empty fields) | PASS | Log `b85abf41-b8a0-4fab-a887-d193695f4eb1`: `ok: true`, `partial: false`, `returnedIssueKey: "MOBL-57"`, `hasSummary: true`, `statusCategory: "todo"`, `hasDescription: false`, `descriptionFormat: "none"`, `remoteLinkCount: 0`, `commentCount: 0` |
| Live positive test (`MOBL-58`, ADF + PR link + comment) | PASS | Rovo timestamp `2026-12-19T13:54:50.879Z`; Forge log `41888ec9-7e88-4325-af5e-bc95ba8c2742` at `2026-12-19T13:54:50.979Z`: `ok: true`, `partial: false`, `returnedIssueKey: "MOBL-58"`, `hasSummary: true`, `statusCategory: "todo"`, `hasDescription: true`, `descriptionFormat: "adf"`, `remoteLinkCount: 1`, `commentCount: 1`, `sourceErrors: []` |
| Live comment metadata (`MOBL-58`) | PASS | Rovo returned `commentCount: 1`, comment ID `84900`, author `Pranav Bhardwaj`, `hasBody: true` (matches `twg jira workitem get MOBL-58`) |
| Live remote link metadata (`MOBL-58`) | PASS | Rovo returned `remoteLinkCount: 1`, title `chore: add initial Forge app scaffold`, relationship `implements` |
| Stored remote-link literal URL (`MOBL-58`, link `10133`) | CONFIRMED (Jira/TWG read) | `twg context jira workitem MOBL-58 -o json` returned literal `url: "https://github.com/pranavvb26-lang/AiAudit/pull/1"` for `JiraCustomRemoteIssueLink` `10133`; Forge log intentionally omits URLs, and Rovo Chat rendered the link URL as the PR title instead of raw text (see note below) |
| Live nonexistent issue (`MOBL-99999`) | PASS | Timestamp `2026-12-19T13:55:04.674Z`, log `f42af1b8-632c-4fad-bae5-ba6c4536161d`: `ok: false`, `partial: false`, `sourceErrors: [{ source: "jira", kind: "not_found", retryable: false }]` |
| Live sanitized runtime logging | PASS | Zero descriptions, comment bodies, summaries, URLs, emails, tokens, headers, or account IDs in `[agentaudit-s2-jira-spike]` logs |
| Restricted issue (`forbidden` / `not_found`) | PENDING | Not yet executed against live Jira (depends on site having a restricted issue) |

### Remote-link URL confirmation note (`MOBL-58`)

- **Fixture created for verification:** Single disposable issue `MOBL-58` (`https://one-atlas-fvcb.atlassian.net/browse/MOBL-58`) created in project `MOBL` with summary `[AgentAudit S2 Test] Verify remote-link, ADF, and comment retrieval`, ADF description (`Acceptance Criteria` H2 heading + two bullet items), remote link `10133` (`implements`), and comment `84900`.
- **Rovo Chat display:** Rovo Chat confirmed `remoteLinkCount: 1`, title `chore: add initial Forge app scaffold`, and relationship `implements`, but rendered the URL as the GitHub PR title rather than printing the literal URL string.
- **Forge sanitized log:** By design, `[agentaudit-s2-jira-spike]` logs `remoteLinkCount: 1` and intentionally omits external URLs.
- **Independent read-only confirmation:** `twg context jira workitem MOBL-58 -o json` directly confirmed that the single remote link on `MOBL-58` (`ari:cloud:jira:20592d99-ffa9-4b35-b28c-433c2e324809:issue-remote-link/activation/92652b4d-c473-4454-92c9-46a03af37622/66400/10133`, type `JiraCustomRemoteIssueLink`) has exact literal `url: "https://github.com/pranavvb26-lang/AiAudit/pull/1"` and `name: "chore: add initial Forge app scaffold"`.
- **Distinction:** While the raw URL string emitted by the Forge adapter was not logged verbatim (by privacy design) or shown as plain text by Rovo Chat, the Jira/TWG read-only lookup proves the single remote link counted by `remoteLinkCount: 1` points to `https://github.com/pranavvb26-lang/AiAudit/pull/1`.

### Connected GitHub PR reference (read-only lookup)

Confirmed via `GET https://api.github.com/repos/pranavvb26-lang/AiAudit/pulls?state=all&per_page=20`:

- **PR #1:** `https://github.com/pranavvb26-lang/AiAudit/pull/1`
- **Title:** `chore: add initial Forge app scaffold`
- **State:** `closed` (merged at `2026-12-19T10:24:24Z`, head branch `feature/forge-jira`)

## Known limitations

- **Raw literal URL in adapter output not captured verbatim:** Verified `remoteLinkCount: 1`, title, and relationship via Rovo Chat + Forge runtime log, and verified the exact stored Jira remote link URL via `twg context jira workitem MOBL-58 -o json`. Direct verbatim capture from `getJiraIssueData` in the Forge issue panel will occur when Person B wires the UI.
- **Restricted-issue live test pending:** Nonexistent-issue (`MOBL-99999` -> `not_found`) is now verified live; a restricted-project (`forbidden`/`not_found`) test remains pending if a restricted issue is available on the site.
- **Browser inspection note:** Chrome remote debugging (`DevToolsActivePort`) was unavailable; `twg` OAuth was used to create and inspect `MOBL-58`.
- **Comments pagination:** `getComments` fetches up to 100 comments ordered by creation time (`maxResults=100`). Issues with more than 100 comments will need pagination in a later iteration.
- **No frontend UI wiring yet:** The existing scaffold issue panel (`src/frontend/main-ui-kit/jira-issue-panel.jsx`, owned by Person B) still calls `getText` and does not yet invoke `getJiraIssueData`.
- **Node ESM warning:** Node prints `MODULE_TYPELESS_PACKAGE_JSON` when importing `src/adapters/jira.js` because `package.json` does not set `"type": "module"`. Left unchanged pending agreement with Person B.
- **Temporary S2 Rovo spike:** `src/actions/s2-jira-retrieval-spike.js`, `s2-jira-test-handler`, `agentaudit-s2-jira-test`, and `agentaudit-s2-tester` are temporary verification scaffolding to be removed once frontend/core integration takes over.
- **Disposable test issue:** `MOBL-58` remains on `one-atlas-fvcb.atlassian.net` for inspection and can be deleted once no longer needed.
- **Not wired into `runAudit`:** `src/core/` is not yet present on `feature/forge-jira`. S2 does not perform any GitHub calls, acceptance-criteria extraction, or audit evaluation.
