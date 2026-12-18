import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import type { UserMcpProposal, UserMcpSettings, UserMcpSettingsUpdate } from '@cacic-fct/event-manager-mcp-contracts';
import { HttpResponse, http } from 'msw';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { McpConnectionPreferences } from './mcp-connection';

const account = signal<{ sub: string } | null>(null);
const resourceUrl = 'https://eventos.example.test/api/mcp/user';
const sampleKey = 'story-only-example-token';

type Scenario = 'empty' | 'pending' | 'forbidden' | 'offline' | 'loading' | 'file' | 'save-lost' | 'save-unavailable';
interface StoryArgs {
  signedIn: boolean;
  scenario: Scenario;
}
let scenario: Scenario = 'empty';
let settings: UserMcpSettings;
let proposals: UserMcpProposal[] = [];
const pendingProposal = (): UserMcpProposal => ({
  id: 'proposal-story',
  operation: 'setCurrentUserCalendarFeedEnabled',
  title: 'Ativar ou desativar calendário',
  clientId: 'Assistente de estudos',
  state: 'PENDING',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  fingerprint: 'story-revision',
  currentValues: { enabled: false },
  arguments: { enabled: true },
  canApprove: true,
});

const meta: Meta<StoryArgs> = {
  component: McpConnectionPreferences,
  title: 'Public/Settings/MCP connection',
  args: { signedIn: true, scenario: 'empty' },
  decorators: [
    applicationConfig({
      providers: [
        provideHttpClient(),
        provideRouter([]),
        {
          provide: AuthService,
          useValue: { user: account, initialized: () => true, isAuthenticated: () => Boolean(account()) },
        },
      ],
    }),
  ],
  parameters: {
    layout: 'fullscreen',
    a11y: { test: 'error' },
    msw: {
      handlers: [
        http.get('/api/mcp/user/setup', () =>
          HttpResponse.json({
            url: resourceUrl,
            oauth: { automatic: true, clientId: null, scope: 'mcp:user:read mcp:user:write' },
          }),
        ),
        http.get('/api/mcp/user/operations', () =>
          HttpResponse.json({
            items: [
              {
                operation: 'setCurrentUserCalendarFeedEnabled',
                title: 'Ativar ou desativar calendário',
                description: 'Altera a disponibilidade do seu calendário privado.',
              },
              {
                operation: 'subscribeCurrentUserStandaloneEvent',
                title: 'Inscrever-se em evento',
                description: 'Solicita uma inscrição em seu nome.',
              },
            ],
          }),
        ),
        http.get('/api/mcp/user/settings', () =>
          scenario === 'save-unavailable' && settings.version > 1 ? HttpResponse.error() : HttpResponse.json(settings),
        ),
        http.patch('/api/mcp/user/settings', async ({ request }) => {
          if (request.headers.get('x-mcp-review') !== '1') return new HttpResponse(null, { status: 403 });
          const body = (await request.json()) as UserMcpSettingsUpdate;
          if (
            body.expectedVersion !== settings.version ||
            ((body.mode === 'AUTHORIZED' || Object.values(body.operationModes).includes('AUTHORIZED')) &&
              !body.responsibilityAcknowledged)
          ) {
            return new HttpResponse(null, { status: 409 });
          }
          settings = {
            operationModes: body.operationModes,
            mode: body.mode,
            version: settings.version + 1,
            responsibilityAcknowledgedAt: body.responsibilityAcknowledged ? new Date().toISOString() : null,
          };
          if (scenario === 'save-lost' || scenario === 'save-unavailable') return HttpResponse.error();
          return HttpResponse.json(settings);
        }),
        http.get('/api/mcp/user/proposals', async () => {
          if (scenario === 'offline') return HttpResponse.error();
          if (scenario === 'loading') return new Promise<never>(() => undefined);
          return HttpResponse.json({ items: proposals, hasMore: false });
        }),
        http.post('/api/mcp/user/proposals/:id/review', () =>
          scenario === 'forbidden'
            ? new HttpResponse(null, { status: 403 })
            : HttpResponse.json({
                proposalId: proposals[0].id,
                operation: proposals[0].operation,
                expectedFingerprint: proposals[0].fingerprint,
                token: 'story-preview',
              }),
        ),
        http.post('/api/mcp/user/proposals/:id/decision', async ({ request }) => {
          const body = (await request.json()) as { decision: string; review?: { token: string } };
          if (body.decision === 'APPROVE' && body.review?.token !== 'story-preview')
            return new HttpResponse(null, { status: 409 });
          const state = body.decision === 'REJECT' ? 'REJECTED' : scenario === 'file' ? 'UNCERTAIN' : 'APPLIED';
          proposals = proposals.map((p) => ({ ...p, state, canApprove: false }));
          return HttpResponse.json({ success: true, state });
        }),
        http.get('/api/mcp/user/connection', () => HttpResponse.json({ expiresAt: null })),
        http.post('/api/mcp/user/connection', () =>
          HttpResponse.json({ key: sampleKey, expiresAt: Date.now() + 3600_000 }, { status: 201 }),
        ),
        http.delete('/api/mcp/user/connection', () => new HttpResponse(null, { status: 204 })),
      ],
    },
  },
  render: ({ signedIn, scenario: selected }) => {
    scenario = selected;
    settings = {
      operationModes: {},
      mode: selected === 'empty' ? 'DISABLED' : 'REVIEW',
      version: 1,
      responsibilityAcknowledgedAt: null,
    };
    proposals = selected === 'pending' || selected === 'forbidden' ? [pendingProposal()] : [];
    account.set(signedIn ? { sub: 'story-user' } : null);
    if (selected === 'file') {
      proposals = [
        {
          ...pendingProposal(),
          title: 'Enviar comprovante do grande evento',
          operation: 'uploadCurrentUserMajorEventReceipt',
          currentValues: null,
          arguments: {
            majorEventId: 'evento-exemplo',
            file: {
              uploadId: '4bcdee88-a074-4143-ad04-e75fdf677783',
              fileName: 'comprovante.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 1024,
              sha256: 'a'.repeat(64),
            },
          },
        },
      ];
    }
    return { props: {} };
  },
};

