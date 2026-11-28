# Gmail — etapa 3.2.5

Este documento registra a entrega 3.2.5. A continuação 3.3–3.7 está em [GMAIL_SMART_INBOX.md](GMAIL_SMART_INBOX.md).

Implementação validada em 27/11/2026. Esta entrega cobre sincronização e persistência; não inicia processamento por IA (3.3).

## Componentes e responsabilidades

- `GmailReaderService`: leituras OAuth, timeout de 15 segundos por tentativa, até três tentativas para erros transitórios, backoff exponencial com jitter. O retry automático do SDK é desabilitado.
- `GmailService`: mantém a integração OAuth existente; o transporte também tem timeout de 15 segundos para que a renovação do token não fique sem limite de espera.
- `GmailApiError`: classifica falhas sem guardar o erro original, que pode conter tokens.
- `GmailSyncEngine`: estado, lease compartilhado, checkpoints, persistência transacional, reconciliação e recuperação.
- `GmailSyncService` e `GmailBootstrapService`: fachadas dos endpoints existentes; ambas enfileiram o mesmo fluxo.
- `GmailSyncWorker`: consulta a fila durável no PostgreSQL a cada segundo, executa no máximo duas contas simultâneas por processo e aguarda os lotes ativos ao encerrar.

O fechamento do Prisma ocorre no hook `onApplicationShutdown`, depois que o worker conclui `onModuleDestroy`. Assim, os lotes podem persistir seus checkpoints antes de fechar as conexões.

O Redis do Docker Compose continua disponível, mas não havia cliente Redis, BullMQ ou fila implementados. A fila desta etapa usa uma linha por conta em `GmailSyncState`. A mesma transação controla checkpoints e estado do trabalho, sem uma escrita dupla entre banco e broker. Não houve adição de dependências. A concorrência entre processos é limitada a um lote por conta; o limite de duas contas é por processo.

## Fluxo e invariantes

```mermaid
stateDiagram-v2
    [*] --> NOT_STARTED
    NOT_STARTED --> IN_PROGRESS: captura historyId e geração
    IN_PROGRESS --> IN_PROGRESS: páginas e lotes duráveis
    IN_PROGRESS --> AWAITING_RECONCILIATION: última página importada
    AWAITING_RECONCILIATION --> AWAITING_RECONCILIATION: histórico paginado e limpeza
    AWAITING_RECONCILIATION --> COMPLETED: histórico persistido e limpeza concluída
    COMPLETED --> COMPLETED: próxima solicitação usa lastHistoryId
    COMPLETED --> NOT_STARTED: cursor expirado
    AWAITING_RECONCILIATION --> NOT_STARTED: cursor expirado
    IN_PROGRESS --> NOT_STARTED: paginação inválida
```

1. Antes de criar estado ou solicitar um trabalho, verifica a conta ativa e seu proprietário.
2. A aquisição do lease é um único UPDATE condicional. Um UUID identifica cada execução; o relógio usado na aquisição e na renovação é o do PostgreSQL.
3. Todas as gravações de mensagens, threads e checkpoints passam pelo mesmo mecanismo de fencing. Um UPDATE condicionado ao proprietário e à validade do lease adquire o lock de linha do PostgreSQL dentro da transação. Esse lock permanece até o commit, impedindo que outro worker assuma a conta entre a verificação e as gravações.
4. O lease dura cinco minutos e é renovado antes de cada leitura de mensagem e na entrada de cada transação. Transações têm limite de 20 segundos e não contêm chamadas ao Google.
5. O bootstrap captura o historyId antes da primeira listagem e cria uma geração de varredura. Todas as pastas são incluídas, inclusive spam e lixeira.
6. Uma página é preparada no banco com seus IDs deduplicados. A página só avança quando todos os IDs forem persistidos. Se o processo cair, o próximo worker retoma a página preparada.
7. Cada lote processa no máximo `batchSize` mensagens. Após 25 segundos de leituras, para de iniciar novas leituras naquele lote; uma chamada já iniciada pode prolongar o lote pelo timeout e pelas retentativas limitadas. Páginas grandes do histórico são divididas em múltiplos lotes.
8. A History API é consultada desde `bootstrapHistoryId` ou `lastHistoryId`, mantendo a origem fixa durante a paginação. Eventos de adição, exclusão e alteração de labels geram IDs deduplicados. Consulta-se a versão atual de cada mensagem: assim, eventos repetidos, exclusões seguidas de restauração e mudanças sucessivas de labels convergem ao estado atual.
9. Exclusões locais ocorrem apenas em resposta a um 404 de `messages.get`. Erros de autenticação, autorização, limite, cursor e paginação são tratados separadamente.
10. Mensagens, recomputação das threads e consumo dos IDs pendentes são persistidos juntos. Threads vazias são removidas. O cursor final só avança na transação que persiste o último lote da última página.
11. No bootstrap, após a reconciliação, inicia-se a limpeza por geração. Cada registro local não visto é consultado no Google: se existir, é atualizado; se retornar 404, é excluído. Isso também protege mensagens omitidas por uma listagem que mudou durante a paginação.
12. Somente após a limpeza o bootstrap fica `COMPLETED`, recebe `bootstrapCompletedAt` e confirma `lastHistoryId`. Alterações posteriores ao cursor confirmado entram na próxima sincronização incremental.

