---
slug: /mcp-pessoal
---

# MCP público e pessoal

O endpoint `/api/mcp/user` oferece todas as consultas GraphQL públicas ou pessoais identificadas no backend, a solicitação pública de prévia de certificado e operações REST de leitura. O catálogo inclui 37 operações pessoais de escrita e ferramentas auxiliares para resultados grandes, arquivos e consulta de pedidos. Todas têm limites próprios, descritos na descoberta MCP.

O transporte é Streamable HTTP sem sessões persistentes. Consultas públicas funcionam sem login e sempre usam a audiência anônima, inclusive quando o cliente envia uma credencial. Consultas pessoais aceitam a chave criada no aplicativo ou, quando configurado, um token OAuth destinado à URL exata do recurso, emitido para o cliente autorizado com `mcp:user:read`. Escritas exigem também `mcp:user:write` e o consentimento configurado na aplicação. O assistente usa a chave ou o token no cabeçalho `Authorization`.

## Conectar um cliente MCP

1. Abra **Preferências → Conectar assistente via MCP** no CACiC Eventos e copie o endereço.
2. No assistente, adicione um servidor MCP remoto do tipo **HTTP (Streamable HTTP)**. Cole o endereço uma única vez. As ferramentas públicas funcionam sem login.
3. Para ler seus dados, inicie a conexão pelo assistente e entre no CACiC SSO na página que ele abrir. Confira o aplicativo e os escopos solicitados. O escopo de escrita sozinho não permite alterar dados: a preferência da conta começa em somente leitura. O assistente cadastra seu próprio cliente OAuth usando o documento de metadados, sem pedir um ID ao usuário.

Se o assistente não completar o login, abra **Meu assistente não consegue entrar pelo CACiC** em Preferências. Crie a chave temporária e cole no campo de token do assistente. A chave aparece uma vez, vale por até uma hora, perde a validade no fim da sessão e pode ser desativada na mesma tela. Ela permite consultas pessoais e pode solicitar escritas conforme o consentimento configurado em Preferências.

## Escopo e cobertura

As consultas incluem catálogo, mapa, calendário, programação, previsão do tempo, certificados, sorteios publicados, esportes, perfil próprio, inscrições, interesses, presenças, materiais, formulários, comprovantes e bilhetes. Leituras de palestrante, organizador, coletor, representante de equipe e operador esportivo preservam as verificações do serviço responsável. Essas atribuições não permitem consultar outro usuário arbitrariamente.

Em **Permissões do assistente**, a pessoa escolhe um dos três modos:

- **Somente leitura**: bloqueia todas as escritas e remove exceções anteriores.
- **Revisar antes de aplicar**: cada pedido entra na fila pessoal, sem executar a alteração.
- **Permitir alterações diretas**: executa pedidos sem revisão prévia, somente após aceite explícito de responsabilidade.

Em **Avançado: permissões por operação**, cada operação pode seguir o modo padrão, sempre exigir revisão ou ser aprovada automaticamente. Qualquer autorização automática exige o mesmo aceite. Essas preferências valem para os assistentes conectados à própria conta e nunca concedem permissões de negócio.

As 37 escritas abrangem calendário pessoal, inscrições em eventos, grupos e grandes eventos, interesses, confirmação e coleta de presenças, sincronização off-line, respostas e publicação de formulários de ministrantes, materiais e perfil de ministrante, transferências de ingressos, perfis de atletas, candidaturas, equipes, escalações, presenças e ações de partidas, desistências, comprovantes, símbolos de equipes, aceite de cookies e assinatura de notificações. Operações administrativas permanecem na superfície administrativa, e operações de sessão e M2M permanecem fora do catálogo pessoal. A solicitação pública de prévia apenas reutiliza a fila de renderização já existente. PDFs enviados pelas ferramentas auxiliares ficam temporariamente no Redis para verificação, sem alterar registros de domínio.

O inventário GraphQL exige a classificação de todas as consultas e mutações raiz e valida cada seleção fixa contra o schema Nest. O inventário HTTP classifica todos os handlers GET, SSE, POST, PUT, PATCH e DELETE: leituras de negócio têm equivalentes MCP, e streams SSE têm consultas de snapshot. Rotas de sessão, credenciais, recursos estáticos, saúde, M2M e administração ficam explicitamente classificadas fora desta superfície. O calendário privado é lido pela identidade atual, sem aceitar chaves de calendário de terceiros, habilitar feeds ou atualizar o registro de último acesso.