export default meta;
type Story = StoryObj<StoryArgs>;

export const SignedOut: Story = {
  args: { signedIn: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Copiar endereço' })).toBeVisible();
    await expect(await canvas.findByText(/entre no CACiC SSO/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Entrar para criar chave' })).not.toBeInTheDocument();
  },
};

export const CreateAndRevoke: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Meu assistente não consegue entrar pelo CACiC SSO'));
    await userEvent.click(await canvas.findByRole('button', { name: 'Criar chave de acesso' }));
    await expect(await canvas.findByRole('textbox', { name: 'Chave de acesso' })).toHaveValue(sampleKey);
    await userEvent.click(canvas.getByRole('button', { name: 'Desativar chave' }));
    await expect(await canvas.findByRole('button', { name: 'Criar chave de acesso' })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'Chave de acesso' })).not.toBeInTheDocument();
  },
};

export const Unavailable: Story = {
  parameters: {
    msw: {
      handlers: [http.get('/api/mcp/user/setup', () => new HttpResponse(null, { status: 404 }))],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/ainda não está disponível/)).toBeVisible();
  },
};

export const DirectPermission: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('radio', { name: /Permitir alterações diretas/ }));
    await expect(canvas.getByRole('button', { name: 'Salvar permissão' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('checkbox', { name: /assumo a responsabilidade/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Salvar permissão' }));
    await expect(await canvas.findByText('Permissão salva.')).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'Permissões do assistente' })).toHaveFocus();
  },
};

async function openProposal(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByText('Ativar ou desativar calendário'));
  await expect(canvas.getByText(/Ativo: Não/)).toBeVisible();
  return canvas;
}