`status=COMPLETED` indica que um lote terminou. O trabalho inteiro só terminou quando `syncRequested=false` e `bootstrapStatus=COMPLETED`. `totalMessagesSynced` representa a quantidade atual de mensagens locais da conta, sem inflar com reprocessamentos.

## Falhas e recuperação

| Situação | Comportamento |
| --- | --- |
| Conta ausente, de outro usuário ou inativa | Rejeita antes de criar/modificar estado |
| Lease ativo | Outra execução não inicia leituras |
| Lease expirado | Um sucessor pode adquiri-lo atomicamente |
| Perda de lease durante uma leitura | O fencing impede gravações e liberação pelo worker antigo |
| Falha de leitura ou transação | IDs e cursor não consumidos são retomados |
| 404 de mensagem | Remove apenas essa mensagem local e recalcula sua thread |
| 404 do histórico | Reinicia bootstrap, preservando mensagens locais até reconciliação/limpeza |
| Token inválido na importação | Reinicia varredura com outra geração e preserva os dados locais |
| Token inválido no histórico | Recomeça desde o último cursor confirmado |
| HTTP 400 genérico | Não presume token inválido: exige evidência específica de page token |
| HTTP 401 / 403 de permissão | Interrompe o trabalho; requer correção/reconexão |
| HTTP 429 / 403 de quota | Respeita Retry-After; usa backoff e jitter |
| HTTP 5xx / falha transitória de rede | Retentativas limitadas |
| Reinicialização do processo | Solicitação e checkpoints persistem; aguarda expiração do lease se necessário |

O reader faz até três tentativas por chamada. O worker permite seis novas tentativas após falhas de lote consecutivas; a sétima falha para o trabalho. Cada lote que progride reinicia esse contador. Há no máximo três reinícios automáticos por cursor/token inválido em um trabalho. Ao esgotar os limites, `syncRequested=false`, `status=FAILED` e `lastError` contém um código seguro. Uma nova solicitação explícita permite retomar o checkpoint e reinicia os contadores.

Backoff do worker: base de dois segundos, crescimento exponencial limitado a 60 segundos, mais jitter de até um segundo; Retry-After pode exigir espera maior. Longas esperas são persistidas em `nextRunAt`, sem manter uma requisição HTTP aberta.

## Preservação dos resultados de IA

Um hash do conteúdo relevante identifica alterações em assunto, remetente, destinatários e corpo, entre outros campos. Atualizações apenas de labels preservam campos de IA. Mudanças de conteúdo limpam classificações, resumo, ações, prazo e erro anterior, retornando `processingStatus` a `PENDING`. Registros antigos sem hash são comparados com o conteúdo que já estava salvo.

Essa é apenas a invalidação de dados derivados requerida pela sincronização. Não há chamadas a modelos, classificação ou criação do pipeline da etapa 3.3.

## API e mudança de contrato

Base local: `http://127.0.0.1:3001/api`. Requer `Authorization: Bearer <accessToken>` e sessão válida.

| Método e rota | Resultado |
| --- | --- |
| POST `/integrations/gmail/accounts/:id/bootstrap?batchSize=20` | HTTP 202, solicita bootstrap/retomada ou incremental se já concluído |
| POST `/integrations/gmail/accounts/:id/sync?limit=20` | HTTP 202, solicita o mesmo fluxo, selecionando a fase automaticamente |
| GET `/integrations/gmail/accounts/:id/sync/status` | HTTP 200, progresso da conta autorizada; null antes da primeira solicitação |

Os nomes e os parâmetros existentes são preservados. `limit` agora define o tamanho de cada lote, entre 1 e 100; o trabalho continua em segundo plano até concluir a sincronização. Os endpoints deixam de retornar contadores de uma execução síncrona e passam a retornar:

```json
{ "accepted": true, "accountId": "<id>", "status": "QUEUED" }
```

Solicitações para a mesma conta são deduplicadas. Os clientes devem consultar `sync/status` para obter contadores e resultado. O status não expõe IDs pendentes, page tokens, dono do lease ou credenciais.

Não há agendamento periódico de novas sincronizações nesta etapa. Uma solicitação inicia o trabalho completo; depois de concluído, outra solicitação inicia a próxima sincronização incremental. Automações recorrentes pertencem a uma etapa futura.

## Migração e execução local

