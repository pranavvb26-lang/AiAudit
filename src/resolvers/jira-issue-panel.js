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

// Phase 3 deterministic audit endpoint (Jira-only mode until GitHub provider is connected).
resolver.define('runAudit', createRunAuditHandler());

export const handler = resolver.getDefinitions();
