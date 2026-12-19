# AgentAudit --- MVP Technical Contract Freeze

**Version:** 1.1 (supersedes 1.0)\
**Date:** 19 December 2026\
**Status:** Consolidated contract for implementation\
**Approval note:** Person B's approval is reported by Person A. This
document records the agreed proposed contract; keep this version as the
shared implementation reference. If either developer identifies a
concrete blocker, amend the version before coding rather than silently
changing an interface.

------------------------------------------------------------------------

## 1. Product boundary

AgentAudit is a deterministic evidence-verification layer for AI-agent
work tracked in Jira.

It: 1. Reads a Jira issue and its acceptance criteria. 2. Reads Jira
remote links and relevant comments. 3. Retrieves linked GitHub
pull-request metadata, changed files and checks. 4. Applies
deterministic rules to each acceptance criterion and claim check. 5.
Returns one structured `AuditReport`. 6. Displays that report in the
Jira issue panel.

### MVP guarantees

-   The deterministic core is the only authority for statuses and the
    overall verdict.
-   An LLM/Rovo may explain a report, but must not assign or override
    verdicts.
-   Missing or inaccessible evidence is not proof of failure.
-   A linked PR, a merged PR, or a changed test file alone does not
    prove a requirement is correct.
-   CI must be evaluated against the PR's current head SHA.
-   The MVP is read-only: no Jira issue edits, transitions, comments,
    labels, or sample-data writes.
-   No Forge LLM or external AI API is used to determine verdicts.
-   Workflow validator and sample-data helper are out of MVP scope.

## 2. Architecture and ownership

``` text
Jira issue panel (existing Forge UI)
        |
        | invoke("runAudit")
        v
Existing issue-panel resolver (Person A)
        |
        | runAudit(issueKey, { jira, provider })
        v
Pure deterministic core (Person B)
        |                         |
        v                         v
Jira adapter (Person A)     GitHub adapter (Person B)
        |                         |
        +-----------+-------------+
                    v
                AuditReport
                    |
                    v
        Jira issue panel renders report
```

The panel sends no payload. The resolver reads the issue key from Forge
context (section 11), so the client cannot choose the issue to audit.

### File ownership

  -------------------------------------------------------------------------------------
  Area                                  Owner                   Notes
  ------------------------------------- ----------------------- -----------------------
  `manifest.yml`, Forge configuration   Person A                Preserve existing
                                                                scaffold

  `src/jira-issue-panel.js` and         Person A                Resolver integration
  `src/resolvers/jira-issue-panel.js`                           

  `src/adapters/jira.js`                Person A                Jira I/O and
                                                                normalization

  `src/core/`                           Person B                Pure deterministic
                                                                engine and ADF parser

  `src/adapters/github.js`              Person B                GitHub REST I/O and
                                                                normalization

  `src/frontend/`                       Person B                Report presentation
                                                                only

  `test/`, fixtures                     Person B                Node built-in test
                                                                runner

  Shared contract / README              Both                    Changes require
                                                                agreement

  `package.json` and lockfile           Person A coordinates    Any dependency change
                                                                must be agreed by both
  -------------------------------------------------------------------------------------

Existing Forge files are retained. The current global page remains
unchanged for MVP. The Jira issue panel is the primary audit interface.
No `src/index.js` is required merely to match an example directory tree.

### Core purity

`src/core/`: - Must not import Forge packages. - Must not perform
network or filesystem I/O. - Must not read environment variables. -
Receives all I/O through injected adapters. - Must return a structured
report even when one evidence source fails.

## 3. Public core interface

``` js
async function runAudit(issueKey, { jira, provider = null, now = () => new Date().toISOString() } = {}) {
  // Returns Promise<AuditReport>
}
```

-   `issueKey`: non-empty Jira issue key, e.g. `"PROJ-142"`.
-   `jira`: injected Jira adapter.
-   `provider`: injected GitHub evidence provider. The implementation is
    `github.js`; the dependency slot is named `provider` so another
    provider can be substituted later without changing the core
    signature. May be `null` or omitted; the audit then runs in Jira-only
    mode (section 8).
