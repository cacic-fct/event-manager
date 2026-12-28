import { ActivatedRoute, convertToParamMap } from '@angular/router';
import type { Meta, StoryObj } from '@storybook/angular';
import { applicationConfig } from '@storybook/angular';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { of } from 'rxjs';
import { CertificateValidation } from './certificate-validation';

const meta: Meta<CertificateValidation> = {
  component: CertificateValidation,
  title: 'Public/Support/Certificate Validation',
  tags: ['autodocs'],
  parameters: {
    controls: { disable: true },
    docs: {
      description: {
        component:
          'Certificate validation examples for event, manual major-event, lecturer, disabled, and offline states.',
      },
    },
    layout: 'fullscreen',
    a11y: { test: 'error' },
  },
};

export default meta;

type Story = StoryObj<CertificateValidation>;

const exerciseStory = async (canvasElement: HTMLElement) => {
  const canvas = within(canvasElement);
  await userEvent.tab();
  const buttons = canvas.queryAllByRole('button');
  const enabledButton = buttons.find(
    (button) => !button.hasAttribute('disabled') && button.getAttribute('aria-disabled') !== 'true',
  );
  if (enabledButton) {
    await userEvent.hover(enabledButton);
    await expect(enabledButton).toBeVisible();
  }
  const links = canvas.queryAllByRole('link');
  if (links[0]) {
    await expect(links[0]).toBeVisible();
  }
  await canvasElement.ownerDocument.fonts.ready;
};

export const Playground: Story = {
  args: {},
  decorators: [routeDecorator(null)],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('textbox', { name: 'Código do certificado' })).toHaveValue('');
    await expect(canvas.getByRole('button', { name: 'Selecionar PDF' })).toBeVisible();
    await expect(canvas.queryByText('Certificado válido')).toBeNull();
  },
};

export const StandaloneWithoutActivities: Story = {
  args: {},
  decorators: [routeDecorator('certificate-standalone')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Atividade complementar')).toBeVisible();
    await expect(await canvas.findByText('Texto do verso')).toBeVisible();
    await expect(canvas.queryByText('Atividades')).toBeNull();
    await canvasElement.ownerDocument.fonts.ready;
  },
};

export const ManualMajorEvent: Story = {
  args: {},
  decorators: [routeDecorator('certificate-manual-major')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Semana de Computação')).toBeVisible();
    await expect(await canvas.findByText('Maria Organizadora')).toBeVisible();
    await expect(await canvas.findByText('Organização', { exact: true })).toBeVisible();
    await expect(await canvas.findByText('Texto do verso')).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Atividades' })).toBeNull();
    await expect(canvas.queryByLabelText('Carga horária total')).toBeNull();
    await canvasElement.ownerDocument.fonts.ready;
  },
};

export const LecturerCertificate: Story = {
  args: {},
  decorators: [routeDecorator('certificate-lecturer')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Palestrante')).toBeVisible();
    await expect(await canvas.findByText('Atividades')).toBeVisible();
    await canvasElement.ownerDocument.fonts.ready;
  },
};

export const DisabledCertificate: Story = {
  args: {},
  decorators: [routeDecorator(null, 'certificate-disabled')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('textbox', { name: 'Código do certificado' })).toHaveValue('certificate-disabled');
    await expect(canvas.getByRole('button', { name: 'Validar' })).toBeDisabled();
    await canvasElement.ownerDocument.fonts.ready;
  },
};

export const ConsultAnotherCertificate: Story = {
  decorators: [routeDecorator('certificate-manual-major')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Consultar outro certificado' }));
    const input = canvas.getByRole('textbox', { name: 'Código do certificado' });
    await expect(input).toBeVisible();
    await waitFor(() => expect(input).toHaveFocus());
    await expect(canvas.getByText('Certificado válido', { exact: true })).toBeVisible();
  },
};

export const RevokedCertificate: Story = {
  decorators: [routeDecorator('certificate-revoked')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Certificado revogado' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /Baixar certificado/ })).toBeNull();
  },
};

export const NotFound: Story = {
  decorators: [routeDecorator('certificate-missing')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole('heading', { name: 'Certificado não encontrado' }),
    ).toBeVisible();
  },
};

export const TurnstileUnavailable: Story = {
  decorators: [routeDecorator('turnstile-unavailable')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Não foi possível verificar agora' })).toBeVisible();
    await expect(canvas.getByText(/A verificação anti-spam está temporariamente indisponível/)).toBeVisible();
    await expect(canvas.getAllByText(/Tente novamente em instantes/)).toHaveLength(1);
    await expect(canvas.getByText('Isso não significa que o certificado seja inválido.')).toBeVisible();
  },
};

export const PreviewUnavailable: Story = {
  decorators: [routeDecorator('certificate-preview-unavailable')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Ver prévia do documento' }));
    await waitFor(() => expect(canvas.queryByRole('region', { name: 'Prévia do documento' })).toBeNull());
    await expect(canvas.getByText('Certificado válido', { exact: true })).toBeVisible();
  },
};

export const CertificatePreview: Story = {
  decorators: [routeDecorator('certificate-with-preview')],
  globals: { network: 'online' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Ver prévia do documento' }));
    const preview = await canvas.findByRole<HTMLImageElement>('img', {
      name: 'Prévia da primeira página do certificado',
    });
    await waitFor(() => expect(preview.naturalWidth).toBeGreaterThan(0));
    await expect(preview).toBeVisible();
    await expect(canvas.getByText(/Prévia da primeira página\./)).toBeVisible();
  },
};

export const OfflineFallback: Story = {
  args: {},
  globals: { network: 'offline' },
  play: async ({ canvasElement }) => exerciseStory(canvasElement),
};

function routeDecorator(certificateId: string | null, invalidId?: string) {
  const routeParams = certificateId ? { certificateId } : {};
  const queryParams = certificateId ? { certificateId } : invalidId ? { invalidId } : {};
  return applicationConfig({
    providers: [
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: of(convertToParamMap(routeParams)),
          queryParamMap: of(convertToParamMap(queryParams)),
          snapshot: {
            paramMap: convertToParamMap(routeParams),
            queryParamMap: convertToParamMap(queryParams),
          },
        },
      },
    ],
  });
}
