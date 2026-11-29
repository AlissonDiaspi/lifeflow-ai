# Fase 6 — tarefas, produtividade e rotinas

Fase concluída em 28/11/2026, autorizada pelo usuário: implementação, testes locais e **homologação real do fluxo generativo de produtividade**. Naquela entrega Calendar, frontend e deploy ainda não tinham sido iniciados. A integração Calendar foi implementada posteriormente na [fase 7](CALENDAR.md); frontend e deploy permanecem pendentes.

## Estado verificado

- CRUD de tarefas, prioridades, categorias, status, subtarefas, prazos, recorrências, rotinas, lembretes internos, planejamento diário/semanal, histórico e ferramentas de produtividade implementados.
- [Homologação da API e dos workers reais](../ml/evaluation/productivity_worker_results.json): aprovada, zero Gemini. Incluiu uma ponte com e-mail real já sincronizado, documento público extraído pelo FastAPI, memória privada, notificações e sete ocorrências recorrentes.
- A primeira execução encontrou HTTP 429 **da API local**, porque o limite nomeado `auth` também atingia consultas de lembretes. As novas rotas mantêm autenticação e o limite geral de 60/minuto, dispensando apenas aquele limite de 5/minuto. [Tentativa preservada](../ml/evaluation/productivity_worker_attempt1.json).
- A [primeira tentativa Gemini](../ml/evaluation/productivity_live_attempt1.json) retornou HTTP 200 com texto, sem propor `task_create`; nenhuma tarefa foi criada ou aprovada nessa tentativa. [Logs preservados](../ml/evaluation/productivity_chat_execution_attempt1.json). Não foi um HTTP 503/504, timeout ou erro de credencial.
- As instruções passaram a distinguir preparar uma proposta de executá-la. A [revalidação real](../ml/evaluation/productivity_live_results.json) **passou**: Gemini → proposta `task_create` → prévia sem escrita → aprovação → tarefa com título/prioridade/categoria/estimativa e datas relativas corretas no fuso Bahia → recibo → repetição sem duplicação → recuperação do checkpoint real. [Logs reais](../ml/evaluation/productivity_chat_execution.json).
- A recuperação foi testada marcando deliberadamente **apenas a aprovação artificial** como `FAILED` após confirmar seu commit. A API de recuperação leu o checkpoint PostgreSQL real e não repetiu a escrita. Essa injeção de falha local está declarada no relatório; não se simulou resposta Gemini nem se alegou uma indisponibilidade externa nessa execução.
- Foram **duas chamadas Gemini na fase 6: uma na primeira tentativa e uma nesta retomada**. Aprovação, repetição e recuperação consumiram zero chamadas adicionais. A amostra é uma tarefa artificial, não uma métrica de qualidade geral do modelo.
- O contador local conservador havia chegado a 20 reservas. O usuário apresentou painel com **1/20 RPD**, confirmou que era o mesmo projeto e o consumo de hoje e autorizou **somente uma nova tentativa**. A [reconciliação auditada](../ml/evaluation/productivity_quota_reconciliation.json) preservou a fotografia das 20 reservas em outro registro e usou baseline informado de 1, sem apagar histórico nem alegar reset confirmado. Durante a execução, o serviço teve teto temporário de 2: saldo para uma chamada. O contador reconciliado terminou em 2; o consumo do painel não foi consultado independentemente. A causa exata da diferença entre reservas locais e painel não foi comprovada.
- [Auditoria final](../ml/evaluation/productivity_final_checks.json): 21 migrações, serviços API/IA com HTTP 200, 67 mensagens Gmail reais preservadas e nenhuma conta/tarefa temporária de homologação ou schema de teste restante.
- Contas, tarefas, documentos e checkpoints artificiais foram removidos. A tarefa temporária ligada ao Gmail real foi removida, preservando a mensagem e seu registro de criação/exclusão no histórico. Nenhum e-mail enviado; nenhuma credencial ou `.env` alterada.

## Modelo e regras

Migração aditiva `20261128030000_productivity`, a 21ª do banco. Novas entidades: `Task`, `TaskCategory`, `TaskSeries`, `Routine`, `TaskEvent`, `TaskNotification`, `ProductivitySettings` e `TaskCommandReceipt`. `ToolApproval.operationHash` vincula a prévia ao comando e às versões de suas fontes. Não houve reset ou mudança de migração já aplicada.

