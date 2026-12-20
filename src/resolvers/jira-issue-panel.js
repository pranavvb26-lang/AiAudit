import Resolver from '@forge/resolver';
import {
  createGetJiraIssueDataHandler,
  createRunAuditHandler,
} from './jira-issue-data.js';

const resolver = new Resolver();

// Preserve existing scaffold resolver for backwards compatibility.
resolver.define('getText', () => {
  return 'Hello, world!';
});

// S2 read-only Jira issue retrieval endpoint (uses Forge context issue key).
resolver.define('getJiraIssueData', createGetJiraIssueDataHandler());

// Day 1 integration endpoint (Jira-only mode until GitHub provider is connected).
// Uses Person B's authoritative runAudit() from src/core/run-audit.js (origin/run-c1-core-engine @ f726dcd).
resolver.define('runAudit', createRunAuditHandler());

export const handler = resolver.getDefinitions();
