import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { AuthService } from '@cacic-fct/shared-angular';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { HttpResponse, http } from 'msw';
import { expect, userEvent, within } from 'storybook/test';
import { McpConnectionPreferences } from './mcp-connection';

const account = signal<{ sub: string } | null>(null);
const resourceUrl = 'https://eventos.example.test/api/mcp/user';
const sampleKey = 'story-only-example-token';

const meta: Meta<{ signedIn: boolean }> = {
  component: McpConnectionPreferences,
  title: 'Public/Settings/MCP connection',
  args: { signedIn: true },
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
          HttpResponse.json({ url: resourceUrl, oauth: { automatic: true, clientId: null, scope: 'mcp:user:read' } }),
        ),
        http.get('/api/mcp/user/connection', () => HttpResponse.json({ expiresAt: null })),
        http.post('/api/mcp/user/connection', () =>
          HttpResponse.json({ key: sampleKey, expiresAt: Date.now() + 3600_000 }, { status: 201 }),
        ),
        http.delete('/api/mcp/user/connection', () => new HttpResponse(null, { status: 204 })),
      ],
    },
  },
  render: ({ signedIn }) => {
    account.set(signedIn ? { sub: 'story-user' } : null);
    return { props: {} };
  },
};

export default meta;
type Story = StoryObj<{ signedIn: boolean }>;

export const SignedOut: Story = {
  args: { signedIn: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Copiar endereço' })).toBeVisible();
    await expect(await canvas.findByText(/entre no CACiC/)).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Entrar para criar chave' })).not.toBeInTheDocument();
  },
};

export const CreateAndRevoke: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('Meu assistente não consegue entrar pelo CACiC'));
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