-   `now`: optional clock function. Tests use it to produce deterministic
    `generatedAt` values.
-   The function is asynchronous and returns an `AuditReport`.
-   It does not throw for ordinary upstream/API failures. Those are
    represented in `sourceErrors`.
-   Invalid caller input or a programming error may throw; do not
    disguise programmer errors as source outages.

### 3.1 Resolver response envelope

The Jira issue-panel resolver (not the core) wraps the result:

``` js
{
  ok: boolean,
  report: AuditReport | null,
  error: { code: string, message: string } | null
}
```

-   `ok: true` whenever a report was produced, including partial reports
    with `sourceErrors`.
-   `ok: false`, `report: null` only when the Jira issue itself could not
    be retrieved, meaning `jira.getIssue` failed. The resolver detects
    this by wrapping the Jira adapter and recording whether `getIssue`
    threw. The core still returns a partial report in that case, as
    section 8 requires.
-   For that case, `error.code` is `JIRA_ISSUE_UNAVAILABLE`. `error.message`
    is safe to show to users and contains no secrets or response bodies.

## 4. Adapter interfaces

### 4.1 Jira adapter

``` js
const jira = {
  async getIssue(issueKey),
  async getRemoteLinks(issueKey),
  async getComments(issueKey)
};
```

Normalized return shapes:

``` js
// getIssue
{
  key: "PROJ-142",
  url: "https://example.atlassian.net/browse/PROJ-142",
  summary: "Fix login errors",
  description: { /* original Jira ADF document, or null */ },
  status: {
    name: "Done",
    category: "done" // "todo" | "indeterminate" | "done" | "unknown"
  }
}

// getRemoteLinks
[
  {
    id: "10001",
    url: "https://github.com/acme/app/pull/3",
    title: "Fix login errors",
    relationship: "implements"
  }
]

// getComments
[
  {
    id: "comment-1",
    body: "Merged the fix; tests are passing.",
    createdAt: "2026-12-19T10:00:00.000Z",
    author: "Example User"
  }
]
```

Rules: - `description` preserves the ADF object so the pure core can
parse it. - `status.category` is normalized to the values above; if
unknown, use `"unknown"`. - Comments are returned oldest-to-newest or in
any order; the core sorts by `createdAt`. - Optional unavailable fields
are `null` or omitted consistently; do not invent values. - Jira adapter
throws failures in the format defined in section 4.3.

### 4.2 GitHub provider adapter

``` js
const provider = {
  parsePrUrl(url),
  async getPr(owner, repo, number),
  async getFiles(owner, repo, number),
  async getChecks(owner, repo, headSha)
};
```

Normalized return shapes:

``` js
// parsePrUrl
{ owner: "acme", repo: "app", number: 3, url: "https://github.com/acme/app/pull/3" }

// getPr
{
  owner: "acme",
  repo: "app",
  number: 3,
  url: "https://github.com/acme/app/pull/3",
  title: "PROJ-142: fix login errors",
  body: "Resolves PROJ-142",
  state: "merged", // "open" | "closed" | "merged" | "draft" | "unknown"
  merged: true,
  headSha: "abc123"
}

// getFiles
[
  { path: "src/auth.js", status: "modified" },
  { path: "test/auth.test.js", status: "added" }
]

// getChecks — only checks associated with the supplied headSha
{
  headSha: "abc123",
  conclusion: "success",
  status: "completed",
  checks: [
    {
      name: "unit-tests",
      status: "completed",
      conclusion: "success",
      headSha: "abc123",
      url: "https://github.com/acme/app/actions/runs/123"
    }
  ]
}
```

Rules: - `parsePrUrl` accepts supported GitHub pull-request URLs only.
Unsupported URLs produce `unsupported_url`. - `getChecks` is called with
the PR's current `headSha`; old-SHA checks must not be used to determine
the current result. - Normalize GitHub check outcomes to `success`,
`failed`, `pending`, `none`, or `inaccessible`. - `failed` includes
`failure`, `timed_out`, and `cancelled`. - `skipped` and `neutral`
checks do not count as successful or failed evidence. If no meaningful
checks remain, classify as `none`. - The adapter performs I/O and
normalization only. It does not assign requirement statuses. It throws
failures in the format defined in section 4.3.

