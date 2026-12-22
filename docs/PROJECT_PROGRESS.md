# LifeFlow AI — progresso verificado

Atualizado em 22/12/2026. Fonte: código, migrações, testes executados e autorização da conversa.
Nesta entrega, nenhum commit, push ou deploy foi realizado.

## Manutenção do Gmail em 22/12/2026

Na Caixa de entrada, Sincronizar consulta até 20 mensagens de `in:inbox` pela rota autenticada `POST /api/integrations/gmail/accounts/:accountId/recent`. A tela aguarda a gravação e retorna à primeira página. A importação histórica permanece separada e depende do worker. A lista local continua abrangendo as mensagens já importadas de outras pastas.

Passaram 110 testes de integração Gmail, 20 testes do GmailService, 9 testes web, compilação da API e verificação de tipos web. Após a reconexão, a sincronização real processou 20 mensagens. A primeira página do GmailMailboxService continha as 20 mensagens mais recentes da caixa de entrada do Google, com a mais nova em primeiro lugar.

## Assistente local em 22/12/2026

Com o Gemini privado desabilitado, o chat reconhece pedidos em português por similaridade entre palavras e exemplos. “Planeje meu dia” usa o fuso de produtividade e o planejador central. A resposta inclui até quatro mensagens entre as 20 últimas sincronizadas da primeira conta ativa. A seleção considera assunto, prioridade, prazo e necessidade de resposta. Documentos e memórias usam busca textual, por exemplo `documentos "projeto"`. A resposta local é temporária. Não há geração livre, execução de ações ou envio ao Gemini nesse caminho.

Validação com 14 testes web, verificação TypeScript e dois testes Playwright com dados sintéticos em desktop e celular. O calendário real solicitou reconexão. Sem disponibilidade confirmada, os horários não devem ser tratados como livres.

## Etapa atual e autorização

**Fases 3 a 12 concluídas conforme seus relatórios. Fase 12: frontend Next.js/React/TypeScript integrado às APIs reais, com 473 testes aprovados, homologação em desktop/celular e limpeza/preservação verificadas. Zero Gemini; bloqueio de dados privados no plano gratuito preservado. Fase 13 aguarda autorização.**

O usuário autorizou inicialmente 3.2.5, depois toda a fase 3, e em 28/11 autorizou concluir sua homologação e começar a fase 4 com autonomia para implementar, instalar bibliotecas e testar. Posteriormente autorizou explicitamente as fases 5 a 12, confirmou que usa Gemini gratuito e pediu um frontend moderno, bonito e interativo. O limite de 20 requisições Gemini/dia e a restrição de não enviar e-mails reais foram preservados; não houve ativação de cobrança. Frontend entregue localmente; deploy e fase 13 não iniciados.

## Entrega atual — fase 12

Interface, arquitetura, bibliotecas, arquivos, comandos e limitações em [FRONTEND.md](FRONTEND.md). Evidências: [homologação local](../ml/evaluation/frontend_live_results.json) e [auditoria final](../ml/evaluation/frontend_final_checks.json), ambas **PASSED**.

