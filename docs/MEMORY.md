# Fase 4 — memória inteligente

Implementada e validada em 28/11/2026. Backend NestJS, PostgreSQL/pgvector, Gemini e LangGraph existentes foram preservados. Não há frontend nesta entrega.

## Comportamento

- Curto prazo: últimas 20 mensagens, até 24 mil caracteres, mantendo a pergunta mais recente. Histórico completo permanece acessível pela API de conversas existente.
- Longo prazo: memórias `FACT`, `PREFERENCE`, `EPISODE` e `SUMMARY`, com origem, importância, versão, privacidade e expiração opcional.
- Captura seletiva: pedidos explícitos como “Lembre que prefiro estudar pela manhã” são selecionados por regras locais de alta precisão. A captura automática é **opt-in** e aceita somente padrões restritos de preferências, ocupação, estudo, objetivo e rotina. Conversa comum, perguntas, instruções de execução e credenciais não viram memórias permanentes.
- O chat confirma a persistência no campo `memory` da resposta HTTP. A memória é gravada somente depois da conversa concluída; uma falha de captura não repete a chamada ao modelo nem perde a resposta.
- Resumo de conversa: endpoint explícito, extrativo, limitado às declarações `USER` das últimas 30 mensagens, até oito trechos sem credenciais/links, origem registrada e validade padrão de 30 dias. Não transforma alegações do assistente em fatos do usuário e não consome Gemini.
- Deduplicação por normalização NFKC, espaços, caixa e SHA-256, com lock do usuário. Um valor diferente na mesma chave cria `CONFLICT`; a memória antiga continua ativa até revisão. A resolução troca a ativa por transação e preserva a anterior como `SUPERSEDED`, visível e removível.
- Atualizações exigem `version`; uma edição concorrente recebe 409. Editar o conteúdo ou privacidade invalida o vetor. A indexação verifica hash/versão/status ao gravar, evitando resultado atrasado após edição ou exclusão.
- Memórias privadas, vencidas, em conflito ou substituídas não entram no contexto ou na indexação. Desativar memória bloqueia recuperação/captura, preservando CRUD para controle do usuário. Exclusão remove a linha e seu vetor; apagar todas também desativa captura e recuperação.

Regras locais economizam a cota e tornam as decisões auditáveis. Não há extração generativa automática de fatos arbitrários nem fusão automática por similaridade: uma paráfrase pode exigir revisão manual. Use chaves estáveis (`profile:occupation`, `preference:study` etc.) para fatos que possam mudar. A detecção de contradição funciona por chave, não como inferência universal de linguagem natural.

## Embeddings e recuperação

`POST /memories/index` indexa até 16 memórias ativas e compartilháveis em uma chamada Gemini, com `gemini-embedding-001`, 768 dimensões normalizadas e hash de conteúdo/modelo. Não existe worker pago automático. Erros de indexação permanecem em `indexError`; outra chamada explícita retoma registros ainda sem vetor válido.

A busca aceita `text`, `semantic` e `hybrid`. A textual é local e não consome cota. A semântica/híbrida usa uma chamada de embedding para a consulta quando existem índices, consulta pgvector e combina candidatos com correspondência lexical. A pontuação considera 70% similaridade, 20% importância e 10% recência exponencial de 30 dias; o componente vetorial exige similaridade mínima de 0,5. São heurísticas declaradas, sem calibração de produção. Retorna no máximo cinco referências `memory:<id>`.

O contexto automático do chat usa a busca textual local para preservar o limite diário. A busca semântica fica disponível por solicitação explícita da API. O limite é de mil memórias por usuário; listagem pagina em blocos de 50.

O backend deriva o usuário do JWT e aplica ownership antes de cada operação. O frontend não pode fornecer `memory_context` em `POST /chat/messages`; esse campo é construído internamente. O FastAPI recebe até cinco memórias e as adiciona como dados não confiáveis ao prompt de sistema por `ContextVar` da requisição. Elas não são copiadas para o estado do grafo, mensagens ou capacidades de ferramentas. Requisições paralelas não compartilham contexto.

**Excluir uma memória não apaga conversas antigas ou respostas que já mencionaram o fato.** O histórico do chat é um armazenamento separado. Expiração impede uso posterior, mas não apaga fisicamente a linha: ela continua visível para revisão e exclusão. Marcar uma memória como privada a mantém no banco, excluindo-a do modelo e dos vetores.

## API autenticada

Base local: `http://127.0.0.1:3001/api`; use `Authorization: Bearer <token>`.

| Método e caminho | Uso |
| --- | --- |
| `GET /memories?offset=0` | Lista memórias próprias, incluindo conflitos e vencidas |
| `POST /memories` | Cria ou retorna duplicata normalizada |
| `GET /memories/:id` | Consulta memória própria |
| `PATCH /memories/:id` | Edita com versão atual; `expiresAt: null` remove expiração |
| `DELETE /memories/:id` | Exclui memória e vetor |
| `DELETE /memories` | Apaga todas as memórias próprias e desativa captura/recuperação |
| `POST /memories/:id/resolve` | Ativa candidato em conflito, com `version` |
| `GET/PATCH /memories/settings` | Controla `enabled` e `automaticCapture` |
| `POST /memories/summaries/:conversationId` | Cria/atualiza resumo extrativo de conversa própria |
| `POST /memories/index` | Indexa um lote, opt-in, com cota |
| `POST /memories/search` | Consulta textual, semântica ou híbrida |