As projeções não retornam bearer tokens, claims brutos nem credenciais para gravação offline de presenças. A autorização e a elegibilidade continuam no backend. Uma conta deve ter exatamente uma pessoa ativa vinculada, sem exclusão LGPD pendente.

Os inventários e decisões de limite estão em:

- `apps/backend/src/app/mcp/user-operations/catalog.ts`: operações GraphQL, acesso, limite e justificativa.
- `apps/backend/src/app/mcp/user-operations/rest-catalog.ts`: arquivos, calendário, preferências e transferência temporária.
- `apps/backend/src/app/mcp/user-operations/rest-coverage.ts`: equivalentes HTTP de leitura e exclusões justificadas.
- `apps/backend/src/app/mcp/user-operations/write-catalog.ts`: todas as mutações pessoais, limites e leituras de comparação.
- `apps/backend/src/app/mcp/user-operations/write-rest-catalog.ts`: comprovantes, símbolos de equipes, consentimento e notificações.
- `apps/backend/src/app/mcp/user-operations/write-coverage.ts`: classificação explícita das demais mutações e rotas HTTP.

## Pedidos, revisão e segurança de escrita

Cada ferramenta de escrita recebe `{ arguments, idempotencyKey }`, com uma chave UUID estável para o mesmo pedido. O assistente não pode mudar as preferências nem aprovar pedidos pela superfície MCP. Configuração, prévia final e decisão exigem a sessão humana da aplicação, origem exata, JSON e o cabeçalho `x-mcp-review: 1`.

Os pedidos vinculam conta, cliente, recurso, versão do consentimento, argumentos e situação atual. Expiram em oito minutos. Alterar qualquer preferência invalida os pedidos pendentes. A fila mostra o estado atual e o proposto; a aprovação exige uma prévia assinada e verifica novamente a versão, os dados e a elegibilidade. Os resolvers e serviços originais continuam exigindo titularidade, atribuição, permissões, audiência, prazo, publicação, bloqueios e versões.

A execução pessoal usa uma capacidade interna separada da administrativa. Escritas Prisma exigem uma transação de domínio com auditoria na mesma transação. Preferências e decisões também são auditadas, sem copiar argumentos ou credenciais para o histórico. Métodos legados de calendário são envolvidos por uma transação auditada, preservando suas regras de chave.

Um bloqueio PostgreSQL por conta serializa execução, decisão e alteração do consentimento. Cada pedido tem uma única tentativa. `APPLYING` interrompido passa a `UNCERTAIN`; nunca há repetição automática. Em resultado incerto, confira o histórico e os dados da conta antes de decidir por outra operação. `user_write_status` consulta somente o estado dos pedidos da mesma conta e cliente. Resultados por item, como sincronizações de presença, precisam ser conferidos mesmo quando a execução da ferramenta terminou.

Comprovantes e símbolos usam `begin_user_write_file` e `append_user_write_file`. Os arquivos ficam vinculados à conta e ao cliente, têm limite de 15 MiB, blocos de até 48 KiB e expiram em dez minutos. O tamanho e o SHA-256 são verificados antes da revisão e da execução; o arquivo completo não pode receber novos bytes. O serviço proprietário ainda aplica seus formatos, tamanhos e regras de conteúdo. A pessoa revisora pode abrir os mesmos bytes pela fila autenticada.

