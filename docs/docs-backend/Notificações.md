# Notificações

O sistema usa notificações automáticas para avisar usuários sobre mudanças relevantes. Não existe ferramenta de envio manual em massa.

## Onde fica o código

Os principais pontos de manutenção são:

- `apps/backend/src/app/notifications`;
- `apps/backend/src/app/event-forms/event-form-notification.service.ts`;
- `apps/backend/src/app/event-forms/event-forms.scheduler.ts`;
- serviços de inscrição, certificado e presença que chamam `NovuNotificationsService`;
- `apps/public/src/app/tabs/notifications`;
- `apps/public/src/app/feature-flags/public-feature-flags.ts`.

## Novu

Novu é usado para inbox, push e disparos de workflows quando estiver configurado.

As variáveis principais são:

| Variável | Uso |
| --- | --- |
| `NOVU_SECURE_MODE_ENABLED` | Ativa sessões assinadas e disparos pelo backend. |
| `NOVU_SECRET_KEY` | Assina o `subscriberId` e autoriza disparos na API. |
| `NOVU_API_URL` | Endpoint da API Novu. |
| `NOVU_APPLICATION_IDENTIFIER` | Identificador usado pela inbox no navegador. |
| `NOVU_CLIENT_API_URL`, `NOVU_CLIENT_SOCKET_URL`, `NOVU_CLIENT_SOCKET_PATH` | Endpoints do SDK quando a instalação não usa os padrões. |
| `NOVU_PUSH_INTEGRATION_IDENTIFIER`, `NOVU_VAPID_PUBLIC_KEY` | Configuração de push. |
| `NOVU_VAPID_PRIVATE_KEY`, `NOVU_VAPID_SUBJECT` | Chave privada VAPID e contato do remetente (`mailto:` ou URL HTTPS). |
| `NOVU_PUSH_WEBHOOK_SECRET` | Segredo HMAC compartilhado com a integração Push Webhook da Novu. |

## Web Push

O app público usa o service worker Workbox em `/app/` para receber Web Push, inclusive quando a PWA está fechada. O navegador registra a assinatura no endpoint autenticado `POST /api/notifications/push-subscription`. O backend guarda até 20 assinaturas por pessoa no Redis, renova cada uma ao abrir o app e descarta assinaturas sem renovação após 90 dias. A Novu recebe um identificador de roteamento por assinante. Os endereços e as chaves de criptografia dos navegadores ficam no backend.

Falhas temporárias de qualquer assinatura fazem o webhook retornar erro para permitir nova tentativa. O Redis registra os envios concluídos por mensagem e assinatura durante sete dias, evitando reenviá-los nas tentativas seguintes. Respostas 404 e 410 removem a assinatura encerrada. Os endpoints aceitos incluem FCM, Mozilla, Apple e WNS (`*.notify.windows.com`). Se a identidade da sessão não puder ser persistida no navegador, o push fica desativado nessa conexão, enquanto a inbox e seu contador continuam disponíveis.

