const fieldLabels: Readonly<Record<string, string>> = {
  input: 'Dados da solicitação',
  data: 'Dados',
  id: 'Identificador',
  name: 'Nome',
  title: 'Título',
  description: 'Descrição',
  enabled: 'Ativo',
  eventId: 'Evento',
  eventGroupId: 'Grupo de eventos',
  majorEventId: 'Grande evento',
  teamId: 'Equipe',
  matchId: 'Partida',
  formId: 'Formulário',
  status: 'Situação',
  target: 'Destino',
  fileName: 'Nome do arquivo',
  contentType: 'Tipo do arquivo',
  score: 'Pontuação',
  filename: 'Nome do arquivo',
  file: 'Arquivo',
  uploadId: 'Identificador do envio',
  mimeType: 'Tipo do arquivo',
  sizeBytes: 'Tamanho em bytes',
  sha256: 'Integridade do arquivo',
  field: 'Campo',
  expiresAt: 'Expira em',
  updatedAt: 'Atualizado em',
  createdAt: 'Criado em',
  disabledAt: 'Desativado em',
  disabledReason: 'Motivo da desativação',
  rotatedAt: 'Chave renovada em',
  pendingReview: 'Em revisão',
  answers: 'Respostas',
  links: 'Links',
  releaseAfterEvent: 'Liberar após o evento',
  targetId: 'Destino',
  targetType: 'Tipo de destino',
  registrationId: 'Inscrição',
  tournamentId: 'Torneio',
  ticketId: 'Ingresso',
  transferId: 'Transferência',
  notes: 'Observações',
  interested: 'Tenho interesse',
  defaultRedirect: 'Página inicial',
  value: 'Valor',
  reason: 'Motivo',
  operation: 'Operação',
  message: 'Mensagem',
};

const privateField =
  /token|password|secret|credential|authorizationHeader|cookie|base64|aztecPayload|scannerCode|feedPath|accessKey|privateKey/i;

export function reviewValue(value: unknown, depth = 0): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (typeof value !== 'object') return String(value);
  const indent = '  '.repeat(depth);
  if (Array.isArray(value)) {
    if (!value.length) return 'Lista vazia';
    return value
      .map((item, index) => {
        const text = reviewValue(item, depth + 1) ?? 'Sem valor';
        return indent + (index + 1) + '. ' + text;
      })
      .join('\n');
  }
  const lines = Object.entries(value).map(([key, item]) => {
    const label = fieldLabels[key] ?? key;
    if (privateField.test(key)) return indent + label + ': conteúdo protegido';
    const nested = item !== null && typeof item === 'object';
    return indent + label + (nested ? '\n' : ': ') + (reviewValue(item, depth + 1) ?? 'Sem valor');
  });
  return lines.length ? lines.join('\n') : null;
}
