import React, { useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  EmptyState,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { isAuditActionDisabled } from './audit-button-state.js';

/**
 * Pure presentation helpers: map backend-provided enum values to UI Kit appearances.
 * Never recalculate requirement statuses, counts, or overall verdicts here
 * (CONTRACT.md v1.0 section 11).
 */
function overallAppearance(overall) {
  if (overall === 'VERIFIED') return 'success';
  if (overall === 'FAILED') return 'removed';
  if (overall === 'INCOMPLETE') return 'inprogress';
  return 'default';
}

function statusAppearance(status) {
  if (status === 'VERIFIED') return 'success';
  if (status === 'CONTRADICTED') return 'removed';
  if (status === 'NEEDS_REVIEW') return 'moved';
  if (status === 'MISSING') return 'inprogress';
  return 'default';
}

function ReportView({ report, meta, onRunAudit, loading }) {
  const counts = report.counts || {
    verified: 0,
    missing: 0,
    contradicted: 0,
    needsReview: 0,
  };

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Inline space="space.100" alignBlock="center">
          <Heading as="h3">AgentAudit Report</Heading>
          <Lozenge appearance={overallAppearance(report.overall)} isBold>
            {report.overall}
          </Lozenge>
        </Inline>
        <Button appearance="default" onClick={onRunAudit} isDisabled={loading}>
          Re-run Audit
        </Button>
      </Inline>

      <Text>
        <Strong>Issue:</Strong>{' '}
        {report.issueUrl ? (
          <Link href={report.issueUrl}>{report.issueKey}</Link>
        ) : (
          report.issueKey
        )}
        {'  |  '}
        <Strong>Mode:</Strong>{' '}
        {meta?.githubConfigured ? 'Jira + GitHub' : 'Jira-only'}
      </Text>

      {!meta?.githubConfigured && (
        <SectionMessage appearance="information" title="Jira-only evaluation">
          <Text>
            GitHub integration is not connected in this run. Missing pull-request, CI,
            and changed-file evidence is shown as MISSING — not as a failure.
          </Text>
        </SectionMessage>
      )}

      {report.sourceErrors.length > 0 && (
        <SectionMessage appearance="warning" title="Source errors encountered">
          <Stack space="space.050">
            {report.sourceErrors.map((err, index) => (
              <Text key={`${err.source}-${err.kind}-${index}`}>
                [{err.source} / {err.kind}] {err.message}
                {err.retryable ? ' (retryable)' : ''}
              </Text>
            ))}
            <Text>
              Unavailable evidence is not proof that a criterion failed.
            </Text>
          </Stack>
        </SectionMessage>
      )}

      <Box>
        <Inline space="space.150" alignBlock="center">
          <Inline space="space.050" alignBlock="center">
            <Text>Verified</Text>
            <Badge appearance="added">{counts.verified}</Badge>
          </Inline>
          <Inline space="space.050" alignBlock="center">
            <Text>Missing</Text>
            <Badge appearance="primary">{counts.missing}</Badge>
          </Inline>
          <Inline space="space.050" alignBlock="center">
            <Text>Needs review</Text>
            <Badge appearance="important">{counts.needsReview}</Badge>
          </Inline>
          <Inline space="space.050" alignBlock="center">
            <Text>Contradicted</Text>
            <Badge appearance="removed">{counts.contradicted}</Badge>
          </Inline>
        </Inline>
      </Box>

      <Stack space="space.100">
        <Heading as="h4">Acceptance Criteria ({report.requirements.length})</Heading>
        {report.requirements.length === 0 ? (
          <Text>
            No supported acceptance criteria were found in this issue description.
          </Text>
        ) : (
          report.requirements.map((req) => (
            <Box key={req.id} padding="space.100">
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center">
                  <Lozenge appearance={statusAppearance(req.status)}>
                    {req.status}
                  </Lozenge>
                  <Lozenge appearance="default">{req.type}</Lozenge>
                  <Text>
                    <Strong>{req.text}</Strong>
                  </Text>
                </Inline>
                <Text>{req.explanation}</Text>
                <Text>
                  Evidence:{' '}
                  {req.evidenceIds.length > 0
                    ? req.evidenceIds.join(', ')
                    : 'None available'}
                </Text>
              </Stack>
            </Box>
          ))
        )}
      </Stack>

      <Stack space="space.100">
        <Heading as="h4">Claim Checks (C1–C6)</Heading>
        {report.claimChecks.length === 0 ? (
          <Text>No claim checks were evaluated.</Text>
        ) : (
          report.claimChecks.map((check) => (
            <Box key={check.id} padding="space.050">
              <Stack space="space.025">
                <Inline space="space.100" alignBlock="center">
                  <Text>
                    <Strong>
                      {check.id} ({check.name})
                    </Strong>
                  </Text>
                  <Lozenge appearance={statusAppearance(check.status)}>
                    {check.status}
                  </Lozenge>
                  {check.warning && (
                    <Lozenge appearance="moved">{check.warning}</Lozenge>
                  )}
                </Inline>
                <Text>{check.explanation}</Text>
              </Stack>
            </Box>
          ))
        )}
      </Stack>

      <Stack space="space.100">
        <Heading as="h4">Evidence ({report.evidence.length})</Heading>
        {report.evidence.length === 0 ? (
          <Text>No supporting evidence items were collected.</Text>
        ) : (
          report.evidence.map((ev) => (
            <Box key={ev.id} padding="space.050">
              <Text>
                <Strong>{ev.id}</Strong> [{ev.source} / {ev.kind}]{' '}
                {ev.url ? (
                  <Link href={ev.url}>{ev.title || ev.url}</Link>
                ) : (
                  ev.title || 'Untitled'
                )}
              </Text>
              {ev.kind === 'ci_run' && ev.details ? (
                <Text>
                  CI: {ev.details.status ?? 'unknown'}
                  {ev.details.conclusion ? ` (${ev.details.conclusion})` : ''}
                </Text>
              ) : null}
            </Box>
          ))
        )}
      </Stack>

      {report.recommendations.length > 0 && (
        <Stack space="space.050">
          <Heading as="h4">Recommendations</Heading>
          {report.recommendations.map((rec, index) => (
            <Text key={`rec-${index}`}>- {rec}</Text>
          ))}
        </Stack>
      )}

      <Text>{report.disclaimer}</Text>
    </Stack>
  );
}