- Landing, login/cadastro/onboarding, dashboard, chat/histórico/streaming e recuperação, Gmail local/threads/prioridades/pendências/resumos/rascunhos, aprovação explícita, documentos/versões/busca, tarefas/subtarefas/quadro, agenda/propostas, rotinas, automações, memórias, integrações, notificações, preferências e privacidade. Dados reais de API; nenhum modo mock como produto definitivo.
- Sessão em cookies HttpOnly/SameSite, Secure em produção; BFF com rotas finitas, CSRF por origem, limites e ausência de cache privado; CSP com nonce, Markdown sem HTML/imagens remotas e logs Next sem termos privados de busca. Tema claro/escuro/sistema, responsividade e foco/teclado com Radix.
- **473 testes aprovados**: 442 API, 9 segurança/protocolo frontend e 22 Playwright, zero falhas/ignorados nas execuções finais. Navegador real contra build de produção, desktop e celular emulado, com verificações axe em telas selecionadas. Builds API/web, TypeScript e lint aprovados; zero avisos conhecidos na auditoria de dependências Node.
- Seis contas de teste conhecidas removidas pelo fluxo de privacidade, sem avançar relógio; duas contas vazias de tentativas anteriores tiveram teardown restrito. Assinaturas das 21 tabelas de negócio verificadas preservadas, zero schemas temporários, migrações de produção mantidas em 29. Nenhuma nova reserva Gemini ou observação de chamada; nenhum envio real ou mutação real de evento.
- Geração e embeddings privados continuam indisponíveis no Gemini gratuito. Perfil sem edição/recuperação de senha porque não há esses endpoints no backend. OAuth usa o callback existente, com fechamento da janela e atualização das contas; limites atuais de eventos pessoais/recorrência preservados. Não se alegou nova homologação de serviços Google por testes com fixtures.
- Launcher local com processos ocultos, portas verificadas e parada só dos PIDs próprios: frontend 3000, API 3001, IA 18000 e PostgreSQL existente 15432. `.env`, dados pessoais, volume e outros projetos preservados. Sem commit, push ou deploy.

Correção de manutenção em 01/12: a caixa Gmail ordenava mensagens por UUID, sem relação com a data. A listagem agora usa recebimento decrescente, desempate por ID e mensagens sem data ao final; o cursor mantém essa ordem entre páginas, inclusive com novas chegadas. Validada por 109 testes de integração Gmail, incluindo quatro novos casos de regressão; nenhuma chamada Gemini ou migração necessária.

Próxima etapa: **fase 13 — DevOps, CI/CD e deploy público**, condicionada à autorização; nenhuma cobrança/infraestrutura pública foi criada.

## Entrega anterior — fase 11

Revisão por área, contratos, operação, evidências e limites: [SECURITY_OPERATIONS.md](SECURITY_OPERATIONS.md).

- Modo gratuito confirmado pelo usuário; `GEMINI_DATA_HANDLING=unpaid` bloqueia dados privados antes de orçamento/SDK, sem cobrança. E-mails, documentos, memórias e chat pessoais não são enviados ao Gemini gratuito. Funções locais preservadas; geração/embeddings privados indisponíveis até modalidade compatível verificada. A restrição não foi contornada por um consentimento genérico.
- Recuperação/leitura de checkpoint exige capacidade assinada e conversa validada no backend; chave interna isolada é insuficiente. Capacidades HTTP vinculadas à sessão, com revogação conferida nos seis gateways. Sessões listáveis/revogáveis somente pelo dono, teto de dez sob lock e rotação de refresh preservada. Fence por usuário/provedor impede reconexão por callback OAuth anterior a uma desconexão; Google grants compartilhados são tratados explicitamente e envios incertos preservam recibos.
- Exclusão reautenticada 202: bloqueio imediato, 180s de drenagem, fila com leases/fencing/retries, revogação Google quando aplicável, purge de arquivos/vetores/checkpoints/estados OAuth e cascades. Falha física não vira sucesso; recuperação administrativa limitada a pedidos falhos. Nenhum usuário real foi excluído ou grant real revogado nesta fase.
- Rate limiting compartilhado PostgreSQL, CORS exato sem cookies, erros/logs sem valores privados, limites de corpo/admissão/recepção, destinos internos permitidos e redirects/proxy recusados. Pools limitados, histórico paginado, circuito Gemini comum com probe única e admissão atômica com orçamento. Métricas/health/readiness/alertas administrativos e manutenção com retenção limitada, sem mensageria externa.
- [Validação real](../ml/evaluation/security_live_results.json) aprovada: duas contas via HTTP, arquivo e checkpoints reais, isolamento, bloqueio privado, chave isolada recusada, sessões revogadas e exclusão em background após aguardar os três minutos reais. Carga de 120 requisições/6 concorrentes: 60 HTTP 200 e 60 HTTP 429; p95 das aceitas 26,52ms, lote local, sem alegação de capacidade de produção. Contagens originais preservadas, incluindo 67 mensagens Gmail. Zero novas reservas/observações Gemini. [Primeira tentativa](../ml/evaluation/security_live_attempt1.json) preservada e fixtures também limpas; consulta de monitoramento corrigida, sem atribuição ao provedor.
- **626 testes aprovados**, um opcional ignorado: 439 API e 187 Python. [Fechamento](../ml/evaluation/security_final_checks.json). Dependências Node/Python avaliadas sem avisos conhecidos após corrigir três transitivos de desenvolvimento; [resultado e limites](../ml/evaluation/security_dependency_results.json). Três migrações novas, 29 aplicadas. Portas e modo gratuito persistidos nos `.env`, preservando credenciais e Sappi: API 3001, IA 18000, PostgreSQL 15432. Sem reset, commit, push, frontend ou deploy.