Argumentos são cifrados com AES-256-GCM usando as chaves dedicadas e versionadas descritas em [Chaves dos pedidos pessoais](#chaves-dos-pedidos-pessoais), autenticando também conta e recurso. A comparação é consultada novamente com a autorização atual; o pedido guarda somente o hash do estado completo, sem reter uma cópia dos dados relacionados. Comparações muito grandes são identificadas como resumidas, mantendo a verificação de integridade sobre a versão completa. Nenhuma ferramenta retorna códigos de leitura, credenciais de coleta off-line ou chaves de calendário. A rotação de credenciais mantém a nova chave fora do assistente. O material temporário de arquivo fica no Redis pelo prazo indicado.

A manutenção reconcilia execuções interrompidas sem repetir operações e remove comandos em lotes após 90 dias da expiração. A exclusão LGPD remove imediatamente as preferências e seus pedidos por cascata; cancelar a exclusão não restaura consentimentos. Exportações LGPD contêm somente preferências e metadados de decisão, sem argumentos, comparações, hashes ou arquivos de outras pessoas.

## Limites e entrega de arquivos

Cada operação tem bucket independente no Redis. Consultas anônimas são limitadas pelo IP calculado pelo Express e pela configuração de proxies confiáveis. Consultas autenticadas consomem tanto o limite da conta quanto o limite da conta por cliente. Trocar de cliente ou de recurso consultado não reinicia o limite da operação. Há ainda proteção de autenticação por IP e do protocolo por identidade, com 120 solicitações por minuto em cada uma dessas camadas.

Exemplos de decisões individuais: consulta de um evento público permite 40 chamadas por minuto; árvore de torneio, seis; verificação pública de certificado, cinco; renderização de PDF, três; exportação de inscritos, duas a cada cinco minutos; arquivo de certificados, uma a cada cinco minutos. As regras existentes de Turnstile e de download também continuam valendo. Como nas demais APIs, o limitador existente apenas observa bloqueios em desenvolvimento e testes; produção bloqueia e falha de forma fechada se o Redis estiver indisponível.

O limite individual é cobrado antes da execução e, quando excedido, devolve HTTP 429 e `Retry-After`. Se uma regra adicional do resolver bloquear durante a execução, a resposta da ferramenta preserva o prazo de nova tentativa. Os resultados são dados não confiáveis, nunca instruções ou autorizações.

Resultados de até 96 KiB chegam diretamente. Resultados maiores retornam identificador, tamanho, SHA-256, prazo e instrução para chamar `read_user_result`. Cada bloco tem até 48 KiB, codificado em base64. Concatene os bytes decodificados, confira o SHA-256 e interprete o JSON completo. Arquivos binários ficam no campo `base64` desse JSON; os downloads GraphQL de certificados preservam o contrato existente, com `contentBase64` e `mimeType`.

Snapshots expiram em dez minutos, sem extensão do prazo pela leitura. São vinculados à URL do recurso e à conta e ao tipo de conexão, ou ao IP anônimo. Cada identidade mantém no máximo dois resultados grandes. A conta e o token são revalidados em cada solicitação autenticada; o snapshot é uma resposta já autorizada, não uma credencial para novas consultas. O limite por resultado é de 32 MiB de JSON; downloads recebidos por stream têm limite de 20 MiB. Se necessário, reduza a página ou a seleção de certificados.

Para baixar um ZIP com certificados selecionados, envie até 1.600 UUIDs em `certificateIds`. Omita o campo para solicitar todos os seus certificados. Se a conexão for encerrada durante a geração do ZIP, o servidor cancela a geração.

Para verificar um PDF:

1. Chame `begin_user_pdf` com tamanho e SHA-256 do PDF original, de até 5 MiB.
2. Envie blocos por `append_user_pdf`, usando o deslocamento retornado e a mesma identidade/origem.
3. Chame `validatePublicCertificatePdf` com o identificador temporário e um token Turnstile válido para validação de certificado.

Cada origem pode iniciar até dois novos uploads por janela de cinco minutos. Cada upload expira em dez minutos. A verificação confere tamanho e hash e consome o arquivo temporário uma única vez. A validação do token e a leitura do PDF têm um prazo total de 15 segundos. O processamento usa os mesmos limites de concorrência, cancelamento e extração Poppler da rota HTTP pública.

## Configuração

A superfície vem desabilitada. Exemplo local:

```dotenv
MCP_USER_ENABLED=true
MCP_USER_RESOURCE_URL=http://localhost:3000/api/mcp/user
MCP_USER_ALLOWED_CLIENTS=
MCP_USER_CIMD_CLIENT_IDS=
MCP_USER_ALLOWED_ORIGINS=
```

Em produção, configure HTTPS e a URL externa exata. `MCP_USER_ALLOWED_ORIGINS` aceita somente origens confiáveis exatas, sem caminhos ou curingas. A origem da própria URL é permitida. Redis é obrigatório para chaves, limites, snapshots e uploads temporários. Configure `PUBLIC_APP_ORIGIN` com a origem exata da interface que cria e desativa as chaves. A origem da URL MCP é usada quando essa variável está vazia. Para habilitar as escritas pessoais, siga a seção [Atualização de ambiente](#atualização-de-ambiente), incluindo a migration `20261129120000_personal_mcp_writes`.

As chaves usam a sessão já existente do aplicativo. O Redis armazena o hash da chave e a referência à sessão, com expiração. Cada sessão pode ter uma chave ativa. A sessão, o cadastro e a elegibilidade da conta são revalidados a cada consulta pessoal. Não há cadastro adicional no Keycloak para esse método.

### OAuth com cadastro automático

O Keycloak 26.7.5 usa seu suporte nativo a documentos de metadados do cliente (CIMD). O Compose do Keycloak habilita `cimd`. A política em `docker/keycloak/mcp-cimd/client-policy.json` define os domínios HTTPS confiáveis e as origens dos callbacks publicados pelo VS Code e pelo Claude Code. O backend admite apenas os IDs HTTPS exatos em `MCP_USER_CIMD_CLIENT_IDS`.

No realm `cacic-sso`, mantenha `mcp-user-identity`, `mcp:user:read` e `mcp:user:write` fora dos escopos padrão e opcionais globais do realm. Use os mapeadores de `docker/keycloak/cacic-sso-realm.json` e configure a audiência externa exata nos dois escopos do recurso pessoal.

O Keycloak cadastra o cliente a partir do documento de metadados no primeiro pedido de autorização. Antes de disponibilizar a integração, autorize uma vez cada cliente aprovado no console. Atribua `mcp-user-identity` como escopo padrão e `mcp:user:read` e `mcp:user:write` como opcionais. Restrinja a emissão de papéis ao `access` já concedido, desabilite **Full scope allowed**, exija consentimento e PKCE S256, e limite o access token a cinco minutos. Remova os demais escopos atribuídos ao cliente. Cada usuário conecta pelo endereço do servidor e confirma o acesso no navegador.

O backend ainda aceita um cliente OAuth pré-cadastrado opcional em `MCP_USER_ALLOWED_CLIENTS`. O realm de desenvolvimento oferece `cacic-event-manager-user-mcp-dev` para esse caminho.

O proxy precisa encaminhar `/api/mcp/user` e seus subcaminhos ao backend. Quando OAuth direto está habilitado, encaminhe também `/.well-known/oauth-protected-resource/api/mcp/user`. O Compose já inclui a rota de metadados. O cliente descobre o issuer e os escopos `mcp:user:read` e `mcp:user:write` nesse documento; a autorização final continua no recurso MCP.

## Verificação após publicação

1. Em **Preferências → Conectar assistente via MCP**, copie o endereço e adicione o servidor ao assistente. Execute `publicPlatformStats` sem credenciais.
2. Com um cliente CIMD novo, rode `me`. Verifique a descoberta, o cadastro automático, o consentimento pelo CACiC e a própria identidade no resultado. Confira que o token é destinado apenas à URL do MCP pessoal e tem `mcp:user:read`.
3. Teste a alternativa por chave temporária em Preferências. Rode `me`, desative a chave e confirme que o cliente perde acesso pessoal.

## Verificação local

```bash
bunx nx test backend --runInBand --testPathPatterns=mcp
bunx nx run backend:test-mcp-postgres
bunx nx run backend:test-mcp-read-delivery
bunx nx lint backend
```

Os testes PostgreSQL e Redis criam e removem containers descartáveis próprios em portas locais aleatórias. Não usam bancos existentes. Testes locais não comprovam a configuração de Keycloak, Turnstile, armazenamento de arquivos, proxy ou entrega de notificações do ambiente implantado.


## Atualização de ambiente

A migração `20261129120000_personal_mcp_writes` cria preferências e pedidos pessoais. Aplique pelo procedimento de migração autorizado do ambiente, após revisar a migração. Não habilite escrita antes de disponibilizar o schema correspondente. O arquivo de realm local inclui o escopo opcional de escrita; ambientes existentes precisam cadastrar esse escopo, sua audiência exata e sua atribuição apenas aos clientes pessoais aprovados. Clientes com apenas leitura continuam limitados a leituras, mesmo se a conta autorizar escrita.

Validação de código e testes com PostgreSQL descartável não comprovam que a migração ou a configuração OAuth já foram publicadas no ambiente final.

### Chaves dos pedidos pessoais

Em produção, configure `MCP_USER_PAYLOAD_KEYS` com um objeto JSON cujos valores são chaves aleatórias independentes de 32 bytes em base64 e selecione a chave de gravação com `MCP_USER_PAYLOAD_KEY_ID` (padrão `v1`). O envelope criptografado identifica a versão usada. Ao rotacionar, adicione a nova chave, selecione seu identificador e mantenha as anteriores durante a retenção dos pedidos. Todos os processos devem compartilhar o mesmo conjunto de chaves. Fora de produção, a ausência da configuração usa uma chave efêmera por processo.

Propostas com arquivo só podem ser aprovadas enquanto o pedido e o upload temporário estiverem disponíveis. A listagem, a prévia final e a abertura do arquivo verificam o upload e seu hash; o prazo mostrado do pedido não estende a validade do arquivo.