const App = () => {
  const context = useProductContext();
  const isContextLoading = context === undefined;
  const rawIssueKey = context?.extension?.issue?.key;
  const issueKey =
    typeof rawIssueKey === 'string' && rawIssueKey.trim().length > 0
      ? rawIssueKey.trim()
      : null;
  const [loading, setLoading] = useState(false);
  const isLoading = loading;
  const isAuditDisabled = isAuditActionDisabled({
    isContextLoading,
    issueKey,
    isLoading,
  });
  const [report, setReport] = useState(null);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);

  const handleRunAudit = async () => {
    if (isAuditDisabled) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await invoke('runAudit');
      if (!response || response.ok !== true || !response.report) {
        setReport(null);
        setMeta(response?.meta || null);
        setError(
          response?.error?.message ||
            'Unable to complete the audit for this Jira issue.'
        );
        return;
      }
      setReport(response.report);
      setMeta(response.meta || null);
    } catch {
      setReport(null);
      setError('Failed to invoke the AgentAudit backend. Please retry.');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>Running deterministic Jira audit...</Text>
      </Inline>
    );
  }

  if (error) {
    return (
      <Stack space="space.150">
        <SectionMessage appearance="error" title="Audit failed">
          <Text>{error}</Text>
        </SectionMessage>
        <Box>
          <Button
            appearance="primary"
            onClick={handleRunAudit}
            isDisabled={isAuditDisabled}
          >
            Retry Audit
          </Button>
        </Box>
      </Stack>
    );
  }

  if (report) {
    return (
      <ReportView
        report={report}
        meta={meta}
        onRunAudit={handleRunAudit}
        loading={loading}
      />
    );
  }

  return (
    <>
      {isContextLoading && (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>Loading Jira issue context...</Text>
        </Inline>
      )}
      {issueKey ? (
        <Inline space="space.100" alignBlock="center">
          <Text>Current issue:</Text>
          <Lozenge>{issueKey}</Lozenge>
        </Inline>
      ) : (
        !isContextLoading && (
          <SectionMessage appearance="warning" title="Issue context unavailable" />
        )
      )}
    <EmptyState
      header="AgentAudit Evidence Check"
      description="Run a read-only deterministic audit against this Jira issue's acceptance criteria, remote links, and comments."
      primaryAction={
        <Button appearance="primary" onClick={handleRunAudit}
          isDisabled={isAuditDisabled}>
          Run Audit
        </Button>
      }
    />
    </>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