### 4.3 Adapter error format

Adapters (Jira and GitHub) report a failed request by throwing an `Error`
with these properties:

-   `kind`: one of the six `SOURCE_ERROR_KIND` values (section 6.1).
-   `retryable`: boolean.
-   `message`: short, safe text. Never include tokens, authorization
    headers or response bodies.

The core converts each thrown error into a `sourceErrors` entry
`{ source, kind, message, retryable }`. If `kind` is missing or not a
permitted value, the core uses `upstream_error` with `retryable: false`.
Adapters never return error wrapper objects in place of data.

## 5. Acceptance-criteria extraction

The core owns a pure function such as:

``` js
extractCriteria(descriptionAdf)
```

Supported MVP format: - A heading containing `Acceptance Criteria`,
case-insensitive; `AC:` is an accepted alias. - Criteria are list items,
numbered-list items, or task/checkbox-list items following that
heading. - Continue until the next heading. - Preserve each criterion's
original text. - Nested list items remain associated with their parent
criterion. - Convert ADF nodes to plain text while preserving list
structure.

Not supported in MVP: - Acceptance criteria stored only in custom
fields. - Tables, attachments, linked Confluence pages, or prose-only
paragraphs as criteria. - Other undocumented locations.

If no supported criteria are found, return `overall: "NO_CRITERIA"` and
an empty `requirements` array. Record a recommendation explaining the
accepted format.

## 6. Enums and report schema

### 6.1 Enums

``` js
const OVERALL = ["VERIFIED", "INCOMPLETE", "FAILED", "NO_CRITERIA"];

const REQUIREMENT_STATUS = [
  "VERIFIED",
  "MISSING",
  "CONTRADICTED",
  "NEEDS_REVIEW"
];

const CRITERION_TYPE = [
  "ci_pass",
  "test_coverage",
  "delivery",
  "behavioural"
];

const EVIDENCE_KIND = [
  "pull_request",
  "ci_run",
  "jira_status",
  "jira_link",
  "jira_comment"
];

const SOURCE = ["jira", "github"];

const SOURCE_ERROR_KIND = [
  "not_found",
  "forbidden",
  "rate_limited",
  "upstream_error",
  "unreachable",
  "unsupported_url"
];
```

### 6.2 AuditReport

``` js
{
  auditVersion: "1.0",
  issueKey: "PROJ-142",
  issueUrl: "https://example.atlassian.net/browse/PROJ-142",
  generatedAt: "2026-12-19T12:00:00.000Z",
  overall: "INCOMPLETE",
  counts: {
    verified: 1,
    missing: 1,
    contradicted: 0,
    needsReview: 1
  },
  claimChecks: [],
  requirements: [],
  evidence: [],
  sourceErrors: [],
  recommendations: [],
  disclaimer: "This audit evaluates available evidence. It does not prove the absence of defects."
}
```

`generatedAt` is an ISO-8601 UTC timestamp. `counts` counts requirements
only, not claim checks. `requirements`, `claimChecks`, `evidence`,
`sourceErrors`, and `recommendations` are always arrays. Do not omit a
required top-level field.

### 6.3 Requirement

``` js
{
  id: "req-1",
  text: "Unit tests cover valid and invalid login",
  type: "test_coverage",
  status: "NEEDS_REVIEW",
  method: "deterministic",
  evidenceIds: ["ev-pr-1", "ev-ci-1"],
  explanation: "CI passed on the current PR head and a test file changed; this is supporting evidence, not proof of coverage."
}
```

-   `id`: stable within this report, e.g. `req-1`.
-   `text`: original criterion text.
-   `type`: one of the criterion types.
-   `status`: one of the requirement statuses.
-   `method`: `"deterministic"` for all core-generated statuses.
-   `evidenceIds`: IDs from the report's `evidence` array.
-   `explanation`: concise human-readable reason.

