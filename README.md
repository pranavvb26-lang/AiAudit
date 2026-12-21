# AgentAudit

AgentAudit is a Jira and GitHub acceptance-criteria audit for Atlassian Forge. It checks whether a Jira issue's acceptance criteria are supported by evidence from its linked GitHub pull request, and reports each criterion as VERIFIED, MISSING, CONTRADICTED or NEEDS_REVIEW.

It is read-only. It never writes to Jira or GitHub. Unavailable evidence is reported as MISSING, not as a failure.

## What it audits

Acceptance criteria are read from the issue description, under an "Acceptance Criteria" heading or an "AC:" paragraph, from bullet, numbered or checkbox lists.

Evidence comes from:
- Jira: issue status, remote links and comments.
- GitHub (optional): the linked pull request, its state, changed files and check runs on the current head commit.

The overall result is one of VERIFIED, INCOMPLETE, FAILED or NO_CRITERIA.

## Using it

1. Open a Jira issue with acceptance criteria.
2. Open the AgentAudit panel, and click Run Audit.
3. Or ask the AgentAudit agent (agentaudit-agent) in Rovo chat, and give it the Jira issue key explicitly. It runs the audit action, audit-work-item, which uses the same core.

Both use the same deterministic core, so they return the same verdicts for the same issue.

## Installation

Requirements: Node.js 20 or later, and the Forge CLI, logged in with `forge login`.

```bash
npm ci
forge lint
forge deploy -e development
```

Run `forge install --upgrade` only if Forge reports that the installation needs an upgrade, or the deployment changes permissions or scopes.

For GitHub evidence, create a fine-grained personal access token scoped to the agentaudit-demo repository, with these read-only permissions: Metadata, Pull requests, and Checks. Store it as an encrypted variable in the development environment, and never commit it:

```bash
forge variables set --encrypt -e development GITHUB_TOKEN
```

Without the token, the audit runs in Jira-only mode.

## Testing

```bash
node --test
```

The suite covers criteria extraction, classification, the deterministic rules, aggregation, the report schema, the GitHub adapter and the end-to-end scenarios.

## Demo scenarios

Three verified demo issues exist in the demo project:
- MOBL-59, Scenario A, Verified: linked to a merged pull request with green CI.
- MOBL-60, Scenario B, Incomplete: linked to an open pull request with CI pending or absent.
- MOBL-61, Scenario C, Failed: linked to a merged pull request with failing CI.

Run the audit on each, from the panel or from Rovo, and the reports should agree.

## Manual issue creation (fallback)

If the sample-data helper is unavailable, create the demo issues by hand:
1. Create a Jira issue in the demo project.
2. Add an "Acceptance Criteria" heading to the description, with a bulleted list of criteria.
3. Add a remote link to the demo pull request.

## Limitations

- Jira-only mode cannot check CI, changed files or PR merge state. Those requirements read MISSING.
- A criterion that is merely described is classified as behavioural, and is always NEEDS_REVIEW. It is never verified automatically.
- The audit does not prove the absence of defects.

## Contract

The report shape and verdict rules are in CONTRACT.md. The report carries auditVersion 1.0.