export const ReviewProposal: Story = {
  args: { scenario: 'pending' },
  play: async ({ canvasElement }) => {
    const canvas = await openProposal(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Revisar para aprovar' }));
    await expect(await canvas.findByRole('button', { name: 'Confirmar aprovação' })).toBeVisible();
  },
};

export const ApproveProposal: Story = {
  args: { scenario: 'pending' },
  play: async ({ canvasElement }) => {
    const canvas = await openProposal(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Revisar para aprovar' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Confirmar aprovação' }));
    await expect(await canvas.findByText('Aplicada')).toBeVisible();
  },
};

export const RejectProposal: Story = {
  args: { scenario: 'pending' },
  play: async ({ canvasElement }) => {
    const canvas = await openProposal(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Recusar proposta' }));
    await expect(await canvas.findByText('Recusada')).toBeVisible();
  },
};

export const PermissionDenied: Story = {
  args: { scenario: 'forbidden' },
  play: async ({ canvasElement }) => {
    const canvas = await openProposal(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Revisar para aprovar' }));
    await expect(await canvas.findByText(/Sua conta não tem autorização/)).toBeVisible();
  },
};

export const QueueOffline: Story = { args: { scenario: 'offline' } };
export const QueueLoading: Story = { args: { scenario: 'loading' } };

export const AdvancedPermissions: Story = {
  args: { scenario: 'pending' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Avançado: permissões por operação'));
    const search = await canvas.findByRole('searchbox', { name: 'Buscar operação' });
    await userEvent.type(search, 'calendario');
    const select = canvas.getByRole('combobox', { name: 'Ativar ou desativar calendário' });
    await expect(canvas.queryByRole('combobox', { name: 'Inscrever-se em evento' })).not.toBeInTheDocument();
    await userEvent.selectOptions(select, 'AUTHORIZED');
    await expect(canvas.getByRole('button', { name: 'Salvar permissão' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('checkbox', { name: /assumo a responsabilidade/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Salvar permissão' }));
    await expect(await canvas.findByText('Permissão salva.')).toBeVisible();
    await expect(select).toHaveValue('AUTHORIZED');
    await userEvent.selectOptions(select, 'REVIEW');
    await expect(canvas.queryByRole('checkbox', { name: /assumo a responsabilidade/ })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Salvar permissão' }));
    await expect(await canvas.findByText('Permissão salva.')).toBeVisible();
  },
};

export const ReviewUploadedFile: Story = {
  args: { scenario: 'file' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Enviar comprovante do grande evento'));
    const link = canvas.getByRole('link', { name: 'Conferir arquivo enviado' });
    await expect(link).toHaveAttribute('href', '/api/mcp/user/proposals/proposal-story/file');
    await expect(link).toHaveAttribute('rel', 'noopener');
    await userEvent.click(canvas.getByRole('button', { name: 'Revisar para aprovar' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Confirmar aprovação' }));
    await expect(await canvas.findByText('Resultado incerto')).toBeVisible();
    await expect(canvas.getByRole('alert')).toHaveTextContent('O resultado é incerto.');
  },
};

export const CancelReview: Story = {
  args: { scenario: 'pending' },
  play: async ({ canvasElement }) => {
    const canvas = await openProposal(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Revisar para aprovar' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Confirmar aprovação' })).toHaveFocus());
    await userEvent.click(canvas.getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Revisar para aprovar' })).toHaveFocus());
  },
};

export const LostSettingsResponse: Story = {
  args: { scenario: 'save-lost' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('radio', { name: /Somente leitura/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Salvar permissão' }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('As permissões foram consultadas novamente.');
    await expect(canvas.getByRole('radio', { name: /Somente leitura/ })).toBeChecked();
    await expect(canvas.queryByRole('button', { name: 'Salvar permissão' })).not.toBeInTheDocument();
    await expect(canvas.getByRole('alert')).toHaveFocus();
  },
};

export const UnavailableSettingsAfterSave: Story = {
  args: { scenario: 'save-unavailable' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('radio', { name: /Somente leitura/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Salvar permissão' }));
    await expect(await canvas.findByText(/nem consultar as permissões atuais/)).toHaveFocus();
  },
};