A revisão não equivale a certificação de segurança/conformidade, pentest externo, carga prolongada ou autorização de deploy. Nenhuma nova etapa foi criada. A fase 12 foi autorizada e entregue posteriormente, conforme a seção atual.

## Entrega anterior — fase 10

Relatório, decisões técnicas, limitações e comandos: [ML_EVALUATION.md](ML_EVALUATION.md).

- Comparação real de cinco pipelines locais em 3.250 e-mails públicos SpamAssassin; 3.179 templates após limpeza, splits 1.907/636/636 sem grupos normalizados compartilhados. Nenhum e-mail privado no treino. Precisão, recall, F1, macro F1, matrizes, AP/PR-AUC e latência estão em [public_email_results.json](../ml/evaluation/public_email_results.json). LSA 128 + regressão logística foi selecionada pela validação (macro F1 0,9644; teste 0,9447); o experimento não foi aplicado à caixa pessoal, pois os dados antigos em inglês não validam as categorias/prioridades do produto.
- [Avaliação offline](../ml/evaluation/offline_ai_results.json) de busca lexical, embeddings Gemini históricos reais, RRF e reranking. A amostra é artificial e pequena: três consultas/oito textos, sem alegação de qualidade representativa. O reranking lexical reduziu MRR de 1 para 0,6111 e não foi ativado. Roteamento: 23/25 rotas exatas e ferramenta requerida disponível em 25/25 regressões; os dois fallbacks gerais são explicitados. Artefatos reais das fases 8/9 referenciados por hash, sem novas chamadas de agente.
- Metadados duráveis de chamadas no cliente comum com orçamento: modelo/operação/execução, versões e hashes, configuração sem conteúdo privado, latência e tokens efetivamente informados pelo SDK. Custo permanece desconhecido sem tarifa configurada; ausência não vira zero. STARTED/RETURNED/FAILED/CANCELLED distinguem retorno do SDK, qualidade da resposta e resultado incerto; falha de telemetria final não provoca repetição paga.
- [Única chamada Gemini real](../ml/evaluation/phase10_live_results.json): análise de um e-mail público, rótulo não fornecido ao modelo, SPAM retornado, resumo e três evidências validadas. [Métricas reais](../ml/evaluation/model_observation_results.json): 986 tokens de entrada, 202 de resposta, 1.188 totais, 2.591,677 ms; custo sem tarifa. Reservas locais Pacific 29/11 de **2 para 3**; nenhuma reconciliação ou reset. Não é uma amostra para inferir acurácia/fidelidade populacional.
- Migração aditiva `20261129030000_model_observations`, 26 aplicadas. Bibliotecas ML fixadas em `ml/requirements.txt`, instaladas no `.venv`. PostgreSQL LifeFlow iniciado na porta **15432** com o volume existente; API **3001**, IA **18000**, pois Sappi ocupava 5432/8000. Sappi preservado, `.env` não editado, workers da API desligados; launcher documentado. A falha inicial de autenticação PostgreSQL apontava ao outro projeto, não ao Gemini.
- [Auditoria final](../ml/evaluation/phase10_final_checks.json) aprovada: **589 testes locais passaram** (414 API, 175 Python), um opcional ignorado; build e dependências consistentes. Saúde e autenticação internas conferidas, nenhuma nova reserva na auditoria, zero schemas temporários, 67 mensagens Gmail e 17 conversas preservadas. Nenhum envio, evento externo, commit, push ou deploy.