Uma tarefa tem título, descrição, prioridade `LOW/MEDIUM/HIGH/URGENT`, status `TODO/IN_PROGRESS/DONE/CANCELLED`, categoria, pai opcional, prazo, lembrete, estimativa de 5 a 480 minutos, privacidade e versão. Datas de entrada exigem ISO8601 com offset ou `Z`; `null` remove prazo/lembrete. O lembrete não pode ficar depois do prazo. Limites: 10 mil tarefas e 100 categorias por usuário. Categorias iguais após normalização são deduplicadas; remover categoria preserva suas tarefas.

Atualizações e exclusões exigem a versão atual. Transações bloqueiam o usuário para serializar alterações concorrentes, preservar limites e evitar duplicação por fonte. A hierarquia limita ancestrais a cinco, rejeita ciclos e pais de terceiros ou fechados. Um pai com subtarefas abertas não pode ser concluído/cancelado; uma tarefa com filhos não é excluída implicitamente. Mova ou exclua as folhas primeiro. A privacidade de um pai é herdada pelos descendentes; tornar o pai público não divulga automaticamente os filhos.

O histórico registra IDs opacos, ação, nomes de campos, origem e data; não duplica títulos/descrições. Excluir tarefa elimina suas notificações e mantém esse histórico mínimo. Recibos de aprovação não contêm títulos, descrições ou conteúdo das fontes.

## Recorrências, rotinas e recuperação

Regras suportadas: `DAILY`, `WEEKLY`, `MONTHLY`, intervalo de 1 a 365, início obrigatório, término opcional inclusivo, fuso IANA e antecedência do lembrete em minutos. `weekdays` usa 0=domingo até 6=sábado e só se aplica a `WEEKLY`. Sem dias explícitos, usa o dia do início. Não é um interpretador completo de RRULE.

A aritmética de calendário usa `@js-temporal/polyfill`, preservando o horário local. Horário inexistente durante avanço de DST usa resolução `compatible`; horário repetido usa a primeira ocorrência. Uma recorrência ancorada em 31/01 passa por 28/02 e volta a 31/03. O fuso omitido herda as configurações do usuário na criação; alterações parciais de uma regra preservam seu fuso anterior.

O worker gera uma janela móvel de sete dias corridos, até 20 ocorrências por regra a cada transação, com cursor persistente e unicidade `(seriesId, occurrenceAt)`. Reinícios e workers concorrentes não duplicam ocorrências. Datas perdidas durante indisponibilidade são puladas, sem criar backlog retroativo. O worker verifica até 20 usuários e 20 séries por usuário por ciclo; o limite de tarefas pausa a série. Existem até 200 modelos recorrentes e 50 rotinas por usuário.

Rotinas agrupam de 1 a 20 modelos. Cada etapa pode ter `offsetMinutes`; sem ele, o início segue as estimativas anteriores. Todos os inícios devem permanecer no mesmo dia local do início da rotina. Alterar, pausar ou excluir uma rotina/modelo afeta apenas **novas gerações**: tarefas já materializadas ficam disponíveis para revisão explícita. Etapas existentes podem ser editadas pelas rotas de séries. Não se prometem cancelamento retroativo ou reagendamento automático de tarefas já criadas.

Lembretes são notificações **internas à aplicação**. O worker encontra tarefas abertas com lembrete vencido, grava uma notificação deduplicada por tarefa/instante e marca o processamento na mesma transação. Ao reiniciar, lembretes vencidos ainda pendentes são recuperados. Marcar leitura é idempotente. Não há envio de e-mail, push, aviso do Windows ou serviço instalado no sistema operacional.

Ativação explícita na API:

```powershell
$env:PRODUCTIVITY_WORKER_ENABLED='true'
pnpm.cmd --filter @lifeflow/api start:prod
```

O worker roda a cada cinco segundos enquanto a API está ativa; o padrão no código é `false`. A instância local de validação foi iniciada com ele ativo e os workers Gmail desativados. Não chama Gemini. Falha transitória de transação deixa o trabalho no banco para o próximo ciclo; geração e notificação são atômicas e deduplicadas. Ao fechar a API, não há execução de lembretes.

## Planejamento e fontes

Planejamento é determinístico e não consome Gemini. Usa fuso, dias úteis, janela de trabalho e capacidade diária configurados; começa após a hora atual, exclui tarefas fechadas e considera somente folhas para não contar pai e subtarefa duas vezes. Ordena por atraso, prioridade e prazo, divide estimativas entre dias e informa esforço ainda não alocado. Dias sem expediente têm capacidade zero. Datas de planejamento vão de hoje a um ano à frente. O plano não altera status nem cria compromissos.

