# Gmail Smart Inbox — fase 3

Implementação de 27/11/2026, homologação real concluída em 28/11. Complementa [sincronização 3.2.5](GMAIL_SYNC.md) e [homologação real](GMAIL_REAL_HOMOLOGATION.md).
A fase 4 foi autorizada posteriormente e está documentada em [MEMORY.md](MEMORY.md). Documentos, tarefas, Calendar, frontend e deploy não foram iniciados.

## Arquitetura

```mermaid
flowchart LR
    Gmail[Gmail API] --> Sync[Sincronização NestJS]
    Sync --> DB[(PostgreSQL + pgvector)]
    DB --> Jobs[Jobs por mensagem e versão]
    Jobs --> Worker[Worker com lease e fencing]
    Worker --> AI[FastAPI autenticado]
    AI --> Gemini[Gemini: análise e embeddings]
    AI --> Worker
    Worker --> DB
    DB --> Search[Busca textual + vetorial + RRF]
    Search --> RAG[RAG com citações]
    Chat[Chat / LangGraph] --> Tools[Ferramentas com contexto assinado]
    Tools --> Backend[Permissões no backend]
    Backend --> DB
    Backend --> Approval[Aprovação humana do rascunho exato]
    Approval --> Send[Gmail send sem reenvio automático]
```

O FastAPI não recebe tokens OAuth, JWT de acesso do usuário ou chave de criptografia. Ferramentas usam uma capacidade de curta duração, assinada pelo backend e restrita a usuário/conversa. Ela fica em ContextVar durante a requisição e não entra nas mensagens do modelo nem nos checkpoints do LangGraph. O gateway exige também a chave interna e valida a conversa/usuário no banco. Autorizações de envio continuam sendo verificadas no NestJS.

## 3.3 — pipeline durável

`GmailWorkJob` possui chave única por mensagem/tipo. Hash e versão identificam o trabalho atual. Os tipos são `ANALYZE` e `INDEX`.

- A sincronização enfileira novos conteúdos na mesma transação em que salva a mensagem.
- Alterações apenas de labels não repetem análises nem embeddings.
- Alterações de conteúdo invalidam os dados derivados e os chunks; exclusões removem jobs/chunks por cascade.
- Um lock da mensagem impede que uma solicitação antiga sobrescreva um job de conteúdo mais novo.
- Aquisição por UPDATE com FOR UPDATE SKIP LOCKED, lease de dois minutos e proprietário exclusivo.
- Um job por processo é executado por vez; diferentes processos podem trabalhar em mensagens distintas.
- A ordem de locks é mensagem → job → dados derivados. O resultado só é salvo se proprietário, lease, hash e versão ainda corresponderem.
- Até três tentativas; falhas usam backoff exponencial e jitter. Reinicializações retomam jobs cujo lease expirou.
- Um orçamento diário UTC é compartilhado entre todas as contas de um usuário. A reserva é serializada por lock do usuário antes de chamar o provedor. Padrão: 100 chamadas reservadas por dia, máximo configurável de 1000.
- Análise, indexação, embeddings de consulta, RAG e geração de rascunhos usam o mesmo orçamento. Falhas também consomem reserva; é um limite conservador, não uma estimativa de cobrança.
- Tokens reportados pelas análises são persistidos. Chamadas de embeddings não são apresentadas como tokens/custos monetários medidos.
- Modelo, versão, contagem de tokens e truncamento da entrada ficam na proveniência da análise.

A importação já existente pode ser enfileirada por `POST processing`. São até 1000 mensagens por solicitação, com `nextCursor` para continuar. `retryFailed=true` permite uma nova tentativa explicitamente solicitada. Jobs concluídos com o mesmo hash/versão continuam deduplicados.

## 3.4 — análise estruturada

FastAPI usa o Gemini existente, sem substituir o modelo configurado. Uma regra local identifica o label SPAM sem chamar o LLM. Os demais casos usam saída JSON validada por Pydantic e novamente pelo backend.

Contrato `gmail-analysis-v1`:

- Categoria, prioridade, intenção e resumo.
- Necessidade de ação e resposta.
- Descrição de ação e prazo.
- Sugestões de tarefas e compromissos, com evidência literal.
- Confiança declarada pelo modelo, sem tratá-la como probabilidade calibrada.

A data de recebimento e o fuso `America/Bahia` são fornecidos como referência para datas relativas. Não se usa a data da execução como substituta. Datas ambíguas ficam sem valor. Entradas de análise são limitadas a 15 mil caracteres de corpo e mil de assunto; truncamento é informado na proveniência.

