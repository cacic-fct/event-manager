import { provideRouter } from '@angular/router';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { delay, http, HttpResponse } from 'msw';
import { EMPTY } from 'rxjs';
import { expect, within } from 'storybook/test';
import { RealtimeApiService } from '../graphql/realtime-api.service';
import { operationSettings, sportsCommand } from './admin-operations/admin-operations.fixtures';
import { McpInboxComponent } from './mcp-inbox.component';

const meta: Meta<McpInboxComponent> = {
  title: 'Admin/Fila unificada MCP',
  component: McpInboxComponent,
  decorators: [
    applicationConfig({
      providers: [provideRouter([]), { provide: RealtimeApiService, useValue: { watchMcpReviews: () => EMPTY } }],
    }),
  ],
};
export default meta;
type Story = StoryObj<McpInboxComponent>;

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60000).toISOString();
const events = [
  {
    id: 'event-1',
    eventName: 'Oficina de ciência de dados',
    operationLabel: 'Descrição do evento',
    clientId: 'demo-client',
    createdAt: ago(50),
    status: 'PENDING',
  },
  {
    id: 'event-2',
    eventName: 'Semana da Computação',
    operationLabel: 'Transmissão ao vivo',
    clientId: 'demo-client',
    createdAt: ago(35),
    status: 'APPLIED',
  },
];
const commands = [
  { ...sportsCommand(), id: 'operation-1', operationLabel: 'Atualizar resultado da semifinal', createdAt: ago(45) },
  {
    ...sportsCommand(),
    id: 'operation-2',
    operationLabel: 'Atualizar local da palestra',
    domain: 'events',
    createdAt: ago(10),
  },
];

function handlers(mode: 'mixed' | 'empty' | 'error' | 'loading') {
  return {
    msw: {
      handlers: [
        http.get('/api/admin/mcp/settings', () => HttpResponse.json(operationSettings)),
        http.get('/api/admin/mcp/proposals', async () => {
          if (mode === 'loading') await delay('infinite');
          if (mode === 'error')
            return HttpResponse.json({ message: 'Não foi possível carregar as propostas.' }, { status: 503 });
          return HttpResponse.json({ items: mode === 'empty' ? [] : events, hasMore: false });
        }),
        http.get('/api/admin/mcp/operations/proposals', () =>
          HttpResponse.json({ items: mode === 'empty' ? [] : commands, hasMore: false }),
        ),
      ],
    },
  };
}
export const MixedQueue: Story = {
  parameters: handlers('mixed'),
  play: async ({ canvasElement }) => {
    const rows = await within(canvasElement).findAllByRole('listitem');
    await expect(rows).toHaveLength(4);
    await expect(rows[0]).toHaveTextContent('Oficina de ciência de dados');
    await expect(rows[1]).toHaveTextContent('Atualizar resultado da semifinal');
    await expect(within(rows[1]).getByRole('link')).toHaveAttribute(
      'href',
      expect.stringContaining('proposal=operation-1'),
    );
    await expect(rows[2]).toHaveTextContent('Semana da Computação');
  },
};
export const Empty: Story = { parameters: handlers('empty') };
export const LoadError: Story = { parameters: handlers('error') };
export const Loading: Story = { parameters: handlers('loading') };