A migração incremental `20261127000000_gmail_durable_sync` adiciona os campos e índices necessários. Foi aplicada localmente com sucesso. Não exclui mensagens, threads, contas ou dados de IA. Bootstraps antigos em `IN_PROGRESS` ou `AWAITING_RECONCILIATION` voltam a `NOT_STARTED`, porque não tinham marca de geração. Os dados importados são preservados e reutilizados por upsert.

Ao atualizar outro ambiente, pare os workers da versão anterior antes de migrar e iniciar a nova versão. Não misture workers antigos, que não usam o fencing, com os novos.

Na raiz, com Docker disponível:

```powershell
docker compose up -d postgres redis
pnpm.cmd --filter @lifeflow/api exec prisma migrate deploy
pnpm.cmd --filter @lifeflow/api exec prisma generate
pnpm.cmd --filter @lifeflow/api start:dev
```

Mantenha as configurações existentes em `apps/api/.env`. A única variável nova é `GMAIL_SYNC_WORKER_ENABLED`, padrão `true`. Com `false`, os endpoints continuam enfileirando, mas os trabalhos aguardam uma instância com worker habilitado. Não é preciso alterar OAuth, escopos nem chaves existentes.

## Validação manual

1. Inicie a API e autentique-se usando o fluxo existente.
2. Liste `GET /integrations/gmail/accounts` para obter o ID da conta.
3. Solicite o bootstrap com lote pequeno:

```powershell
$baseUrl = 'http://127.0.0.1:3001/api'
$accountId = '<ID DA CONTA>'
$accessToken = '<ACCESS TOKEN OBTIDO NO LOGIN>'
$headers = @{ Authorization = "Bearer $accessToken" }
Invoke-RestMethod -Method Post -Headers $headers -Uri "$baseUrl/integrations/gmail/accounts/$accountId/bootstrap?batchSize=20"
Invoke-RestMethod -Headers $headers -Uri "$baseUrl/integrations/gmail/accounts/$accountId/sync/status"
```

A solicitação acima autoriza importar a caixa inteira em múltiplos lotes; o tamanho do lote não é um limite total de importação.

4. Consulte o status até `bootstrapStatus=COMPLETED`, `syncRequested=false` e `lastError=null`.
5. Para validar retomada, interrompa a API durante um lote e reinicie. Uma interrupção abrupta pode exigir aguardar até cinco minutos pelo lease. O worker deve retomar os IDs/checkpoints salvos.
6. Em mensagens de teste da própria conta, altere leitura/favorito/importância, receba uma nova mensagem e exclua definitivamente outra. Solicite `POST .../sync?limit=20`. A fase concluída deve usar a History API.
7. Confirme as mensagens e threads locais com Prisma Studio ou consultas controladas. Mover para lixeira é mudança de labels; exclusão local exige ausência confirmada no Google.
8. Com token de outro usuário, confirme que início e consulta de progresso são rejeitados.

Nenhuma sincronização real foi disparada durante esta implementação. Para validar sem acessar o Gmail real, use a suíte abaixo.

## Testes reproduzíveis

```powershell
pnpm.cmd --filter @lifeflow/api exec jest --config jest.config.cjs --runInBand
pnpm.cmd --filter @lifeflow/api test:integration:gmail
pnpm.cmd --filter @lifeflow/api exec tsc --noEmit
pnpm.cmd --filter @lifeflow/api exec prisma validate
pnpm.cmd --filter @lifeflow/api build
```

A integração usa `GMAIL_TEST_DATABASE_URL`, ou `DATABASE_URL` de `apps/api/.env` se a primeira não existir. Cria um schema aleatório `gmail_test_<uuid>`, aplica todas as migrações e vincula tanto Prisma quanto SQL bruto exclusivamente a esse schema. Somente dados sintéticos são criados e apagados; ao terminar, remove apenas o schema temporário. O usuário PostgreSQL precisa de permissão para criar schemas. Nenhuma chamada ao Google/Gemini é realizada.

Os testes de persistência e paginação antes concentrados em mocks de `GmailSyncService` foram migrados para testes com o engine e PostgreSQL real. A fachada agora testa o contrato assíncrono, e as demais suítes anteriores foram preservadas.

Referências consultadas para o contrato do Google: [sincronização](https://developers.google.com/workspace/gmail/api/guides/sync), [History API](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list), [erros e quotas](https://developers.google.com/workspace/gmail/api/guides/handle-errors), [listagem e spam/lixeira](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list).

## Limites da validação

A integração cobre banco PostgreSQL real e HTTP/JWT real com um Gmail sintético. O encerramento/retomada usa instâncias sucessivas de worker; disputas de lease e fencing usam conexões/transações concorrentes. Não foram feitos testes de carga, execução em múltiplas máquinas nem importação da caixa real de milhares de mensagens. O teste PostgreSQL do serviço de IA permanece opt-in e não foi habilitado para esta etapa.