Análise e indexação usam bodyText; quando não existe texto simples, usam o snippet. HTML bruto não é executado nem enviado como instrução ao modelo. Mensagens apenas HTML podem ter cobertura menor que a mensagem original.

E-mails são dados não confiáveis. Análise, rascunhos e RAG não têm ferramentas disponíveis. Evidências de ações precisam existir literalmente no conteúdo enviado; caso contrário, a análise é recusada. O backend repete essa checagem.

Os resumos de threads são extrativos: agregam os resumos já disponíveis, com referências por mensagem e indicação de truncamento acima de 100 mensagens. Não inventam um resumo quando faltam análises: mostram snippet ou ausência de resumo.

Sugestões não criam tarefas ou eventos nos módulos futuros.

## 3.5 — busca e RAG

- Chunks de até 1200 caracteres, avanço de 1000, sobreposição de 200; limite de 32 mil caracteres indexados por mensagem.
- Embeddings `gemini-embedding-001`, 768 dimensões, tarefas RETRIEVAL_DOCUMENT/RETRIEVAL_QUERY, vetores normalizados.
- PostgreSQL pgvector, índice HNSW e hash de conteúdo para impedir uso de índices antigos.
- Busca textual em português com full-text search/GIN, limitada a mil caracteres de assunto, 32 mil de corpo e dois mil de snippet para proteger a ingestão de mensagens muito grandes.
- Busca híbrida por reciprocal rank fusion; scores são valores de ranking, não probabilidades.
- Filtros por categoria, prioridade, remetente e intervalo de recebimento; até 20 resultados.
- Resultados deduplicados por mensagem, com referência `gmail:<id-local>#<ordinal>`.
- Consultas são sempre restritas à conta e ao proprietário. Exclusão de mensagem elimina os embeddings.
- Se não houver chunks indexados, não se desperdiça uma chamada de embedding. Busca textual continua disponível; uma consulta puramente semântica retorna vazio.
- RAG recupera até cinco fontes. Não responde como fundamentado sem citações válidas e declara contexto insuficiente quando necessário.

O limite atual de indexação e os trechos recuperados são explícitos: busca semântica não cobre texto além dos 32 mil caracteres indexados. Análise não garante extração de detalhes além da janela de entrada. O dashboard mostra cobertura de processamento.

## 3.6 — agente e envio aprovado

Ferramentas: `gmail_accounts`, `gmail_search`, `gmail_read`, `gmail_thread`, `gmail_pending`, `gmail_priorities`, `gmail_draft_reply`, `gmail_drafts` e `send_gmail_reply`.

O fluxo LangGraph existente mantém os limites de chamadas, timeout e aprovação. Resultados de e-mail são usados como dados. O nó de resposta final não tem ferramentas, impedindo que instruções recuperadas disparem uma nova rodada de ações.

Rascunhos são locais: gerar, consultar ou editar um rascunho não envia nada ao Gmail. A aprovação referencia exatamente ID e hash do rascunho. Alterá-lo invalida a aprovação anterior. O chat inclui prévia do destinatário, assunto e corpo na proposta de envio; o endpoint de pedido de aprovação também retorna o rascunho completo.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> DRAFT: edição muda o hash
    DRAFT --> SENDING: aprovação positiva do hash exato e aquisição atômica
    SENDING --> SENT: Gmail confirmou o ID
    SENDING --> UNKNOWN: erro ou resultado incerto
    UNKNOWN --> SENT: reconciliação confirmou Message-ID na pasta Enviados
```

Envio exige `gmail.send`, já previsto no OAuth existente. Não foi adicionado escopo de acesso a drafts remotos. MIME é texto simples UTF-8/base64, headers são validados, e respostas usam threadId/In-Reply-To quando disponíveis.

Não há retry automático de envio. Um resultado incerto permanece UNKNOWN/SENDING para reconciliação, pois reenviar poderia duplicar a mensagem. O Message-ID é determinístico por rascunho. A reconciliação consulta a pasta Enviados sem enviar novamente; não encontrar a mensagem não prova que ela não foi enviada.

Esta versão envia resposta em texto para um destinatário. Anexos, CC/BCC e edição de drafts remotos não foram implementados.

## 3.7 — dashboard, pendências e resumos periódicos

- Estatísticas reais dos dados locais: total, não lidos, importância, categorias, prioridades, processamento e estado da sincronização.
- Listagem local paginada de mensagens; detalhes e threads com fontes.
- Pendências excluem spam, lixeira, mensagens enviadas e respostas já atendidas por mensagem posterior do usuário. Ações independentes continuam pendentes até resolução explícita.
- O usuário pode resolver/reabrir uma pendência.
- Digest extrativo sob demanda, com janela móvel de um a sete dias e cobertura de análises.
- Agendamento opt-in diário ou semanal, com fuso/horário, armazenamento e deduplicação por conta/período.
- O worker de digest consulta até 20 agendamentos por minuto e cria resumos na aplicação. Não envia e-mail, notificação externa nem chama o LLM.
- Histórico retorna os últimos 30 resumos. O agendamento semanal executa no dia configurado; se o serviço ficar indisponível durante todo esse dia, a próxima execução será na próxima semana.

## Endpoints

Base: `http://127.0.0.1:3001/api`. Todos os endpoints abaixo exigem JWT de acesso e sessão válida.

