# AiAudit

\# AgentAudit



AgentAudit is a Jira and GitHub acceptance-criteria audit for Atlassian Forge. It checks whether a Jira issue's acceptance criteria are supported by evidence from its linked GitHub pull request, and reports each criterion as VERIFIED, MISSING, CONTRADICTED or NEEDS\_REVIEW.



It is read-only. It never writes to Jira or GitHub. Unavailable evidence is reported as MISSING, not as a failure.



\## What it audits



Acceptance criteria are read from the issue description, under an "Acceptance Criteria" heading or an "AC:" paragraph, from bullet, numbered or checkbox lists.



Evidence comes from:

\- Jira: issue status, remote links and comments.

\- GitHub (optional): the linked pull request, its state, changed files and check runs on the current head commit.



The overall result is one of VERIFIED, INCOMPLETE, FAILED or NO\_CRITERIA.



\## Using it



1\. Open a Jira issue with acceptance criteria.

2\. Open the AgentAudit panel, and click Run Audit.

3\. Or ask the AgentAudit action in Rovo chat, which runs the same audit.



Both use the same deterministic core, so they return the same verdicts for the same issue.



\## Installation



Requirements: Node.js 20 or later, and the Forge CLI, logged in with `forge login`.



```bash

npm install

forge lint

forge deploy

forge install --upgrade

```



For GitHub evidence, set the token as an encrypted variable, and never commit it:



```bash

forge variables set --encrypt GITHUB\_TOKEN

```



Repeat for each environment. Without the token, the audit runs in Jira-only mode.



\## Testing



```bash

node --test

```



The suite covers the criteria extraction, classification, deterministic rules, aggregation, the report schema, the GitHub adapter and the end-to-end scenarios.



\## Demo scenarios



Three demo pull requests live in `agentaudit-demo`:

\- Scenario A, Verified: merged, with green CI.

\- Scenario B, Incomplete: open, with CI pending or absent.

\- Scenario C, Failed: merged, with failing CI.



Each is linked to a Jira issue in the demo project. Run the audit on each, from the panel or from Rovo, and the reports should agree.



\## Manual issue creation (fallback)



If the sample-data helper is unavailable, create the demo issues by hand:

1\. Create a Jira issue in the demo project.

2\. Add an "Acceptance Criteria" heading to the description, with a bulleted list of criteria.

3\. Add a remote link to the demo pull request.



\## Limitations



\- Jira-only mode cannot check CI, changed files or PR merge state. Those requirements read MISSING.

\- A criterion that is merely described is classified as behavioural, and is always NEEDS\_REVIEW. It is never verified automatically.

\- The audit does not prove the absence of defects.



\## Contract



The report shape and verdict rules are in CONTRACT.md. The report carries auditVersion 1.0.