1. Gere um par VAPID por ambiente com `bunx web-push generate-vapid-keys`. Configure o par, o contato e o segredo HMAC no backend. Use Redis persistente para manter as assinaturas entre reinícios.
2. Na Novu, adicione uma integração [Push Webhook](https://docs.novu.co/platform/integrations/push/push-webhook) para o ambiente. Informe o endereço público HTTPS do backend seguido de `/api/notifications/push-webhook` e o mesmo segredo HMAC. Configure o identificador dessa integração em `NOVU_PUSH_INTEGRATION_IDENTIFIER`.
3. Após publicar o backend e o app, abra a PWA no Android Chrome com um assinante sintético, permita notificações e dispare um workflow com a PWA fechada. Confira o aviso, o destino ao tocar e a troca de conta no mesmo navegador. Após validar, desative a integração FCM legada no mesmo ambiente.

O webhook autentica a assinatura do corpo da requisição e usa o destinatário informado pela Novu. O worker só mostra e abre o aviso quando esse destinatário corresponde ao assinante ativo. Ao sair ou trocar de conta, o navegador cancela a própria assinatura. O backend remove assinaturas que retornam HTTP 404 ou 410. Se o navegador já permitiu notificações, reabra o app para registrar a assinatura no novo provedor. A área administrativa pode reutilizar o worker depois que ele for instalado pelo app público.

## Identidade do assinante

O `subscriberId` deve ser estável.

Para pessoas vinculadas, o serviço prefere `userId` ou o usuário associado. Quando não houver usuário, pode usar e-mail ou o próprio registro de pessoa como fallback operacional.

Evite trocar a estratégia sem planejar migração, porque isso cria caixas de notificação separadas para a mesma pessoa.

## Workflows

Os identificadores são contratos versionados no catálogo `apps/backend/src/app/notifications/novu-workflow-identifiers.ts`. Development e Production devem publicar os mesmos identificadores; as credenciais selecionam o ambiente. Alterações nesses contratos devem atualizar o catálogo, os testes e os workflows no Novu em conjunto.
### Alterações na programação

A alteração e a intenção de notificar são persistidas na mesma transação. A fila `event-schedule-change` é exclusiva para avisos de programação. O backend consulta as pendências no PostgreSQL a cada 30 segundos e volta a enfileirar o trabalho após falhas ou perda de dados no Redis. O registro permanece pendente até a confirmação do Novu para todos os destinatários elegíveis. Antes de enviar um aviso de reagendamento, o processador verifica se a pessoa ainda tem uma mudança de horário para conferir.

A transação também registra as atualizações pendentes de busca, sitemap, presença on-line e catálogo em tempo real. No cancelamento, inclui a atividade substituta, as pessoas afetadas e os resultados de formulários que precisam ser atualizados. O processador retoma essas atualizações mesmo após uma reinicialização. Para enviar avisos de cancelamento, consulta a lista registrada e verifica se cada pessoa ainda pode ver a atividade, inclusive se o grande evento associado continua publicado. A unificação de pessoas mantém os avisos vinculados à pessoa ativa. Em caso de reversão, os avisos transferidos voltam ao cadastro de origem.

Publique o workflow **event-schedule-changed** como **Critical** em cada ambiente, com In-App e Push. Use `title`, `body`, `actionLabel` e `redirectUrl` do payload. O destino é `/app/schedule-changes`. O identificador de transação combina evento, revisão e assinante para o rastreamento e a deduplicação pelo Novu. Uma falha parcial pode repetir solicitações já aceitas, e a deduplicação depende do processamento do Novu. Consulte a [documentação do Novu sobre reenvio de eventos](https://docs.novu.co/guides/analytics/databricks).

### Configuração dos templates

Cada workflow usa primeiro um passo **In-App** e depois um passo **Push**, com Novu Inbox e a integração Push Webhook ativos no mesmo ambiente. Os workflows opcionais permitem que a pessoa altere suas preferências por canal.

Na API v2 do Novu, configure `preferences.workflow.all` com `enabled: true` e `readOnly: true` para esses workflows. Se houver um override em `preferences.user`, mantenha também `all.enabled: true` e `all.readOnly: true` nesse override. A resposta de consulta apresenta os valores padrão em `preferences.default`. Essa configuração marca o workflow como crítico e impede que preferências individuais ou globais suprimam os avisos obrigatórios. A entrega push ainda depende da permissão do navegador e de um dispositivo registrado.

A interface compartilhada mantém esses avisos fora da lista de preferências e respeita também `workflow.critical` enviado pelo Novu para outros workflows. A listagem usa o filtro padrão do SDK, que exclui workflows críticos; a proteção local também oculta os identificadores obrigatórios quando a configuração remota ainda não tiver sido aplicada. Mantenha essa configuração alinhada com a proteção local em `libs/shared-notifications-angular/src/lib/notification-preferences.ts`.

Mantenha a sanitização de conteúdo ativa. O schema deve exigir `title`, `body` e `redirectUrl`, além de `actionLabel` nos workflows com botão. Permita propriedades adicionais para os metadados específicos de cada notificação. Não configure `redirectUrl` como URI absoluta: o backend usa caminhos relativos do aplicativo.

Crie e valide os workflows em Development antes de sincronizá-los para Production. A publicação deve incluir apenas os workflows desejados, preservando os demais recursos do ambiente. Uma prévia valida o conteúdo, mas a verificação do caminho relativo exige consultar uma mensagem entregue a um assinante de teste. Use um assinante sintético sem tokens de dispositivo para verificar a caixa de entrada sem enviar push a pessoas reais.

## Disparo

Disparos devem ser idempotentes no serviço de domínio quando o evento de negócio puder repetir-se.

Exemplo: formulários de evento usam `lastNotifiedAt` no vínculo para evitar avisos duplicados. Se o Novu falhar, o vínculo volta ao estado não notificado para permitir nova tentativa.

## Falhas

Falhas de Novu não devem confirmar uma operação de negócio que não aconteceu, mas também não devem impedir fluxos principais quando a notificação é complementar.

O serviço deve registrar:

- falha HTTP;
- resposta não reconhecida;
- timeout;
- erro de configuração;
- destinatário sem identificador estável.

## Privacidade

Payloads de notificação devem conter somente o necessário para a mensagem.

Não inclua respostas de formulários, documentos, comprovantes, tokens de calendário, links privados ou dados sensíveis. Quando a pessoa precisar ver detalhes, envie apenas um link para uma tela autenticada.

## Interface pública

As notificações de informações para inscritos usam um identificador estável por evento e revisão. Novos avisos têm até cinco tentativas, com espera exponencial a partir de 30 segundos. Uma falha definitiva só pode ser reenviada por uma solicitação explícita da organização, após cinco minutos da última falha. Esse reenvio preserva o contador de tentativas e concede uma única tentativa adicional. Jobs pendentes, em processamento ou concluídos não são reenviados. O identificador de transação do Novu permanece estável para evitar duplicatas entre destinatários já notificados.

A aba de notificações do app público depende de autenticação, feature flag e sessão Novu válida.

Se a sessão não puder ser criada, a interface deve mostrar indisponibilidade sem vazar detalhes de configuração.

Na auditoria dos avisos manuais aprovados via MCP, cada gravação relê a atribuição persistida dentro da transação. Uma trava compartilhada com a limpeza LGPD impede copiar a identidade antiga do aprovador depois da anonimização.