Prefixo A = `/integrations/gmail/accounts/:accountId`.

| Método | Caminho | Uso |
| --- | --- | --- |
| POST | A/processing?cursor=...&retryFailed=true | Enfileirar análise/indexação, HTTP 202 |
| GET | A/processing/status | Contagens de jobs por tipo/estado |
| GET | A/local/messages?limit=20&cursor=... | Mensagens locais |
| GET | A/local/messages/:messageId | Conteúdo textual e análise |
| GET | A/local/threads/:threadId | Thread e resumo extrativo |
| PATCH | A/local/messages/:messageId/resolve | Corpo `{"resolved":true}` |
| GET | A/search?q=...&mode=text\|semantic\|hybrid | Busca e fontes |
| POST | A/ask | Corpo `{"q":"Qual o prazo da proposta?"}` |
| GET | A/pending | Ações/respostas pendentes |
| GET | A/priorities | Mensagens HIGH/URGENT |
| GET | A/dashboard | Estatísticas e cobertura |
| GET | A/digest?days=1 | Resumo sob demanda |
| GET | A/digests | Histórico de resumos |
| GET/PATCH | A/digests/settings | Consultar/alterar agendamento |
| POST | A/drafts | Criar rascunho manual |
| POST | A/drafts/generate | Gerar resposta contextualizada |

IDs de mensagens/threads são IDs locais retornados por `local/messages`, não IDs da API Google. Os endpoints antigos de leitura Gmail continuam disponíveis.

Prefixo D = `/integrations/gmail/drafts/:draftId`.

| Método | Caminho | Uso |
| --- | --- | --- |
| GET | D | Revisar destinatário, assunto, corpo e hash |
| PATCH | D | Editar rascunho ainda não enviado |
| POST | D/request-approval | Criar aprovação na infraestrutura existente |
| POST | D/reconcile | Confirmar envio incerto pelo Message-ID |
| POST | /chat/approvals/:approvalId/decision | Corpo `{"approved":true}` ou false |

O endpoint interno `POST /internal/gmail/tools/:tool` exige chave interna e capacidade JWT própria. Um JWT comum de usuário não é aceito como capacidade.

## Configuração e teste manual

As migrações incrementais foram aplicadas localmente. Em outro ambiente:

```powershell
pnpm.cmd --filter @lifeflow/api exec prisma migrate deploy
pnpm.cmd --filter @lifeflow/api exec prisma generate
```

Mantenha os arquivos `.env` existentes; não copie o template por cima deles.

Em `apps/api/.env`:

```dotenv
GMAIL_PROCESSING_WORKER_ENABLED=true
GMAIL_AI_DAILY_CALL_LIMIT=20
GMAIL_DIGEST_WORKER_ENABLED=true
```

Em `apps/ai-service/.env`:

```dotenv
GMAIL_AI_ENABLED=true
GMAIL_EMBEDDING_MODEL=gemini-embedding-001
BACKEND_API_URL=http://127.0.0.1:3001/api
```

Os flags de IA têm padrão false para impedir chamadas pagas sem ativação. O worker de digest é habilitado, mas nenhum agendamento é criado automaticamente. Google OAuth e as chaves internas usam as configurações anteriores; as chaves internas do backend e FastAPI precisam corresponder.

1. Inicie PostgreSQL/Redis, FastAPI e NestJS pelos comandos existentes; faça login e obtenha a conta em `GET /integrations/gmail/accounts`.
2. Execute bootstrap/sync conforme [GMAIL_SYNC.md](GMAIL_SYNC.md).
3. Solicite processamento e consulte progresso:

```powershell
$base = 'http://127.0.0.1:3001/api'
$account = '<ID DA CONTA>'
$h = @{ Authorization = 'Bearer <ACCESS TOKEN>' }
Invoke-RestMethod -Method Post -Headers $h -Uri "$base/integrations/gmail/accounts/$account/processing"
Invoke-RestMethod -Headers $h -Uri "$base/integrations/gmail/accounts/$account/processing/status"
Invoke-RestMethod -Headers $h -Uri "$base/integrations/gmail/accounts/$account/dashboard"
```