### 6.4 Evidence

``` js
{
  id: "ev-pr-1",
  kind: "pull_request",
  source: "github",
  url: "https://github.com/acme/app/pull/3",
  title: "PROJ-142: fix login errors",
  observedAt: "2026-12-19T10:00:00.000Z",
  details: {
    state: "merged",
    headSha: "abc123",
    changedPaths: ["src/auth.js", "test/auth.test.js"]
  }
}
```

-   `id`: stable within this report.
-   `kind`: one of `EVIDENCE_KIND`.
-   `source`: `jira` or `github`.
-   `url`: source URL/reference when available; use `null` when none
    exists.
-   `title`: short label; use `null` when unavailable.
-   `observedAt`: ISO timestamp when known; otherwise `null`.
-   `details`: normalized source-specific facts. Never put a computed
    verdict in evidence.

### 6.5 Claim check

Each of the six claim checks uses this exact shape:

``` js
{
  id: "C1",
  name: "pr_linked",
  status: "VERIFIED",
  evidenceIds: ["ev-pr-1"],
  explanation: "One supported GitHub pull request is linked to the Jira issue.",
  warning: null
}
```

`status` uses `REQUIREMENT_STATUS`. `warning` is a string or `null`.
Claim checks are diagnostic signals and are not included in `counts`.

## 7. Deterministic C1--C6 rules

  ----------------------------------------------------------------------------
  ID                      Name                    Rule and status
  ----------------------- ----------------------- ----------------------------
  C1                      `pr_linked`             At least one supported
                                                  GitHub PR remote link:
                                                  `VERIFIED`. No supported PR
                                                  link: `MISSING`.

  C2                      `issue_reference`       A linked PR title, branch,
                                                  or body references the Jira
                                                  issue key: `VERIFIED`.
                                                  Otherwise: `NEEDS_REVIEW`.

  C3                      `pr_merged`             A linked PR is merged:
                                                  `VERIFIED`. An open, draft,
                                                  or closed-unmerged PR:
                                                  `MISSING`. If Jira status
                                                  category is `done` while PR
                                                  is not merged, add warning
                                                  `JIRA_DONE_PR_NOT_MERGED`;
                                                  do not make this alone a
                                                  contradiction.

  C4                      `ci_current_head`       Evaluate checks on current
                                                  PR head SHA only. Success:
                                                  `VERIFIED`; failed:
                                                  `CONTRADICTED`; pending,
                                                  none, or inaccessible:
                                                  `MISSING`, with reason in
                                                  explanation.

  C5                      `test_file_changed`     A changed path matching a
                                                  test/spec convention (path
                                                  segment or filename
                                                  containing `test`, `spec`,
                                                  or `__tests__`,
                                                  case-insensitive):
                                                  `VERIFIED`. No matching
                                                  path: `MISSING`. This is
                                                  supporting evidence only and
                                                  never proves test coverage.

  C6                      `completion_claim`      Latest relevant Jira comment
                                                  containing completion
                                                  language is recorded as an
                                                  informational claim. If no
                                                  relevant claim: `MISSING`. A
                                                  claim never proves
                                                  completion and does not
                                                  independently verify a
                                                  requirement.
  ----------------------------------------------------------------------------

### C6 matching and ordering

-   Relevant completion language includes statements that work was
    merged, shipped, deployed, released, or that tests were
    added/passing.
-   Sort comments by `createdAt`; select the latest relevant comment.
-   If timestamps tie, use lexicographically greater comment ID as
    deterministic tie-breaker.
-   Store the selected comment as `jira_comment` evidence and include
    its text in `details` (truncate only at a documented safe length).
-   C6 is informational. Its only status-affecting use is identifying an
    explicit merged/shipped claim for delivery contradiction logic.
-   Do not infer a completion claim from Jira status alone.

### Delivery contradiction rule

