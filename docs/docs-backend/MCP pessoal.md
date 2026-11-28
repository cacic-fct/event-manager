---
slug: /mcp-pessoal
---

# MCP público e pessoal

O endpoint `/api/mcp/user` oferece todas as consultas GraphQL públicas ou pessoais identificadas no backend, a solicitação pública de prévia de certificado e operações REST de leitura. Três ferramentas auxiliares entregam resultados grandes e recebem PDFs temporários. O catálogo possui 101 ferramentas, cada uma com limite próprio, descrito na descoberta MCP.

O transporte é Streamable HTTP sem sessões persistentes. Consultas públicas funcionam sem login e sempre usam a audiência anônima, inclusive quando o cliente envia uma credencial. Consultas pessoais aceitam a chave criada no aplicativo ou, quando configurado, um token OAuth destinado à URL exata do recurso, emitido para o cliente autorizado com `mcp:user:read`. O assistente usa a chave ou o token no cabeçalho `Authorization`.

## Conectar um cliente MCP

1. Abra **Preferências → Conectar assistente via MCP** no CACiC Eventos e copie o endereço do servidor.
2. No seu assistente, adicione um servidor MCP remoto do tipo **HTTP (Streamable HTTP)** e cole o endereço. Com isso, o assistente já pode consultar informações públicas.
3. Para consultar suas inscrições, presenças e certificados, entre na sua conta e escolha **Criar chave de acesso**. Copie a chave para o campo de token do assistente. Se ele pedir um cabeçalho de autorização, a tela também oferece o valor completo para copiar.

A chave dá acesso somente às ferramentas de leitura do MCP pessoal. Ela fica visível uma vez, vale por até 24 horas e perde a validade ao sair da sessão em que foi criada. Use **Desativar chave** para cortar o acesso antes disso. Se quiser conferir qual conta está conectada, peça ao assistente para consultar seu perfil com a ferramenta `me`.

O fluxo de chave funciona com clientes Streamable HTTP que aceitam um token ou o cabeçalho `Authorization: Bearer <chave>`. Quando o ambiente oferece OAuth direto, a tela também mostra o único ID já configurado para clientes compatíveis com esse método.

## Escopo e cobertura

As consultas incluem catálogo, mapa, calendário, programação, previsão do tempo, certificados, sorteios publicados, esportes, perfil próprio, inscrições, interesses, presenças, materiais, formulários, comprovantes e bilhetes. Leituras de palestrante, organizador, coletor, representante de equipe e operador esportivo preservam as verificações do serviço responsável. Essas atribuições não permitem consultar outro usuário arbitrariamente.

Operações de inscrição, confirmação de presença, alteração de perfil, transferência de bilhete e outras alterações de domínio não estão disponíveis. A solicitação pública de prévia apenas reutiliza a fila de renderização já existente. PDFs enviados pelas ferramentas auxiliares ficam temporariamente no Redis para verificação, sem alterar registros de domínio.

O inventário GraphQL exige a classificação de todas as consultas raiz e valida cada seleção fixa contra o schema Nest. O inventário HTTP classifica todos os handlers GET, SSE e POST: leituras de negócio têm equivalentes MCP, e streams SSE têm consultas de snapshot. Rotas de sessão, credenciais, recursos estáticos, saúde, M2M e administração ficam explicitamente classificadas fora desta superfície. O calendário privado é lido pela identidade atual, sem aceitar chaves de calendário de terceiros, habilitar feeds ou atualizar o registro de último acesso.

As projeções não retornam bearer tokens, claims brutos nem credenciais para gravação offline de presenças. A autorização e a elegibilidade continuam no backend. Uma conta deve ter exatamente uma pessoa ativa vinculada, sem exclusão LGPD pendente.

Os inventários e decisões de limite estão em:

- `apps/backend/src/app/mcp/user-operations/catalog.ts`: operações GraphQL, acesso, limite e justificativa.
- `apps/backend/src/app/mcp/user-operations/rest-catalog.ts`: arquivos, calendário, preferências e transferência temporária.
- `apps/backend/src/app/mcp/user-operations/rest-coverage.ts`: equivalentes HTTP e exclusões justificadas.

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
MCP_USER_ALLOWED_ORIGINS=
```

Em produção, configure HTTPS e a URL externa exata. `MCP_USER_ALLOWED_ORIGINS` aceita somente origens confiáveis exatas, sem caminhos ou curingas. A origem da própria URL é permitida. Redis é obrigatório para chaves, limites, snapshots e uploads temporários. Configure `PUBLIC_APP_ORIGIN` com a origem exata da interface que cria e desativa as chaves. A origem da URL MCP é usada quando essa variável está vazia. Não é necessária migration para esta implementação.

As chaves usam a sessão já existente do aplicativo. O Redis armazena o hash da chave e a referência à sessão, com expiração. Cada sessão pode ter uma chave ativa. A sessão, o cadastro e a elegibilidade da conta são revalidados a cada consulta pessoal. Não há cadastro adicional no Keycloak para esse método.

Para habilitar OAuth direto, informe exatamente um ID em `MCP_USER_ALLOWED_CLIENTS`. O realm local contém `cacic-event-manager-user-mcp-dev`, com Authorization Code, PKCE S256, consentimento, token de até 300 segundos, identidade mínima e scope opcional `mcp:user:read`. O cliente pessoal permite mapear o papel `access` do CACiC Eventos quando já concedido à conta. O audience mapper aponta somente para `http://localhost:3000/api/mcp/user`. Esse arquivo configura um realm novo; não altera automaticamente um Keycloak existente.

Para configurar outro ambiente, siga o procedimento de cliente dedicado em [MCP administrativo](MCP%20administrativo.md), substituindo o cliente, a audiência e o scope pelos valores pessoais. Limite o mapeamento de papéis do cliente pessoal a `access` em `cacic-event-manager`. Reserve os scopes de propostas para o cliente administrativo. Registre apenas os callbacks exatos usados pelo cliente real. A configuração do issuer, sessão humana, onboarding e validação JWT reutiliza a implementação administrativa.

O proxy precisa encaminhar `/api/mcp/user` e seus subcaminhos ao backend. Quando OAuth direto está habilitado, encaminhe também `/.well-known/oauth-protected-resource/api/mcp/user`. O Compose já inclui a rota de metadados. O cliente descobre o issuer e `mcp:user:read` nesse documento; a autorização final continua no recurso MCP.

## Verificação após publicação

1. Em **Preferências → Conectar assistente via MCP**, copie o endereço, adicione o servidor ao cliente e execute `publicPlatformStats` sem credenciais.
2. Entre no CACiC Eventos, gere uma chave e configure o cliente. Rode `me` e confirme a própria identidade. Para verificar concessões, compare o resultado de `evaluateCurrentUserPermissions` com o aplicativo para a mesma conta.
3. Desative a chave no aplicativo e confirme que o cliente perde o acesso pessoal. Verifique também que as ferramentas públicas funcionam com a configuração sem credenciais.
4. Se o ambiente oferece OAuth direto, abra os metadados do recurso, confira o emissor, a URL externa e `mcp:user:read`. Repita `me` com o cliente configurado para testar login e consentimento.

## Verificação local

```bash
bunx nx test backend --runInBand --testPathPatterns=mcp
bunx nx run backend:test-mcp-postgres
bunx nx run backend:test-mcp-read-delivery
bunx nx lint backend
```

Os testes PostgreSQL e Redis criam e removem containers descartáveis próprios em portas locais aleatórias. Não usam bancos existentes. Testes locais não comprovam a configuração de Keycloak, Turnstile, armazenamento de arquivos, proxy ou entrega de notificações do ambiente implantado.