Não foram criados dados/labels privados, treinamento sem consentimento, métricas humanas de fidelidade inexistentes, benchmark Transformer/LLM de todo o corpus ou nova etapa no roadmap. A fase 11 aguarda autorização.

## Entrega anterior — fase 9

Decisão sobre os agentes, API, schemas, limites, streaming, recuperação e teste manual: [ASSISTANT.md](ASSISTANT.md).

- Supervisor local no LangGraph, perfis e ferramentas por domínio, executor Gemini compartilhado e rejeição antes da execução para ferramenta fora do perfil. Não foram multiplicadas chamadas de modelo por especialidade. Planejamento diário central agrega Calendar real, tarefas, prazos Gmail previamente analisados e preferências locais; sugere sem escrever e reaproveita o snapshot da agenda.
- Saídas `central-plan-v1` validadas, fontes/limitações explícitas, falhas parciais sem presumir horários livres, contexto e resultados delimitados. Streaming SSE de progresso real e resposta após commit, sem simular tokens. Trace e logs de metadados, sem prompts/argumentos/credenciais.
- `requestId` idempotente, resposta atômica com as mensagens, uma execução por conversa e duas por usuário, prazo/lease/fencing, consulta por ID ou chave do cliente e recuperação de checkpoint vinculada ao mesmo pedido sem repetir modelo/ferramentas. Abandono explícito de leitura falha não descarta escrita aprovada nem substitui reconciliação. Aprovações e recibos dos domínios foram preservados; no máximo uma escrita sensível por mensagem, inclusive Gmail.
- [Homologação real](../ml/evaluation/assistant_live_results.json): modelo selecionou `central_plan`; SSE interno e callback autenticado; quatro fontes, um conflito e duas tarefas temporárias alocadas em horários sem sobreposição. Prazo veio da amostra Gmail real; tarefas e preferência eram fixtures nos serviços reais. Mesmo `requestId` não gerou novo pedido. Falha deliberada somente no estado local da conversa artificial depois do processamento permitiu recuperar o checkpoint PostgreSQL real sem repetir modelo/ferramentas; não se simulou provedor nem indisponibilidade externa.
- Aplicação separada do plano: proposta pendente sem evento Google antes da aprovação, rejeição sem gravação, aprovação positiva e recibo idempotente. Três eventos privados temporários removidos, sem convidados ou e-mails. Tarefas, preferência, conversas, execuções e checkpoints artificiais removidos; 67 mensagens preservadas. [Auditoria final](../ml/evaluation/assistant_final_checks.json).
- **Uma requisição Gemini na fase 9**, contador local de 29/11 Pacific de 1 para 2 sob teto temporário de 2, restaurado para 20 após o teste. Sem reconciliação/exclusão de reservas ou chamadas Gemini na auditoria. O contador local não mede usos externos ao LifeFlow.
- Duas migrações aditivas: `20261129010000_assistant_executions` e `20261129020000_assistant_execution_fencing`; **25 migrações aplicadas**. Sem biblioteca nova, mudança de `.env`, reset, commit, push ou deploy.

| Verificação atual | Resultado |
| --- | --- |
| API unitária, 17 suítes | 135 aprovados |
| Integração Gmail / memória / documentos | 105 / 12 / 23 aprovados |
| Integração produtividade / Calendar / automações | 34 / 36 / 40 aprovados |
| Integração assistente, PostgreSQL/HTTP/SSE | 27 aprovados |
| E2E geral | 2 aprovados |
| Python e orçamento PostgreSQL | 162 aprovados, 1 opcional ignorado |

