# LifeFlow AI — progresso verificado

Atualizado em 28/11/2026. Fonte: código, migrações, testes executados e autorização da conversa.
Nenhum commit, push ou deploy foi realizado.

## Etapa atual e autorização

**Fases 3 e 4 concluídas conforme seus relatórios. Fase 5 — documentos inteligentes e RAG implementada e validada.**

O usuário autorizou inicialmente 3.2.5, depois toda a fase 3, e em 28/11 autorizou concluir sua homologação e começar a fase 4 com autonomia para implementar, instalar bibliotecas e testar. Posteriormente autorizou explicitamente a fase 5. O limite de 20 requisições Gemini/dia e a restrição de não enviar e-mails reais foram preservados. Não foram iniciados tarefas, Calendar, frontend ou deploy.

## Entrega atual — fase 5

Relatório completo, API, arquivos, decisões e validação manual: [DOCUMENTS.md](DOCUMENTS.md).

- Upload privado/autenticado de TXT/Markdown UTF-8, PDF textual e DOCX; quotas, validação e integridade, extração offline isolada, processamento assíncrono durável, metadados e resumo extrativo.
- Versionamento, reprocessamento, fencing, retries, índice paginado em batches de 32 chunks, embeddings 768d, pgvector/HNSW, GIN e busca híbrida/RRF.
- Agente especializado com respostas/achados estruturados, evidências literais, fontes por versão/página/parágrafo, análise de prazos/obrigações, comparação e ferramentas de leitura no chat LangGraph.
- Isolamento por usuário; exclusão imediata de conteúdo/índices e limpeza durável de blobs com status e recuperação.
- Validação real com quatro documentos artificiais nos quatro formatos e Gemini: [relatório](../ml/evaluation/document_live_results.json). Recall@3 e MRR = 1,0; Precision@3 média = 0,5; conjunto pequeno, sem ganho medido contra baseline textual. Não foi adicionado reranker sem benefício comprovado.
- O verificador de checkpoint falhou por herdar configuração Prisma no subprocesso Python; foi corrigido. O chat foi confirmado por [logs estruturados reais](../ml/evaluation/document_chat_execution.json), preservando a falha inicial e sem repetir chamadas. Não se usou simulação para substituir essa confirmação.
- [Worker automático validado](../ml/evaluation/document_worker_results.json) com extração e purge reais, zero Gemini, dados de teste removidos.
- Foram **8 chamadas Gemini nesta fase; total do dia 19/20**. Nenhuma chamada adicional é necessária para os testes locais. Contas, arquivos e checkpoints de avaliação foram removidos sem tocar em dados pessoais.
- Migração aditiva `20261128020000_documents` aplicada; total de 20 migrações. Sem reset, alteração de `.env`, commit, push ou deploy.

| Verificação atual | Resultado |
| --- | --- |
| API unitária, 14 suítes | 117 aprovados |
| Integração Gmail | 105 aprovados |
| Integração memória | 12 aprovados |
| Integração documentos | 23 aprovados |
| E2E geral | 2 aprovados |
| FastAPI, parsers e orçamento PostgreSQL | 71 aprovados, 1 ignorado |

**Total atual: 330 aprovados, zero reprovados e um ignorado.** TypeScript, build, lint da fase 5 e Prisma foram verificados. As pendências de lint global preexistentes continuam registradas na seção histórica. Limites: armazenamento local, ausência de OCR, amostra de avaliação pequena, análise generativa parcial declarada e nenhum teste de carga. A fase 6 não foi iniciada.

**Evidências atuais:** [homologação Gmail real](GMAIL_REAL_HOMOLOGATION.md), [fase 4 e validação manual](MEMORY.md), [relatório Gmail](../ml/evaluation/phase3_real_homologation.json), [avaliação real de memória](../ml/evaluation/memory_live_results.json). Os resultados históricos abaixo estão identificados como a rodada inicial de 27/11; não substituem esta homologação.

## Entrega de 28/11 — fases 3 e 4