An unmerged PR is not automatically a contradiction. It becomes
`CONTRADICTED` for a `delivery` requirement only when an explicit
completion claim says it was merged/shipped/deployed/released, or the
criterion explicitly requires completed delivery and the available
evidence directly disproves that claim. A Jira `Done` status alone is
only a warning.

## 8. Source errors and partial reports

Exact source error shape:

``` js
{
  source: "github", // "jira" | "github"
  kind: "rate_limited",
  message: "GitHub API rate limit exceeded.",
  retryable: true
}
```

-   `kind` is one of the six `SOURCE_ERROR_KIND` values.
-   `retryable` is a boolean.
-   Never include secrets, access tokens, or authorization headers in
    `message`.
-   API errors never directly produce `CONTRADICTED`.
-   If no provider is configured (`provider` is `null` or omitted), the
    audit runs in Jira-only mode:
    -   C1, C3, C4 and C5 are `MISSING`; C2 is `NEEDS_REVIEW`. C6 is still
        evaluated from Jira comments.
    -   `ci_pass`, `test_coverage` and `delivery` requirements are
        `MISSING`; `behavioural` requirements are `NEEDS_REVIEW`.
    -   If the issue has a GitHub pull-request remote link, add a
        `sourceErrors` entry `{ source: "github", kind: "unreachable",
        message: "GitHub provider is not configured.", retryable: false }`.
-   If GitHub is configured but a call fails, preserve the Jira-derived
    report, mark the affected checks and requirements `MISSING` (never
    `CONTRADICTED`), and add a `sourceErrors` entry.
-   If Jira issue retrieval fails, return a structured partial report
    with the requested `issueKey`, `issueUrl: null` if unknown, empty
    arrays where data is unavailable, and the Jira source error. Do not
    invent issue data.
-   A missing source is not evidence that a criterion is false.

## 9. Criterion classification and requirement evaluation

Classify each extracted criterion using this precedence: 1. `ci_pass` 2.
`test_coverage` 3. `delivery` 4. `behavioural` (default)

Keyword hints: - `ci_pass`: `ci`, `build`, `pipeline`, `tests pass`,
`passing`, `green`. - `test_coverage`: `test`, `spec`, `coverage`,
`unit`, `e2e`. - `delivery`: `merge`, `merged`, `deploy`, `release`,
`ship`. - Otherwise `behavioural`.

Evaluation rules:

### `ci_pass`

-   Current-head CI success: `VERIFIED`.
-   Current-head CI failed: `CONTRADICTED`.
-   Pending, no checks, or inaccessible: `MISSING`.

### `test_coverage`

-   Never return `VERIFIED` based solely on file names or CI.
-   Current-head CI failed: `CONTRADICTED`.
-   CI pending, absent, or inaccessible: `MISSING`.
-   CI success plus at least one changed test/spec path: `NEEDS_REVIEW`.
-   Explain that actual test coverage/content requires human review.

### `delivery`

-   Merged PR with relevant issue reference: `VERIFIED`.
-   Unmerged PR without an explicit completion claim: `MISSING`.
-   Unmerged PR plus explicit merged/shipped/deployed/released
    completion claim: `CONTRADICTED`.
-   No accessible PR evidence: `MISSING`.
-   Jira Done status alone does not establish delivery.

### `behavioural`

-   Always `NEEDS_REVIEW`.
-   Show relevant PR title, changed paths, and CI result as supporting
    context.
-   Do not auto-verify behavioural correctness.
-   Any optional Rovo interpretation must be labelled
    `AI-interpreted, not verified` and kept separate from status fields.

## 10. Overall aggregation

Apply the following precedence:

1.  If no supported acceptance criteria are extracted: `NO_CRITERIA`.
2.  Else if any requirement is `CONTRADICTED`, or any claim check is
    `CONTRADICTED`: `FAILED`.
3.  Else if any requirement is `MISSING` or `NEEDS_REVIEW`:
    `INCOMPLETE`.
4.  Else if every requirement is `VERIFIED`: `VERIFIED`.
5.  Otherwise: `INCOMPLETE`.

