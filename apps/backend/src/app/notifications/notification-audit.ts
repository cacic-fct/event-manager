import { NOVU_WORKFLOW_IDENTIFIERS } from './novu-workflow-identifiers';

// The enclosing audit actor identifies the authorizer and follows LGPD anonymization.
// Record intent only. Delivery can be delayed, filtered or retried after commit.
export function notificationAudit(
  workflow: keyof typeof NOVU_WORKFLOW_IDENTIFIERS,
  audience: string,
  decision: 'REQUESTED' | 'CONFIGURED' = 'REQUESTED',
) {
  return { notification: { workflow: NOVU_WORKFLOW_IDENTIFIERS[workflow], audience, decision } };
}