- Gmail real: 67 mensagens locais, seis análises e seis indexações da amostra final concluídas, 39 chunks. Prazo e offset de mensagem profissional conferidos contra trecho literal. Busca híbrida/RAG, chat com `gmail_read`, rascunho e aprovação negativa reais registrados. Nenhum envio positivo executado.
- Corrigidos diagnóstico tipado, timeouts, retries ocultos, `RetryInfo`, evidências por IDs, limites do schema e extração textual de mensagens somente HTML. Originais preservados; visão do modelo remove links/segredos identificados.
- Indisponibilidade externa 503 reproduzida e bloqueio 429 observado. O usuário escolheu aguardar a reposição; a retomada real de 28/11 concluiu o job pendente. Não foi inventada uma causa definitiva para o 504 histórico ou para a antiga falha OAuth.
- Memória: curto prazo limitado, fatos/preferências/episódios/resumos, seleção local conservadora, captura automática opt-in, CRUD/JWT, versões, deduplicação concorrente, revisão de contradições, expiração, privacidade e exclusão de vetores.
- Recuperação de memória: embeddings Gemini 768d, busca textual/semântica/híbrida, relevância/importância/recência, referências e contexto do chat isolado por requisição. Resumos de conversa são extrativos e não consomem modelo.
- Avaliação de memória: quatro fatos de teste, três consultas com embeddings reais; alvo em primeiro nas três. Top-1, Recall@3 e MRR = 1,0 neste conjunto pequeno. Chat real usou a memória e sua referência. Conta/conversas/checkpoints de teste removidos.
- Orçamento global persistente de 20 chamadas por dia Pacific, incluindo chat, Gmail, memória, embeddings e falhas; sem retries do SDK. Auditoria da rodada: **11 chamadas em 28/11**, nove abaixo do limite local, sem contar usos externos ao serviço.
- Duas migrações novas aplicadas incrementalmente, sem reset: `20261128000000_gemini_daily_budget` e `20261128010000_personal_memory`. Total: 19 migrações.
- Biblioteca `html-to-text` e tipos adicionados somente ao projeto. Nenhum `.env` sobrescrito, commit, push, deploy ou alteração de segurança do computador.

### Verificações da entrega atual

| Verificação | Resultado |
| --- | --- |
| API unitária, 13 suítes | 109 aprovados |
| Integração Gmail, PostgreSQL/pgvector e HTTP/JWT | 105 aprovados |
| Integração memória, PostgreSQL/pgvector e HTTP/JWT | 12 aprovados |
| E2E geral | 2 aprovados |
| FastAPI, incluindo orçamento PostgreSQL opt-in | 52 aprovados, 1 ignorado |
| TypeScript e build NestJS | Aprovados |
| Prisma | Schema válido; 19 migrações aplicadas |

**Total: 280 testes aprovados, zero reprovados e um ignorado.** O ignorado é o teste opcional de checkpoint PostgreSQL já existente; a consulta real de checkpoint Gmail foi executada separadamente. Permanece o aviso de depreciação do pytest-asyncio. O lint geral ainda encontra problemas antigos em testes/auth; o lint dos arquivos funcionais modificados/novos desta entrega é verificado separadamente. Não foram desativadas regras para esconder falhas.

Comandos e limites: [MEMORY.md](MEMORY.md). A homologação Gmail usou amostra real; importação integral e homologação incremental após bootstrap completo, carga e entrega externa de e-mail não foram executadas. A fase 4 não promete entendimento universal de contradições, deduplicação semântica automática nem métricas de produção. A exclusão de memória não apaga o histórico independente do chat.

## Estado inicial encontrado

- Monorepo existente, branch main, árvore limpa no início da primeira entrega.
- Node 24.19.0, pnpm 12.14.0, Python 3.12.7, Docker 29.7.2.
- PostgreSQL/pgvector 17 e Redis 7 disponíveis no Compose.
- NestJS 11, Prisma 7.10.1, autenticação JWT/sessões/Argon2.
- FastAPI, Gemini e LangGraph com checkpoints PostgreSQL no schema langgraph.
- Chat persistente, tool calling, aprovação e recuperação, com ferramentas de cálculo/data e ação simulada.
- Gmail OAuth/PKCE/state, AES-256-GCM, refresh, desconexão, reader e normalizador existentes.
- A 3.2.5 estava incompleta: bootstrap sem reconciliação final, sincronização parcial sem fencing nas gravações e ausência de worker incremental definitivo.
- Frontend, pacotes compartilhados e pastas de ML/workers tinham estrutura sem implementação funcional encontrada.
- Não havia roadmap preenchido em docs; o README da API era o template NestJS.

## Entregas