**576 testes locais aprovados**, além da homologação real. [Regressão integrada](../ml/evaluation/assistant_integration_tests.json): sete suítes, 277 aprovados. Os testes de falhas/concorrência controladas estão separados do uso real dos provedores. Limites: roteamento heurístico com fallback geral, plano central diário, Gmail local analisado, aplicação em operação separada e disponibilidade sujeita a mudanças; sem carga, operação de vários dias, frontend ou deploy. Nenhuma nova etapa no roteiro; fase 10 aguarda autorização.

## Entrega anterior — fase 8

API, exemplos, limites, operação e teste manual: [AUTOMATIONS.md](AUTOMATIONS.md).

- Regras diárias/semanais com fuso, fila PostgreSQL durável, eventos internos transacionais e condições fechadas. Ações de resumo de e-mails, plano semanal, aviso de conflitos e sugestão de tarefa com aprovação humana própria. Avisos no LifeFlow, sem envio externo.
- Histórico por execução/tentativa, estados, leases/fencing, limite global e por usuário, idempotência, backoff/retry finito, cancelamento, pausa/retomada, expiração de propostas, retenção e quotas duráveis. Máximo de três tentativas, 45s de leitura e 16 passos lógicos; zero Gemini por rotina.
- Ferramentas do chat com prévia, hash, aprovação, recibo atômico e recuperação sem segunda chamada do modelo. Versão da fonte e condições são conferidas novamente antes da tarefa; aprovar a regra não aprova seus futuros efeitos.
- [Homologação real de workers](../ml/evaluation/automation_live_results.json) aprovada: agendamento em background, plano com Calendar real, conflito positivo de eventos privados temporários, evento interno Calendar, reavaliação explícita de prazo Gmail real, decisões positiva/negativa, repetição idempotente e cancelamento. O período do resumo tinha zero e-mails importantes; nenhum destaque foi inventado. Não se alegou observar a chegada de e-mail novo. Zero Gemini nessa rodada.
- [Tentativa inicial preservada](../ml/evaluation/automation_live_attempt1.json): consulta Calendar indisponível no processo da API iniciado em ambiente de rede restrito, com limpeza concluída. Após reinício da API com acesso ao Google, a validação passou. Falhas tipadas são preservadas para distinguir retry e permissão; nenhuma falha foi atribuída ao Gemini sem evidência.
- [Chat Gemini real](../ml/evaluation/automation_chat_live_results.json) aprovado com **uma requisição** em toda a fase 8: proposta, aprovação, recibo e recuperação de checkpoint sem duplicação. Falha de recuperação injetada somente no status da aprovação artificial após commit, sem simular o provedor. Contador local de 29/11 Pacific de 0 para 1, sob teto temporário de 1; nenhuma reconciliação ou exclusão de histórico de reservas.
- Migração aditiva `20261129000000_automations`; 23 migrações aplicadas, nenhuma biblioteca nova. Eventos, tarefa, regras e conversas temporários removidos; 67 mensagens reais preservadas. [Auditoria final](../ml/evaluation/automation_final_checks.json). Sem alteração de `.env`, reset, commit, push ou deploy.

| Verificação atual | Resultado |
| --- | --- |
| API unitária, 17 suítes | 135 aprovados |
| Integração Gmail / memória / documentos | 105 / 12 / 23 aprovados |
| Integração produtividade / Calendar | 34 / 36 aprovados |
| Integração automações | 40 aprovados |
| E2E geral | 2 aprovados |
| Python e orçamento PostgreSQL | 137 aprovados, 1 opcional ignorado |

**524 testes locais aprovados**, além das homologações reais. As falhas e os mecanismos de recuperação controlados estão separados da validação dos provedores reais. Limites: quatro ações fechadas, avisos internos, Gmail previamente sincronizado/analisado, mudanças externas Calendar observadas no sync ou na consulta agendada; sem webhook, carga ou operação de vários dias. Nenhuma nova etapa no roadmap; fase 9 aguarda autorização.

## Entrega anterior — fase 7

API, limites, arquivos, operação e teste manual: [CALENDAR.md](CALENDAR.md).

