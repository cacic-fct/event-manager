---
slug: /mcp-pessoal
---

# MCP público e pessoal

O endpoint `/api/mcp/user` oferece todas as consultas GraphQL públicas ou pessoais identificadas no backend, a solicitação pública de prévia de certificado e operações REST de leitura. Três ferramentas auxiliares entregam resultados grandes e recebem PDFs temporários. O catálogo possui 101 ferramentas, cada uma com limite próprio, descrito na descoberta MCP.

O transporte é Streamable HTTP sem sessões persistentes. Consultas públicas funcionam sem login e sempre usam a audiência anônima, inclusive quando o cliente envia uma credencial. Consultas pessoais aceitam a chave criada no aplicativo ou, quando configurado, um token OAuth destinado à URL exata do recurso, emitido para o cliente autorizado com `mcp:user:read`. O assistente usa a chave ou o token no cabeçalho `Authorization`.

## Conectar um cliente MCP

1. Abra **Preferências → Conectar assistente via MCP** no CACiC Eventos e copie o endereço.
2. No assistente, adicione um servidor MCP remoto do tipo **HTTP (Streamable HTTP)**. Cole o endereço uma única vez. As ferramentas públicas funcionam sem login.
3. Para ler seus dados, inicie a conexão pelo assistente e entre no CACiC na página que ele abrir. Confira o aplicativo e conceda o acesso de leitura. O assistente cadastra seu próprio cliente OAuth usando o documento de metadados, sem pedir um ID ao usuário.

Se o assistente não completar o login, abra **Meu assistente não consegue entrar pelo CACiC** em Preferências. Crie a chave temporária e cole no campo de token do assistente. A chave aparece uma vez, vale por até uma hora, perde a validade no fim da sessão e pode ser desativada na mesma tela.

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
MCP_USER_CIMD_CLIENT_IDS=
MCP_USER_ALLOWED_ORIGINS=
```

Em produção, configure HTTPS e a URL externa exata. `MCP_USER_ALLOWED_ORIGINS` aceita somente origens confiáveis exatas, sem caminhos ou curingas. A origem da própria URL é permitida. Redis é obrigatório para chaves, limites, snapshots e uploads temporários. Configure `PUBLIC_APP_ORIGIN` com a origem exata da interface que cria e desativa as chaves. A origem da URL MCP é usada quando essa variável está vazia. Não é necessária migration para esta implementação.

As chaves usam a sessão já existente do aplicativo. O Redis armazena o hash da chave e a referência à sessão, com expiração. Cada sessão pode ter uma chave ativa. A sessão, o cadastro e a elegibilidade da conta são revalidados a cada consulta pessoal. Não há cadastro adicional no Keycloak para esse método.

### OAuth com cadastro automático

O Keycloak 26.7.5 usa seu suporte nativo a documentos de metadados do cliente (CIMD). O Compose do Keycloak habilita `cimd`. A política em `docker/keycloak/mcp-cimd/client-policy.json` define os domínios HTTPS confiáveis e as origens dos callbacks publicados pelo VS Code e pelo Claude Code. O backend admite apenas os IDs HTTPS exatos em `MCP_USER_CIMD_CLIENT_IDS`.

No realm `cacic-sso`, mantenha `mcp-user-identity` e `mcp:user:read` fora dos escopos padrão e opcionais globais do realm. Use os mapeadores de `docker/keycloak/cacic-sso-realm.json` e configure a audiência externa exata em `mcp:user:read`.

O Keycloak cadastra o cliente a partir do documento de metadados no primeiro pedido de autorização. Antes de disponibilizar a integração, autorize uma vez cada cliente aprovado no console. Atribua `mcp-user-identity` como escopo padrão e `mcp:user:read` como opcional. Restrinja a emissão de papéis ao `access` já concedido, desabilite **Full scope allowed**, exija consentimento e PKCE S256, e limite o access token a cinco minutos. Remova os demais escopos atribuídos ao cliente. Cada usuário conecta pelo endereço do servidor e confirma o acesso no navegador.

O backend ainda aceita um cliente OAuth pré-cadastrado opcional em `MCP_USER_ALLOWED_CLIENTS`. O realm de desenvolvimento oferece `cacic-event-manager-user-mcp-dev` para esse caminho.

O proxy precisa encaminhar `/api/mcp/user` e seus subcaminhos ao backend. Quando OAuth direto está habilitado, encaminhe também `/.well-known/oauth-protected-resource/api/mcp/user`. O Compose já inclui a rota de metadados. O cliente descobre o issuer e `mcp:user:read` nesse documento; a autorização final continua no recurso MCP.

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