| Etapa | Implementação e evidência |
| --- | --- |
| 3.2.5 | Bootstrap em lotes, páginas/IDs duráveis, fencing por transação, renovação de lease, reconciliação History API, incremental, recuperação de cursores, confirmação de exclusões, threads e worker durável |
| 3.3 | Jobs deduplicados por mensagem/tipo/hash/versão, comunicação autenticada NestJS/FastAPI, contratos estruturados, estados, até três tentativas, retomada de lease, controle de chamadas por usuário/dia e proveniência/tokens |
| 3.4 | Regra local para spam, análise Gemini estruturada, categoria/prioridade/intenção, necessidade de ação/resposta, prazo e sugestões de tarefas/compromissos com evidências literais; resumos de mensagens e threads |
| 3.5 | Chunks/overlap, embeddings Gemini 768d, pgvector/HNSW, busca textual/GIN em português, RRF, filtros, RAG com referências, validação de citações, isolamento, atualização/exclusão de índices |
| 3.6 | Ferramentas Gmail no LangGraph; capacidade assinada por usuário/conversa fora do prompt; rascunhos locais editáveis; ToolApproval existente; aprovação do hash exato; envio MIME UTF-8 atômico e reconciliação sem reenvio automático |
| 3.7 | Dashboard, mensagens locais paginadas, prioridades, pendências/resolução, digest extrativo diário/semanal opt-in, histórico, testes de segurança/integração, baseline e avaliação real de embeddings, documentação |

A fila foi mantida no PostgreSQL por já compartilhar transações com mensagens e checkpoints. Redis permanece disponível. Não foram adicionadas dependências.

A análise não executa ferramentas. E-mails e fontes de RAG são dados não confiáveis; evidências precisam existir no conteúdo. Sugestões não criam tarefas ou eventos de módulos futuros.

## Validação histórica — implementação inicial de 27/11

Baseline inicial: 54 testes unitários da API aprovados. Ao concluir 3.2.5: 81 unitários, 55 integração e 13 Python aprovados, 1 ignorado.

Rodada final da fase 3:

| Verificação | Comando | Resultado |
| --- | --- | --- |
| API unitária | `pnpm.cmd --filter @lifeflow/api exec jest --config jest.config.cjs --runInBand` | 93 aprovados, zero reprovados, zero ignorados; 10 suítes |
| Gmail PostgreSQL/pgvector + HTTP/JWT | `pnpm.cmd --filter @lifeflow/api test:integration:gmail` | 100 aprovados, zero reprovados, zero ignorados |
| E2E da aplicação | `pnpm.cmd --filter @lifeflow/api test:e2e` | 2 aprovados, zero reprovados |
| FastAPI | `.venv/Scripts/python.exe -m pytest -q -p no:cacheprovider`, em apps/ai-service | 33 aprovados, zero reprovados, 1 ignorado |
| TypeScript | `pnpm.cmd --filter @lifeflow/api exec tsc --noEmit` | Aprovado |
| Build NestJS | `pnpm.cmd --filter @lifeflow/api build` | Aprovado |
| Schema | `pnpm.cmd --filter @lifeflow/api exec prisma validate` | Válido |
| Migrações | `prisma migrate deploy` e `prisma migrate status` pelo pnpm da API | 17 migrações; banco atualizado |
| Lint | ESLint nos arquivos TS alterados/novos de src e test | Zero erros e zero avisos |
| Diff | `git diff --check` | Sem erros de whitespace; espaços em comentários gerados pelo Prisma normalizados |

**Total: 228 testes aprovados, zero reprovados e 1 ignorado.**

O teste ignorado é o checkpoint PostgreSQL opt-in do FastAPI. Foi preservado. Há um aviso de depreciação da fixture event_loop_policy do pytest-asyncio.

Os testes antigos de GmailSyncService foram adaptados à fachada assíncrona; os cenários de persistência foram ampliados no PostgreSQL real. O E2E genérico foi atualizado do template GET / Hello World para o contrato real GET /api/health e verifica também a proteção do dashboard na composição completa da aplicação.

Os erros simulados de aprovação registrados por ChatService são esperados pelos testes negativos.

## Avaliação histórica de IA e recuperação — antes da homologação real

Dataset `gmail-synthetic-v1`: 8 e-mails artificiais e 3 consultas, sem dados privados.

| Recuperação | Recall@3 | Precision@3 | MRR |
| --- | ---: | ---: | ---: |
| Baseline TF-IDF | 0,3333 | 0,1111 | 0,5 |
| Gemini embedding real | 1,0 | 0,3333 | 1,0 |

A avaliação real de embeddings usou duas chamadas e mediu cerca de 1,40 segundo no total. O dataset é muito pequeno e não representa produção.

Artefatos reproduzíveis:

- `ml/evaluation/gmail_evaluation.py`
- `ml/evaluation/gmail_baseline_results.json`
- `ml/evaluation/gmail_embedding_results.json`
- `ml/evaluation/gmail_live_results.json`