- OAuth Calendar separado do Gmail, PKCE/state consumível, tokens criptografados, escopos mínimos, refresh, desconexão local protegida e callback reutilizado por namespace. O usuário conectou a conta e ativou Calendar API após erro real `CALENDAR_API_DISABLED`; [primeira falha](../ml/evaluation/calendar_connection_attempt1.json) e [validação posterior](../ml/evaluation/calendar_connection_results.json) preservadas.
- Cinco calendários consultados; principal selecionado. Consulta ao vivo, cache de mestres/exceções, sincronização inicial/incremental, tokens/páginas duráveis, leases/fencing, recuperação 410, retries limitados, perda de permissão e cancelamentos.
- Propostas e aprovação para toda escrita, outbox com ID Google determinístico, ETag/If-Match, recibos, repetição sem nova escrita e reconciliação conservadora de resultado incerto. Sem convidados, convites ou lembretes por e-mail; eventos novos privados e popup apenas.
- Conflitos e sugestões reais, eventos recorrentes, instâncias/séries com escopo explícito, dia inteiro/fuso, integração de tarefas/Gmail e planner que respeita agenda e evita duplicar tarefa já agendada.
- [Homologação real REST/worker](../ml/evaluation/calendar_live_results.json) aprovada com zero Gemini. [Chat real](../ml/evaluation/calendar_chat_live_results.json) aprovado com **uma chamada Gemini**: proposta `calendar_from_task`, aprovação, gravação/conferência no Google, recibo idempotente e recuperação do checkpoint. [Logs reais](../ml/evaluation/calendar_chat_execution.json). A falha de recuperação foi injetada apenas no status da aprovação de teste após commit; não se simulou Gemini ou alegou falha externa.
- Todos os eventos/tarefas/conversas temporários removidos. Sessão de teste revogada e arquivo de tokens apagado; conta Calendar permanece conectada. Nenhuma solicitação de envio de e-mail. Cota local reconciliada da fase 6 passou de **2 para 3**; teto temporário de 3 limitou a homologação a uma chamada e foi restaurado para 20. Sem nova reconciliação ou apagamento do histórico de reservas.
- Migração aditiva `20261128040000_google_calendar` aplicada; 22 migrações atuais. Nenhuma biblioteca nova, reset, mudança de `.env`, commit, push ou deploy.
- [Auditoria final real](../ml/evaluation/calendar_final_checks.json): zero eventos de teste ativos no Google e zero fixtures ou escritas incertas locais; 67 mensagens Gmail preservadas, contador local em 3 e serviços saudáveis. Sem chamada Gemini durante a auditoria.

| Verificação atual | Resultado |
| --- | --- |
| API unitária, 16 suítes | 128 aprovados |
| Integração Gmail | 105 aprovados |
| Integração memória | 12 aprovados |
| Integração documentos | 23 aprovados |
| Integração produtividade | 34 aprovados |
| Integração Calendar | 36 aprovados |
| E2E geral | 2 aprovados |
| Python e orçamento PostgreSQL | 124 aprovados, 1 opcional ignorado |

**464 testes locais aprovados**, além das homologações reais. Limites: amostra pequena, calendário principal na gravação real, sem convidados, séries verificam conflito apenas na primeira ocorrência, sem reserva atômica de disponibilidade, sem polling global ou automações da fase 8. Verificação pública OAuth, carga, frontend e deploy não executados. Leia [CALENDAR.md](CALENDAR.md) antes de repetir avaliadores que gravam eventos ou usam Gemini.

## Entrega anterior — fase 6

Relatório completo, API, limites e validação: [TASKS.md](TASKS.md).