This means: - `NO_CRITERIA` takes precedence because there is no
requirement set to evaluate. - A contradictory current-head CI result
can make the overall audit `FAILED`, even if other requirements are
verified. - A contradictory claim check can make the overall audit
`FAILED`. - `MISSING` is never treated as `CONTRADICTED`. - `VERIFIED`
requires every extracted requirement to be verified and no
contradiction.

Counts are computed from `requirements` only: - `verified`: number with
`VERIFIED`. - `missing`: number with `MISSING`. - `contradicted`: number
with `CONTRADICTED`. - `needsReview`: number with `NEEDS_REVIEW`.

For `NO_CRITERIA`, all four counts are zero.

## 11. Frontend contract

The issue-panel frontend: - Invokes the resolver without a payload. The
resolver obtains the issue key from Forge context. - Receives an `AuditReport`. - Renders `overall`, counts,
requirements, claim checks, evidence, source errors and
recommendations. - Must not recalculate statuses, counts, or overall
aggregation. - Must clearly distinguish `MISSING`, `NEEDS_REVIEW`, and
`CONTRADICTED`. - Must show source errors and make clear that
unavailable evidence is not a failure. - Must not claim the audit proves
the absence of defects.

The resolver obtains the current issue key from Forge context; do not
hardcode an issue key in the frontend.

## 12. Testing contract

Use Node's built-in test runner (`node:test` and `node:assert/strict`).
Do not add Vitest to the agreed MVP test stack.

Required tests: 1. No supported acceptance criteria → `NO_CRITERIA`. 2.
All requirements verified → `VERIFIED`. 3. Missing GitHub evidence →
structured partial report and `INCOMPLETE` where criteria are affected.
4. Current-head CI failure → `CONTRADICTED` and `FAILED`. 5. Old-SHA CI
success must not override current-head failure/pending. 6. Behavioural
requirement → `NEEDS_REVIEW`. 7. Test-coverage requirement never becomes
`VERIFIED` from file presence alone. 8. API errors map to
`sourceErrors`, not contradictions. 9. Mixed requirement statuses
aggregate correctly. 10. C3 Jira Done + unmerged PR creates warning, not
contradiction by itself. 11. Explicit merged/shipped claim + unmerged PR
triggers delivery contradiction. 12. C6 latest relevant comment
selection is deterministic, including timestamp ties. 13. Report counts
include requirements only, not claim checks. 14. Frontend displays
supplied statuses without recalculating them.

## 13. Complete illustrative report

