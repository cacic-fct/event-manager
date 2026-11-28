import { z } from 'zod';
import { mcpOperationRatePolicy } from '../shared/operation-rate-policy';
import { MCP_PDF_UPLOAD_TTL_SECONDS } from '../shared/file-limits';
import type { UserMcpOperation } from './catalog';

const id = z.string().min(1).max(200);
const hash = z.string().regex(/^[a-f0-9]{64}$/);

function read(
  field: string,
  access: UserMcpOperation['access'],
  attempts: number,
  windowSeconds: number,
  rateLimitReason: string,
  source: string,
  schema: z.ZodType,
) {
  return {
    field,
    access,
    policy: mcpOperationRatePolicy('user', field, attempts, windowSeconds),
    rateLimitReason,
    source,
    schema,
  };
}

export const USER_MCP_REST_OPERATIONS = [
  read(
    'evaluateCurrentUserPermissions',
    'USER',
    20,
    60,
    'Verifica concessões efetivas da conta em lotes pequenos para orientar a escolha de ferramentas.',
    'auth/auth.controller.ts',
    z.strictObject({ permissions: z.array(z.string().max(200)).max(100) }),
  ),
  read(
    'downloadPublicEventCalendar',
    'PUBLIC',
    15,
    60,
    'Gera um arquivo de calendário de uma atividade pública.',
    'calendar/calendar.controller.ts',
    z.strictObject({ eventId: id }),
  ),
  read(
    'downloadCurrentUserCalendar',
    'USER',
    3,
    60,
    'Agrega o calendário próprio sem consumir ou expor uma chave de outro usuário.',
    'calendar/calendar.controller.ts',
    z.strictObject({}),
  ),
  read(
    'currentUserPrivacySettings',
    'USER',
    10,
    60,
    'Consulta preferências próprias no serviço de contas.',
    'privacy/privacy.controller.ts',
    z.strictObject({}),
  ),
  read(
    'downloadCurrentUserReceipt',
    'USER',
    5,
    60,
    'Comprovante financeiro; exige titularidade além do acesso ao arquivo.',
    'major-event-receipts/major-event-receipts.controller.ts',
    z.strictObject({ receiptId: id }),
  ),
  read(
    'downloadTicketPurchaseReceipt',
    'USER',
    5,
    60,
    'Comprovante de compra própria; não usa permissões de revisor.',
    'ticket-purchases/ticket-purchases.controller.ts',
    z.strictObject({ purchaseId: id }),
  ),
  read(
    'downloadUserEventFormImage',
    'USER',
    20,
    60,
    'Imagem vinculada a formulário com verificação de acesso atual.',
    'event-forms/event-forms.controller.ts',
    z.strictObject({ formId: id, imageId: id }),
  ),
  read(
    'downloadUserEventFormImageById',
    'USER',
    20,
    60,
    'Imagem permanente com a mesma política de acesso do formulário.',
    'event-forms/event-forms.controller.ts',
    z.strictObject({ imageId: id }),
  ),
  read(
    'downloadPublicSportsTeamLogo',
    'PUBLIC',
    20,
    60,
    'Imagem imutável somente de equipe publicamente visível.',
    'sports/logos/sports-team-logo.controller.ts',
    z.strictObject({ sportsTeamId: id, sha256: hash }),
  ),
  read(
    'downloadCurrentUserSportsTeamLogo',
    'USER',
    15,
    60,
    'Imagem atual de equipe representada pela pessoa.',
    'sports/logos/sports-team-logo.controller.ts',
    z.strictObject({ sportsTeamId: id, sha256: hash }),
  ),
  read(
    'publicSportsMatchOverlay',
    'PUBLIC',
    10,
    60,
    'Renderiza uma sobreposição de partida publicada.',
    'sports/overlays/sports-match-overlay.controller.ts',
    z.strictObject({ matchId: id, options: z.record(z.string().max(100), z.string().max(200)).default({}) }),
  ),
  read(
    'publicSportsMatchOverlayData',
    'PUBLIC',
    30,
    60,
    'Placar público compacto de uma única partida.',
    'sports/overlays/sports-match-overlay.controller.ts',
    z.strictObject({ matchId: id }),
  ),
  read(
    'downloadPublicCertificatePreview',
    'PUBLIC',
    10,
    60,
    'Imagem protegida pelo token de prévia da verificação pública.',
    'certificate/certificate-preview.controller.ts',
    z.strictObject({ certificateId: id, previewToken: z.string().min(1).max(4000) }),
  ),
  read(
    'downloadCurrentUserCertificateArchive',
    'USER',
    1,
    300,
    'Renderização de vários PDFs; preserva também o prazo global de arquivos da conta.',
    'current-user/certificates/certificates-download.controller.ts',
    // Each UUID takes 39 bytes in a compact JSON array. Keep the selection under the 64,000-byte input limit.
    z.strictObject({ certificateIds: z.array(z.uuid()).min(1).max(1600).optional() }),
  ),
  read(
    'validatePublicCertificatePdf',
    'PUBLIC',
    3,
    60,
    'Extração Poppler limitada a cinco MiB, com Turnstile e concorrência limitada.',
    'certificate/certificate-pdf-validation.controller.ts',
    z.strictObject({ uploadId: z.uuid(), turnstileToken: z.string().min(1).max(4000) }),
  ),
  read(
    'begin_user_pdf',
    'PUBLIC',
    2,
    300,
    `Admite até dois novos PDFs temporários por origem a cada 300 segundos. Cada PDF fica disponível por ${MCP_PDF_UPLOAD_TTL_SECONDS} segundos.`,
    'mcp/shared/read-uploads.ts',
    z.strictObject({
      sizeBytes: z
        .number()
        .int()
        .min(8)
        .max(5 * 1024 * 1024),
      sha256: hash,
    }),
  ),
  read(
    'append_user_pdf',
    'PUBLIC',
    120,
    60,
    'Transfere blocos de até 48 KiB para um PDF temporário.',
    'mcp/shared/read-uploads.ts',
    z.strictObject({
      uploadId: z.uuid(),
      offset: z
        .number()
        .int()
        .min(0)
        .max(5 * 1024 * 1024),
      base64: z.string().min(1).max(65536),
    }),
  ),
] as const;
