import { sportsCommand } from './admin-operations/admin-operations.fixtures';
import { firstPosition, mergeInboxPage } from './mcp-inbox';
import type { McpAdminProposal } from '@cacic-fct/event-manager-mcp-contracts';

describe('merged proposal pagination', () => {
  it('advances each source only past its displayed rows when timestamps coincide', () => {
    const command = sportsCommand();
    const event: McpAdminProposal = {
      ...command,
      operation: 'EVENT_DESCRIPTION',
      eventId: 'event',
      eventName: 'Oficina',
      status: 'PENDING',
      descriptionBefore: null,
      descriptionAfter: 'Oficina prática',
      baseUpdatedAt: command.createdAt,
      currentUpdatedAt: command.createdAt,
      currentDescription: null,
      approvalEffects: 'Atualiza o evento.',
      publicationState: 'DRAFT',
      approvedByName: null,
      decidedAt: null,
    };
    const events = Array.from({ length: 20 }, (_, i) => ({ ...event, id: String(2 * i).padStart(3, '0') }));
    const commands = Array.from({ length: 20 }, (_, i) => ({ ...command, id: String(2 * i + 1).padStart(3, '0') }));
    const page = mergeInboxPage({ items: events, hasMore: false }, { items: commands, hasMore: false }, firstPosition);
    expect(page.items.map((item) => item.id)).toEqual(Array.from({ length: 20 }, (_, i) => String(i).padStart(3, '0')));
    expect(page.next).toEqual({ events: command.createdAt + '/018', operations: command.createdAt + '/019' });
    expect(page.hasMore).toBe(true);
    const last = mergeInboxPage(
      { items: events.slice(10), hasMore: false },
      { items: commands.slice(10), hasMore: false },
      page.next,
    );
    expect(last.items).toHaveLength(20);
    expect(last.items[0].id).toBe('020');
    expect(last.hasMore).toBe(false);
  });
});