Memórias ativas relevantes e não privadas são recuperadas localmente como contexto informativo com referência; texto de memória não vira regra executável. Apenas configurações explícitas definem capacidade e janela de trabalho. Ferramentas do agente omitem tarefas privadas das listas e usam `Tarefa privada` em blocos de planejamento, sem enviar título/descrição privados. A resposta do agente limita a exibição a 20 blocos e informa os omitidos; a API do proprietário retorna o plano completo.

Na entrega da fase 6, `calendarAvailable=false` informava ausência de integração externa. A [fase 7](CALENDAR.md) passou a consultar os calendários selecionados ao vivo, dividir blocos ao redor dos compromissos, não duplicar tarefas já agendadas e falhar sem sugerir disponibilidade quando uma agenda selecionada não pode ser consultada. Sem conexão/seleção, o plano continua local com aviso explícito.

Uma tarefa promovida mantém tipo, ID, referência e versão da origem:

| Origem | Condições |
| --- | --- |
| Gmail | Conta ativa do próprio usuário; usa sugestões/prazo apenas quando a análise corresponde ao hash atual. Com análise desatualizada, exige título explícito e não reaproveita prazo antigo. Não altera nem envia o e-mail. |
| Documento | Documento ou chunk da versão atual, pronto/indexado e não excluído; pode usar achado extraído ou título explícito. Prazo apenas de data vira 23:59:59 no fuso do usuário. |
| Memória | Memória própria ativa e não expirada; tarefa herda privacidade. Não modifica a memória. |
| Conversa | Conversa própria e título explícito do usuário; não transforma resposta do assistente em fato automaticamente. |

Promoções iguais da mesma fonte/versão/hash/índice são deduplicadas. Conteúdo de origem é dado, nunca autorização de escrita. Alterações de fonte entre prévia e execução invalidam a proposta. Excluir uma fonte não exclui automaticamente uma tarefa que o usuário já promoveu.

## Chat e aprovação

Ferramentas de leitura: `task_list`, `task_plan`, `task_notifications`, `routine_list`, `task_series_list`. Listas de modelos não expõem títulos privados; rotinas com alguma etapa privada ficam fora da consulta do agente. Rotinas e séries podem ser selecionadas por ID ou nome/título exato único. Ferramentas de escrita: `task_create`, `task_update`, `task_delete`, `task_from_source`, `task_series_create/update/delete`, `routine_create/update/delete`.

O contexto autenticado de usuário/conversa/aprovação usa a capacidade JWT curta existente, fora dos argumentos do modelo. O relógio e fuso chegam do backend em contexto de requisição, sem depender da máquina do modelo. A API interna exige chave interna, assinatura, conversa do usuário ativo e, para escrita, decisão positiva persistida. Argumentos inesperados e tentativas de escolher outro usuário são rejeitados.

Uma escrita por mensagem: o grafo rejeita propostas com mais de uma operação sensível quando incluem produtividade, antes de executar qualquer ferramenta. A API calcula prévia e hash com versão da tarefa/fonte e defaults relevantes. Uma proposta inválida é rejeitada sem executar escrita e sua interrupção é liberada. Atualizar/excluir pode selecionar ID ou título exato único de tarefa não privada; ambiguidade exige ID.

Após aprovação, a API trava a proposta, verifica decisão, argumentos e hash, e grava alteração, evento e recibo na mesma transação. Repetir a mesma capacidade/comando retorna o recibo; não repete a mutação, inclusive se a tarefa já tiver sido excluída depois. Argumentos diferentes, alteração posterior de versão ou fonte e aprovação de terceiros não executam o comando.

Respostas de produtividade usam recibos e renderização locais, sem uma segunda chamada LLM. `APPROVED` registra a decisão do usuário; o recibo confirma o commit da operação. Um erro/timeout não é apresentado como sucesso. A recuperação existente do chat só retoma resposta de checkpoint com ferramentas já bem-sucedidas; não repete automaticamente escrita incerta. Consulte o recibo quando o resultado for incerto. Se não houver recibo nem checkpoint recuperável, é necessária reconciliação antes de uma nova proposta.

Esses mecanismos têm testes controlados de grafo e integração PostgreSQL/HTTP. **O fluxo real Gemini → proposta → aprovação → escrita → recuperação foi concluído na revalidação**, com uma única chamada do provedor. A execução anterior que parou na resposta textual permanece arquivada; nenhum sucesso controlado substitui a evidência real.

## API autenticada