- Tarefas com CRUD, prioridades, categorias, status, subtarefas, prazos e versões; regras diárias/semanais/mensais, rotinas, lembretes internos, planejamento diário/semanal determinístico e histórico mínimo.
- Fontes Gmail/documentos/memórias/conversas com ownership, proveniência, deduplicação, privacidade e validação da versão atual. Calendário explicitamente indisponível até a fase 7.
- Ferramentas do agente, contexto de relógio/fuso autenticado, prévias e aprovação vinculadas por hash; mutações e recibos atômicos e idempotentes; renderização local sem segunda chamada Gemini.
- [Homologação da API/worker reais](../ml/evaluation/productivity_worker_results.json) aprovada, zero Gemini. A tentativa inicial de polling encontrou HTTP 429 local; o limite indevido de autenticação nas novas rotas foi corrigido, mantendo o limite geral. [Falha inicial preservada](../ml/evaluation/productivity_worker_attempt1.json).
- A [primeira tentativa Gemini](../ml/evaluation/productivity_live_attempt1.json), que retornou texto sem ferramenta, foi preservada. Após esclarecer o prompt, a [revalidação real](../ml/evaluation/productivity_live_results.json) **passou**: proposta, prévia sem escrita, aprovação, criação com datas relativas corretas em Bahia, recibo idempotente e recuperação do checkpoint PostgreSQL. [Logs reais](../ml/evaluation/productivity_chat_execution.json). A recuperação incluiu falha deliberada apenas no estado da aprovação artificial após commit, sem simular Gemini ou alegar falha externa.
- **Uma chamada nesta retomada; duas chamadas ao todo na fase 6.** O usuário confirmou painel do mesmo projeto com consumo de hoje em 1/20 e autorizou uma tentativa. A [reconciliação](../ml/evaluation/productivity_quota_reconciliation.json) preservou as 20 reservas anteriores e usou baseline informado de 1 sob teto temporário de 2, terminando em 2. Não se apagou histórico nem se confirmou um reset pelo provedor; a diferença entre painel e reservas não tem causa comprovada. Fixtures e tarefa temporária ligada ao Gmail removidas; mensagens reais preservadas. Zero e-mails enviados.
- Migração aditiva `20261128030000_productivity` aplicada; 21 migrações atuais. Biblioteca Temporal adicionada ao projeto. Sem reset, mudança de `.env`, commit, push ou deploy.

| Verificação atual | Resultado |
| --- | --- |
| API unitária, 15 suítes | 123 aprovados |
| Integração Gmail | 105 aprovados |
| Integração memória | 12 aprovados |
| Integração documentos | 23 aprovados |
| Integração produtividade | 34 aprovados |
| E2E geral | 2 aprovados |
| FastAPI e orçamento PostgreSQL | 99 aprovados, 1 ignorado |

**398 testes locais aprovados naquela entrega**, além de sua homologação real. A fase 7 foi autorizada e concluída posteriormente, conforme a seção atual.

## Entrega anterior — fase 5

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

**Total daquela entrega: 330 aprovados, zero reprovados e um ignorado.** TypeScript, build, lint da fase 5 e Prisma foram verificados. As pendências de lint global preexistentes continuam registradas na seção histórica. Limites: armazenamento local, ausência de OCR, amostra de avaliação pequena, análise generativa parcial declarada e nenhum teste de carga. A fase 6 foi iniciada posteriormente conforme a seção atual.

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

A **etapa 11 está concluída**, com os limites de validação descritos no relatório atual. A próxima etapa é **12: frontend completo**, ainda não iniciada e dependente de autorização. Não foi criado um novo estágio para a homologação.

| Etapa | Escopo |
| --- | --- |
| 6 | Tarefas, produtividade e rotinas — concluída, incluindo homologação real |
| 7 | Google Calendar — concluída, incluindo homologação real |
| 8 | Automações e agentes proativos — concluída |
| 9 | Consolidação da orquestração e assistente central — concluída |
| 10 | ML/NLP e avaliação ampliada — concluída, com limites documentados |
| 11 | Segurança, escalabilidade e observabilidade — concluída, com limites documentados |
| 12 | Frontend completo após backend/IA e autorização |
| 13 | DevOps, CI/CD e deploy autorizado |
| 14 | Documentação final e portfólio |

Os controles de backend não significam conclusão antecipada de frontend ou deploy.