Exemplos de corpos:

```json
{"kind":"PREFERENCE","key":"preference:study","content":"Prefiro estudar programação pela manhã","importance":0.8}
```

```json
{"version":1,"content":"Prefiro estudar programação à noite","isPrivate":false,"expiresAt":null}
```

```json
{"query":"Qual período prefiro para estudar?","mode":"hybrid"}
```

Uma preferência diferente criada com a mesma chave retorna `CONFLICT`. Consulte o candidato e use `POST /memories/:id/resolve` com `{"version":1}` para escolhê-lo, ou exclua-o para manter o anterior.

## Execução local e cota

Não foi sobrescrito nenhum `.env`. A configuração padrão mantém embeddings de memória desligados. Após os serviços de banco existentes estarem disponíveis, inicie em terminais separados:

```powershell
# Em apps/ai-service:
$env:GMAIL_AI_ENABLED='true'
$env:MEMORY_AI_ENABLED='true'
$env:GEMINI_DAILY_REQUEST_LIMIT='20'
.\.venv\Scripts\python.exe run.py
```

```powershell
# Na raiz, compile; depois inicie a API em apps/api:
pnpm.cmd --filter @lifeflow/api build
Set-Location apps/api
$env:GMAIL_SYNC_WORKER_ENABLED='false'
$env:GMAIL_PROCESSING_WORKER_ENABLED='false'
$env:GMAIL_DIGEST_WORKER_ENABLED='false'
$env:GMAIL_AI_DAILY_CALL_LIMIT='20'
node dist/src/main.js
```

O limite global persistente é de 20 requisições por dia Pacific, compartilhado por chat, Gmail, memória e embeddings. Falhas também entram na conta; não há retries ocultos do SDK. Um chat com ferramenta pode precisar de duas chamadas ao modelo, além de chamadas da própria ferramenta. Usos externos ao serviço não são medidos por esse contador. O limite pode ser reduzido por configuração, mas não ampliado acima de 20 nesta implementação.

Para testar manualmente, crie uma memória, repita-a para observar deduplicação, crie um conflito na mesma chave, revise-o e pesquise em `text`. Depois habilite o endpoint de IA e indexe uma vez para experimentar `hybrid`. No chat, pergunte “Qual horário prefiro para estudar programação?”; a resposta deve usar uma referência recuperada. Marque a memória privada ou exclua-a e consulte a busca novamente.

## Validação

Testes locais não acessam Gemini:

```powershell
pnpm.cmd --filter @lifeflow/api test --runInBand
pnpm.cmd --filter @lifeflow/api test:integration:gmail
pnpm.cmd --filter @lifeflow/api test:integration:memory
pnpm.cmd --filter @lifeflow/api test:e2e
# Em apps/ai-service, teste inclusive a concorrência real do orçamento:
$env:RUN_GEMINI_BUDGET_DB='1'
.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider
```

O teste de memória usa schema PostgreSQL temporário, HTTP/JWT reais e vetores controlados, cobrindo isolamento, deduplicação concorrente, conflitos, versões, dados privados/vencidos, indexação, fencing, recuperação, resumo, integração do chat e exclusão. Os testes Python verificam contexto entre requisições, autenticação e opt-in. O teste de orçamento executa 24 reservas concorrentes no PostgreSQL isolado: somente 20 são aceitas, sem chamadas ao provedor.

Homologação real separada: [memory_live_results.json](../ml/evaluation/memory_live_results.json). O roteiro `apps/api/scripts/memory-live-homologation.ts` criou uma conta temporária, fez CRUD pela API, indexou quatro memórias com Gemini, executou três consultas híbridas e consultou pelo chat. Todas recuperaram o alvo em primeiro: Top-1, Recall@3 e MRR = 1,0 nesse conjunto pequeno e controlado. Não são métricas de produção. A exclusão retirou a memória/vetor; conta, conversas e checkpoints temporários foram removidos. Foram **cinco chamadas reais** nesse roteiro.

Para repetir, com ambos os serviços iniciados e cota disponível, compile e execute em `apps/api`: `node dist/scripts/memory-live-homologation.js`. Planeja até seis chamadas; não repita sem necessidade. O conjunto usa textos de teste e não cria fatos na conta pessoal do usuário.

## Arquivos e limites da etapa

- `apps/api/src/memory/*`: política, DTOs, serviço, controller, módulo e testes.
- `apps/api/src/chat/*`: contexto curto, recuperação e captura selecionada.
- Migração `20261128010000_personal_memory`, modelos Prisma e cliente gerado.
- `apps/ai-service/app/services/memory_context.py`, schemas/chat, serviços/agentes e endpoint `/internal/memory/embed`.
- Migração de orçamento, wrapper Gemini e testes compartilhados com o Gmail.
- Roteiro e relatório de avaliação em `apps/api/scripts` e `ml/evaluation`.

Não houve treinamento, frontend, deploy, modificação de configurações de segurança do computador ou envio de mensagens externas. A próxima fase do roadmap é a 5, documentos e arquivos inteligentes; não está incluída nesta implementação.