``` json
{
  "auditVersion": "1.0",
  "issueKey": "PROJ-142",
  "issueUrl": "https://example.atlassian.net/browse/PROJ-142",
  "generatedAt": "2026-12-19T12:00:00.000Z",
  "overall": "INCOMPLETE",
  "counts": {
    "verified": 1,
    "missing": 0,
    "contradicted": 0,
    "needsReview": 2
  },
  "claimChecks": [
    {
      "id": "C1",
      "name": "pr_linked",
      "status": "VERIFIED",
      "evidenceIds": ["ev-pr-1"],
      "explanation": "A supported GitHub pull request is linked.",
      "warning": null
    },
    {
      "id": "C2",
      "name": "issue_reference",
      "status": "VERIFIED",
      "evidenceIds": ["ev-pr-1"],
      "explanation": "The PR title references PROJ-142.",
      "warning": null
    },
    {
      "id": "C3",
      "name": "pr_merged",
      "status": "VERIFIED",
      "evidenceIds": ["ev-pr-1"],
      "explanation": "The linked pull request is merged.",
      "warning": null
    },
    {
      "id": "C4",
      "name": "ci_current_head",
      "status": "VERIFIED",
      "evidenceIds": ["ev-ci-1"],
      "explanation": "Checks succeeded on the current PR head SHA abc123.",
      "warning": null
    },
    {
      "id": "C5",
      "name": "test_file_changed",
      "status": "VERIFIED",
      "evidenceIds": ["ev-pr-1"],
      "explanation": "A test file changed; this is a supporting signal only.",
      "warning": null
    },
    {
      "id": "C6",
      "name": "completion_claim",
      "status": "MISSING",
      "evidenceIds": [],
      "explanation": "No relevant completion claim was found in Jira comments.",
      "warning": null
    }
  ],
  "requirements": [
    {
      "id": "req-1",
      "text": "CI pipeline passes",
      "type": "ci_pass",
      "status": "VERIFIED",
      "method": "deterministic",
      "evidenceIds": ["ev-ci-1"],
      "explanation": "CI succeeded on the current PR head SHA abc123."
    },
    {
      "id": "req-2",
      "text": "Unit tests cover valid and invalid login",
      "type": "test_coverage",
      "status": "NEEDS_REVIEW",
      "method": "deterministic",
      "evidenceIds": ["ev-pr-1", "ev-ci-1"],
      "explanation": "CI passed and a test file changed, but actual coverage requires human review."
    },
    {
      "id": "req-3",
      "text": "Login behavior handles invalid credentials correctly",
      "type": "behavioural",
      "status": "NEEDS_REVIEW",
      "method": "deterministic",
      "evidenceIds": ["ev-pr-1"],
      "explanation": "The PR and changed paths provide context, but behavioral correctness requires human review."
    }
  ],
  "evidence": [
    {
      "id": "ev-pr-1",
      "kind": "pull_request",
      "source": "github",
      "url": "https://github.com/acme/app/pull/3",
      "title": "PROJ-142: fix login errors",
      "observedAt": "2026-12-19T10:00:00.000Z",
      "details": {
        "state": "merged",
        "headSha": "abc123",
        "changedPaths": ["src/auth.js", "test/auth.test.js"]
      }
    },
    {
      "id": "ev-ci-1",
      "kind": "ci_run",
      "source": "github",
      "url": "https://github.com/acme/app/actions/runs/123",
      "title": "unit-tests",
      "observedAt": "2026-12-19T10:05:00.000Z",
      "details": {
        "headSha": "abc123",
        "status": "completed",
        "conclusion": "success"
      }
    }
  ],
  "sourceErrors": [],
  "recommendations": [
    "Have a reviewer inspect whether the tests cover both valid and invalid login cases.",
    "Have a reviewer verify the invalid-credentials behavior against the acceptance criterion."
  ],
  "disclaimer": "This audit evaluates available evidence. It does not prove the absence of defects."
}
```

## 14. Dependency and repository housekeeping

-   Keep the existing Forge runtime and scaffold unless a tested
    compatibility issue requires a change.
-   The repository currently has Vitest in `devDependencies` because it
    was installed during setup. Remove it and regenerate the lockfile
    only after both developers accept `node:test` as the test runner.
-   Do not run `npm audit fix --force`.
-   Do not approve unrelated install scripts without establishing they
    are needed.
-   Keep `feature/forge-jira` as Person A's branch. Create
    `feature/core-engine` for Person B from the agreed base branch.
-   Do not edit the duplicate nested `Atlassian/AgentAudit/AgentAudit`
    folder; the canonical repository is `Atlassian/AiAudit`.

## 15. Freeze rule

This document is the shared MVP contract. Both developers implement
against these names, fields, enums and rules. Any change to: -
`runAudit` signature, - adapter method names or normalized return
shapes, - report/evidence/requirement/claim-check schema, - status or
aggregation rules, - read/write permissions, - ownership boundaries,

must be agreed by both developers and recorded in a versioned contract
update before implementation depends on it.

## Change log

-   **v1.1:** section 3 signature (`provider` optional, `now` added);
    section 3.1 resolver envelope; section 4.1 and 4.2 error references;
    new section 4.3 adapter error format; section 8 Jira-only rule and
    narrowed GitHub-failure rule; section 2 and section 11 invocation aligned
    to a no-payload `invoke("runAudit")`. No other sections changed. The report
    `auditVersion` stays `"1.0"`.

**End of AgentAudit MVP Technical Contract v1.1**
