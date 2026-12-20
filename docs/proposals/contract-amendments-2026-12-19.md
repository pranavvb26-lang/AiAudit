# AgentAudit Contract Amendments Proposal (2026-12-19)

**Status:** PROPOSED, awaiting Person A approval  
**Base contract:** `CONTRACT.md` Version 1.0  
**Proposed by:** Person B (`feature/core-engine`)

> Note: This document is a draft proposal only. `CONTRACT.md` has not been modified.

---

## Amendment 1: `runAudit` Signature

- **Status:** PROPOSED, awaiting Person A approval
- **Current (`CONTRACT.md` §3):**
  ```js
  runAudit(issueKey, { jira, provider })
  ```
- **Proposed:**
  ```js
  runAudit(issueKey, { jira, provider = null, now = () => new Date().toISOString() } = {})
  ```
- **Reason:** `provider` may be absent (Jira-only mode), and `now` allows deterministic timestamps in unit tests.

---

## Amendment 2: Resolver Response Envelope

- **Status:** PROPOSED, awaiting Person A approval
- **Proposed:**
  ```js
  {
    ok: boolean,
    report: AuditReport | null,
    error: { code: string, message: string } | null
  }
  ```
- **Semantics:**
  - `ok` is `true` for any produced report, including partial reports.
  - `ok` is `false` only when no report could be produced.

---

## Open Decisions (PROPOSED, awaiting Person A approval)

### D1 — Missing-Provider Behaviour
- **Status:** PROPOSED, awaiting Person A approval
- When no `provider` is supplied (`provider = null`):
  - Claim checks: `C1` → `MISSING`; `C3`, `C4`, `C5` → `MISSING` (with `C2` → `NEEDS_REVIEW` and `C6` evaluated from Jira comments).
  - Requirements: `ci_pass`, `test_coverage`, `delivery` → `MISSING`; `behavioural` → `NEEDS_REVIEW`.

### D2 — Adapter Error Format
- **Status:** PROPOSED, awaiting Person A approval
- Adapters (`jira` and `provider`) throw errors carrying:
  - `kind` (one of `CONTRACT.md` §6.1 `SOURCE_ERROR_KIND`)
  - `retryable` (`boolean`)
  - `message` (`string`, never containing secrets, access tokens, or authorization headers)
