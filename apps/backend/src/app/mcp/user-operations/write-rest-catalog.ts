import { z } from 'zod';
import { mcpOperationRatePolicy } from '../shared/operation-rate-policy';

const id = z.string().min(1).max(200);
export const userMcpFileSchema = z.strictObject({
  uploadId: z.uuid(),
  fileName: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (value) =>
        !/[\uD800-\uDFFF]/u.test(value) &&
        !value.includes('/') &&
        !value.includes('\\') &&
        [...value].every((character) => character.charCodeAt(0) >= 32),
    ),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z
    .number()
    .int()
    .min(1)
    .max(15 * 1024 * 1024),
});

export const USER_MCP_REST_WRITES = [
  {
    field: 'uploadCurrentUserMajorEventReceipt',
    title: 'Enviar comprovante do grande evento',
    schema: z.strictObject({ majorEventId: id, file: userMcpFileSchema }),
    policy: mcpOperationRatePolicy('user', 'uploadCurrentUserMajorEventReceipt', 2, 300),
    rateLimitReason: 'Comprovante financeiro com processamento de imagem ou PDF e validação de titularidade.',
    source: 'MajorEventReceiptsController.uploadReceipt',
    current: { field: 'currentUserMajorEventReceipt', arguments: { majorEventId: 'majorEventId' } },
  },
  {
    field: 'uploadCurrentUserTicketPurchaseReceipt',
    title: 'Enviar comprovante de compra de ingresso',
    schema: z.strictObject({
      eventId: id,
      ticketConfigId: id,
      expectedAmountCents: z.number().int().positive(),
      file: userMcpFileSchema,
    }),
    policy: mcpOperationRatePolicy('user', 'uploadCurrentUserTicketPurchaseReceipt', 2, 300),
    rateLimitReason: 'Compra valida a oferta e o valor esperado antes de processar o comprovante financeiro.',
    source: 'TicketPurchasesController.upload',
    current: { field: 'myTicketPurchases', arguments: { majorEventId: 'event.majorEventId' } },
  },
  {
    field: 'submitCurrentUserSportsTeamLogo',
    title: 'Solicitar alteração de símbolo da equipe',
    schema: z.strictObject({
      teamId: id,
      expectedRevision: z.number().int().min(0),
      expectedRequestRevision: z.number().int().min(0).optional(),
      file: userMcpFileSchema,
    }),
    policy: mcpOperationRatePolicy('user', 'submitCurrentUserSportsTeamLogo', 2, 300),
    rateLimitReason: 'Imagem de equipe passa por validação e pela revisão obrigatória da organização.',
    source: 'SportsTeamRepresentativeLogoController.submitChange',
    current: { field: 'currentUserSportsTeamWorkspace', arguments: { teamId: 'teamId' } },
  },
  {
    field: 'acceptCurrentUserCookieBanner',
    title: 'Registrar aceite de cookies',
    schema: z.strictObject({}),
    policy: mcpOperationRatePolicy('user', 'acceptCurrentUserCookieBanner', 1, 300),
    rateLimitReason: 'Registra consentimento da própria conta no serviço de privacidade responsável.',
    source: 'PrivacyController.acceptCookieBanner',
    current: { field: 'currentUserPrivacySettings', arguments: {} },
  },
  {
    field: 'registerCurrentUserPushSubscription',
    title: 'Cadastrar recebimento de notificações',
    schema: z.strictObject({
      subscriberId: id,
      endpoint: z.url().max(2048),
      p256dh: z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
      auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    }),
    policy: mcpOperationRatePolicy('user', 'registerCurrentUserPushSubscription', 2, 300),
    rateLimitReason: 'Assinatura de notificações exige destinatário próprio e endpoint permitido.',
    source: 'NovuNotificationsController.registerPushSubscription',
    current: { field: 'me', arguments: {} },
  },
] as const;

export const USER_MCP_WRITE_FILE_POLICIES = {
  begin_user_write_file: mcpOperationRatePolicy('user', 'begin_user_write_file', 3, 300),
  append_user_write_file: mcpOperationRatePolicy('user', 'append_user_write_file', 100, 60),
  user_write_status: mcpOperationRatePolicy('user', 'user_write_status', 30, 60),
};
