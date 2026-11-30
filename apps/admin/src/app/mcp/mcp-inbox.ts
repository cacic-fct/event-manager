import type {
  AdminMcpCommand,
  AdminMcpCommandPage,
  McpAdminProposalPage,
  McpProposalStatus,
} from '@cacic-fct/event-manager-mcp-contracts';
import { adminOperationDomainLabel } from './admin-operations/admin-operation-labels';

type Source = 'events' | 'operations';
export type InboxPosition = Record<Source, string>;
export const firstPosition: InboxPosition = { events: 'oldest', operations: 'oldest' };

interface InboxItem {
  id: string;
  source: Source;
  title: string;
  category: string;
  clientId: string;
  createdAt: string;
  status: McpProposalStatus | AdminMcpCommand['state'];
}

export const inboxStatusLabels: Record<InboxItem['status'], string> = {
  PENDING: 'Pendente',
  APPLIED: 'Aplicada',
  APPLYING: 'Em execução',
  UNCERTAIN: 'Resultado incerto',
  REJECTED: 'Rejeitada',
  EXPIRED: 'Expirada',
  REVOKED: 'Revogada',
  STALE: 'Desatualizada',
};

export function mergeInboxPage(events: McpAdminProposalPage, commands: AdminMcpCommandPage, position: InboxPosition) {
  const rows: InboxItem[] = [
    ...events.items.map(
      (item): InboxItem => ({
        id: item.id,
        source: 'events',
        title: item.eventName,
        category: item.operationLabel ?? 'Descrição do evento',
        clientId: item.clientId,
        createdAt: item.createdAt,
        status: item.status,
      }),
    ),
    ...commands.items.map(
      (item): InboxItem => ({
        id: item.id,
        source: 'operations',
        title: item.operationLabel,
        category: adminOperationDomainLabel(item.domain),
        clientId: item.clientId,
        createdAt: item.createdAt,
        status: item.state === 'PENDING' && Date.parse(item.expiresAt) <= Date.now() ? 'EXPIRED' : item.state,
      }),
    ),
  ];
  rows.sort(
    (a, b) =>
      Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id) || a.source.localeCompare(b.source),
  );
  const items = rows.slice(0, 20);
  const next = { ...position };
  for (const item of items) next[item.source] = item.createdAt + '/' + item.id;
  const canReviewBatch =
    commands.items.filter((item) => item.state === 'PENDING' && item.canApprove).length > 1 || commands.hasMore;
  return { items, next, canReviewBatch, hasMore: rows.length > items.length || events.hasMore || commands.hasMore };
}