Base `http://127.0.0.1:3001/api`, cabeçalho `Authorization: Bearer <access-token>`; credenciais somente no terminal.

| Método | Caminho em `/tasks` | Uso |
| --- | --- | --- |
| GET / POST | `/` | Listar (50/página) ou criar tarefa |
| GET / PATCH / DELETE | `/:id` | Ler, atualizar ou excluir; PATCH exige `version`, DELETE usa `?version=N` |
| GET | `/history?taskRef=ID&offset=0` | Histórico próprio, 100 por página |
| GET / POST | `/categories` | Categorias |
| PATCH / DELETE | `/categories/:id` | Editar ou desvincular categoria |
| GET / PATCH | `/settings` | Fuso, janela, dias e capacidade de trabalho |
| GET | `/plan?period=day` ou `week`, `&start=YYYY-MM-DD` | Sugestão local |
| GET | `/notifications` | Até 50 notificações mais recentes |
| PATCH | `/notifications/:id/read` | Marcar leitura |
| POST | `/from-source` | Promover fonte própria |
| GET / POST | `/series` e `/routines` | Listar ou criar regras/rotinas |
| PATCH / DELETE | `/series/:id` e `/routines/:id` | Editar por versão ou excluir com `?version=N` |
| GET | `/approvals/:id/preview` | Prévia e validade atual do hash |
| GET | `/approvals/:id/receipt` | Recibo confirmado ou 404 sem confirmação |

Filtros de listagem: `status`, `priority`, `categoryId`, `overdue=true`, `query`, `offset`. As mutações REST são ações explícitas autenticadas do proprietário; as escritas escolhidas pelo agente passam adicionalmente pela aprovação. Decisões/recuperação continuam nas rotas existentes `/chat/approvals/:id/decision` e `/recover`. O gateway de ferramentas não aceita token de acesso no lugar da capacidade interna.

Exemplo de criação:

```json
{
  "title": "Revisar relatório",
  "priority": "HIGH",
  "categoryName": "Trabalho",
  "estimateMinutes": 30,
  "dueAt": "2026-12-01T17:00:00-03:00",
  "remindAt": "2026-12-01T16:00:00-03:00"
}
```

Exemplo de série:

```json
{
  "frequency": "WEEKLY",
  "weekdays": [1, 3, 5],
  "startsAt": "2026-11-30T09:00:00-03:00",
  "timezone": "America/Bahia",
  "task": {"title": "Estudar", "estimateMinutes": 25}
}
```

## Verificações e repetição da homologação

Testes locais: API unitária 123; Gmail 105; memória 12; documentos 23; produtividade 34; E2E geral 2; Python 99 aprovados e um teste opcional de checkpoint ignorado. **398 aprovados**, sem usar Gemini nesses testes. Cobrem ownership, versões, subtarefas, privacidade, fontes atuais/expiradas, concorrência, DST, fim de mês, cursor, pausa, rollback, lembretes após indisponibilidade, capacidade, argumentos adulterados, recibos, rejeição e resposta sem segunda chamada. Build, TypeScript, lint dos arquivos da entrega e Prisma são verificados separadamente. Permanecem os problemas antigos de lint global já documentados e o aviso pytest-asyncio.

```powershell
pnpm.cmd --filter @lifeflow/api test --runInBand
pnpm.cmd --filter @lifeflow/api test:integration:tasks
pnpm.cmd --filter @lifeflow/api build
```

Em `apps/ai-service`:

```powershell
$env:RUN_GEMINI_BUDGET_DB='1'
.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider
```

Com API, IA e banco locais ativos e worker de produtividade habilitado, em `apps/api`:

```powershell
# Dados temporários, zero Gemini; não envia e-mails.
node dist/scripts/productivity-homologation.js

# Consome uma chamada real; execute somente com saldo e autorização. Homologação já concluída.
node dist/scripts/productivity-homologation.js --real-gemini
```

O segundo comando consulta a cota antes de chamar o provedor e recusa execução com 20/20. Confirma proposta real, prévia sem escrita, aprovação, datas relativas em Bahia, recibo idempotente e recuperação real do checkpoint. Se algum requisito falhar, mantém `FAILED`; não substitui por resultado controlado. A homologação está concluída e não exige repetir esse comando agora. Isso não cria uma nova etapa no roadmap.

Referências de implementação: [Temporal — ZonedDateTime](https://tc39.es/proposal-temporal/docs/zoneddatetime.html), [polyfill oficial](https://github.com/js-temporal/temporal-polyfill), [function calling do Gemini](https://aistudio.google.com/docs/function-calling).