4. Consulte busca textual primeiro (`mode=text`); depois semântica/híbrida e `ask`, quando houver índices.
5. No chat: peça pendências, busca de uma proposta ou preparação de resposta. Revise o rascunho completo antes de aprovar.
6. Para testar envio sem o chat, crie um draft com `toAddress`, `subject`, `body` e `replyToMessageId` opcional; peça aprovação e decida pelo endpoint de chat. Uma aprovação positiva real enviará o e-mail.
7. Para resumo diário, PATCH `digests/settings` com:

```json
{"enabled":true,"hour":8,"timezone":"America/Bahia","frequency":"daily","weekday":0}
```

8. Verifique isolamento usando outra conta da aplicação e consulte o histórico de digests. Não exponha credenciais ou fontes privadas em relatórios compartilhados.

## Testes e avaliação inicial de 27/11

```powershell
pnpm.cmd --filter @lifeflow/api exec jest --config jest.config.cjs --runInBand
pnpm.cmd --filter @lifeflow/api test:integration:gmail
pnpm.cmd --filter @lifeflow/api test:e2e
pnpm.cmd --filter @lifeflow/api exec tsc --noEmit
pnpm.cmd --filter @lifeflow/api build
# Em apps/ai-service:
.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider
.\.venv\Scripts\python.exe ..\..\ml\evaluation\gmail_evaluation.py
```

A integração cria um schema PostgreSQL temporário com dados sintéticos e executa migrações/SQL/pgvector reais. Não altera dados reais. O E2E geral foi atualizado para `/api/health` e verifica a composição completa do módulo, com banco simulado. A integração específica testa HTTP/JWT e banco real.

Dataset `gmail-synthetic-v1`: oito mensagens artificiais e três consultas de recuperação. A baseline TF-IDF foi executada e registrada em `ml/evaluation/gmail_baseline_results.json`: Recall@3 = 0,3333; Precision@3 = 0,1111; MRR = 0,5. Esses resultados pequenos não estimam desempenho de produção.

A avaliação real de embeddings foi executada separadamente com `--embedding-only`: Recall@3 = 1,0; Precision@3 = 0,3333; MRR = 1,0. Foram duas chamadas e cerca de 1,40 segundo, registrados em `gmail_embedding_results.json`. O dataset pequeno não permite generalizar esses resultados.

A avaliação generativa opt-in foi tentada com a integração Gemini. Foram corrigidas a versão da API no avaliador e a simplificação do schema. A tentativa final encontrou HTTP 503 por alta demanda, depois de um timeout 504 em tentativa anterior. O arquivo `gmail_live_results.json` registra a falha. Não há métricas reais de classificação, extração ou fidelidade dos resumos a declarar nesta entrega.

Para repetir quando o provedor estiver disponível:

```powershell
# Em apps/ai-service, com a .venv:
.\.venv\Scripts\python.exe ..\..\ml\evaluation\gmail_evaluation.py --live --limit 4
```

Esse comando gera custos de API; é limitado a quatro análises e duas chamadas de embeddings, sem retries do SDK. Os resultados gerados incluem respostas sintéticas para revisão humana da fidelidade dos resumos, tokens e latência. Não usa e-mails pessoais. Em produção, reavalie com dataset representativo e consentido.

Na entrega inicial de 27/11 não havia homologação ponta a ponta. Em 28/11 ela foi concluída em amostra real, incluindo extração de prazo, recuperação após falhas e aprovação negativa; veja [resultados atuais](GMAIL_REAL_HOMOLOGATION.md). Nenhum e-mail real foi enviado e a caixa inteira não foi importada. Os exemplos de avaliação sintética acima permanecem experimentos separados.

O FastAPI possui agora `GEMINI_DAILY_REQUEST_LIMIT=20`, limite global persistente compartilhado por todos os módulos, e `GEMINI_REQUEST_TIMEOUT_MS=25000`, sem retries do SDK. O timeout da operação Gmail é de 35 s, anterior ao timeout HTTP NestJS de 40 s. A visão de conteúdo enviada ao modelo remove URLs e credenciais identificadas; o HTML original é preservado, com extração textual local para mensagens sem parte plain-text.

Referências: [saída estruturada Gemini](https://ai.google.dev/gemini-api/docs/structured-output), [embeddings Gemini](https://ai.google.dev/gemini-api/docs/embeddings), [envio Gmail/MIME](https://developers.google.com/workspace/gmail/api/guides/sending).

