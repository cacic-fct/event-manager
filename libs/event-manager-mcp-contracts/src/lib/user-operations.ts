export type UserMcpWriteMode = 'DISABLED' | 'REVIEW' | 'AUTHORIZED';
export type UserMcpCommandState = 'PENDING' | 'APPLYING' | 'APPLIED' | 'REJECTED' | 'UNCERTAIN';

export interface UserMcpSettings {
  mode: UserMcpWriteMode;
  operationModes: Record<string, 'REVIEW' | 'AUTHORIZED'>;
  version: number;
  responsibilityAcknowledgedAt: string | null;
}

export interface UserMcpSettingsUpdate {
  mode: UserMcpWriteMode;
  operationModes: Record<string, 'REVIEW' | 'AUTHORIZED'>;
  expectedVersion: number;
  responsibilityAcknowledged: boolean;
}

export interface UserMcpProposal {
  id: string;
  operation: string;
  title: string;
  clientId: string;
  state: UserMcpCommandState;
  createdAt: string;
  expiresAt: string;
  fingerprint: string;
  arguments: Record<string, unknown>;
  currentValues: unknown;
  canApprove: boolean;
  unavailableReason?: string;
}

export interface UserMcpProposalPage {
  items: UserMcpProposal[];
  hasMore: boolean;
}

export interface UserMcpCommandPreview {
  proposalId: string;
  operation: string;
  expectedFingerprint: string;
  token: string;
}

export interface UserMcpCommandDecision {
  decision: 'APPROVE' | 'REJECT';
  expectedFingerprint: string;
  review?: UserMcpCommandPreview;
}

export interface UserMcpOperationSummary {
  operation: string;
  title: string;
  description: string;
}