O último arquivo registra a falha da avaliação generativa por HTTP 503, após uma tentativa com HTTP 504. Antes disso, foram corrigidos no avaliador a versão da API e o tratamento do campo title no schema. Não há métricas reais de classificação, extração ou fidelidade de resumo a declarar. As respostas estruturadas/grounding foram validadas com provedor controlado nos testes.

## Migrações e preservação de dados — entrega inicial de 27/11

Migrações novas desta continuidade:

- 20261127000000_gmail_durable_sync
- 20261127010000_gmail_processing_pipeline
- 20261127020000_gmail_semantic_search
- 20261127030000_gmail_reply_drafts
- 20261127040000_gmail_dashboard_digests
- 20261127050000_gmail_search_bounds

Foram aplicadas incrementalmente. Não houve reset de banco nem exclusão de mensagens/contas reais. A primeira migração reiniciou somente checkpoints de bootstrap incompletos que não possuíam geração, preservando mensagens e resultados de IA.

Os testes criam/removem somente schemas aleatórios gmail_test_<uuid>. Os workers pagos não foram ativados e nenhuma conta Gmail real foi sincronizada/enviada durante esta continuidade. As chamadas reais ao Gemini usaram somente textos artificiais, com limites e sem retries do SDK.

Auditoria final: 20 mensagens e 16 threads reais permanecem no banco; zero jobs de IA, rascunhos reais, agendamentos habilitados ou solicitações de sincronização pendentes. Zero schemas temporários de testes restantes.

## Arquivos relevantes

- NestJS Gmail: engine/worker de sync, contratos, jobs, budget, processing, client interno, search, mailbox, dashboard, drafts, sender e gateway de ferramentas; controllers e módulo correspondentes.
- Chat: módulo/serviço integram capacidade assinada, prévia de envio e decisões locais pela infraestrutura existente.
- FastAPI: schemas/api/services Gmail, simplificação de schema, embeddings/RAG/drafts e ferramentas/políticas LangGraph.
- Prisma: schema, seis migrações e cliente gerado.
- Testes: contratos unitários, reader/worker, integração Gmail/pgvector/HTTP, E2E geral e testes Python de análise, RAG, API e permissões.
- Configuração: .env.example e scripts/configs Jest. Arquivos .env existentes foram preservados.
- Documentação: este arquivo, GMAIL_SYNC.md e GMAIL_SMART_INBOX.md.
- Avaliação: script e relatórios em ml/evaluation.

## Decisões, pendências e limites

- Workers de IA e chamadas Gmail/Gemini exigem configuração opt-in; veja GMAIL_SMART_INBOX.md.
- O orçamento é por usuário/dia UTC, compartilhado entre suas contas; é limite de chamadas reservadas, não custo financeiro medido.
- O processamento de mensagens já importadas usa paginação de até 1000 registros por solicitação; novos conteúdos são enfileirados automaticamente na sincronização.
- Bootstrap/sync continuam HTTP 202; parâmetros limit/batchSize controlam lote, sem limitar o total importado.
- A análise usa até 15 mil caracteres de corpo; a indexação semântica usa até 32 mil. Full-text também é limitado para mensagens grandes. Truncamento e cobertura são documentados.
- O fuso padrão de análise é America/Bahia; o digest tem fuso configurável.
- Resumos de threads/digests são extrativos com fontes e indicação de cobertura.
- Agendamentos de digest são internos e opt-in; não equivalem ao módulo geral de automações da etapa 8.
- Envio de resposta é texto simples para um destinatário; anexos e CC/BCC não foram implementados.
- Resultados incertos de envio não são repetidos automaticamente. Reconciliação consulta Message-ID; ausência de resultado não prova ausência de envio.
- Homologação Gmail/OAuth e geração real foram concluídas posteriormente conforme o relatório de 28/11; carga e métricas representativas de qualidade continuam fora desta amostra.
- Não foi realizada verificação OAuth pública, contratação, frontend ou deploy.

## Próxima etapa do roadmap

**Etapa 6: tarefas, produtividade e rotinas.** Não iniciada. A fase 5 está descrita em [DOCUMENTS.md](DOCUMENTS.md).

| Etapa futura | Escopo |
| --- | --- |
| 6 | Tarefas, produtividade e rotinas |
| 7 | Google Calendar |
| 8 | Automações e agentes proativos |
| 9 | Consolidação da orquestração e assistente central |
| 10 | ML/NLP e avaliação ampliada |
| 11 | Segurança, escalabilidade e observabilidade |
| 12 | Frontend completo após backend/IA e autorização |
| 13 | DevOps, CI/CD e deploy autorizado |
| 14 | Documentação final e portfólio |

As ferramentas de Gmail e os controles implementados não significam conclusão antecipada das etapas 9 ou 11.

