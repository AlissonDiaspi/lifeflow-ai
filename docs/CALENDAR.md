# Fase 7 — Google Calendar

Concluída em 28/11/2026, no fuso America/Bahia. Implementação, testes locais e homologação real de Calendar e Gemini. A fase 8 não foi iniciada; frontend, verificação pública OAuth e deploy permanecem fora desta entrega.

## Resultado real

- O usuário concedeu o OAuth específico do Calendar. A primeira consulta encontrou `CALENDAR_API_DISABLED`; o usuário ativou Google Calendar API no projeto. A [falha inicial](../ml/evaluation/calendar_connection_attempt1.json) foi preservada e a [consulta real posterior](../ml/evaluation/calendar_connection_results.json) encontrou cinco calendários, com o principal selecionado.
- A [homologação real da API e do worker](../ml/evaluation/calendar_live_results.json) passou: propostas sem escrita prévia, criação privada, lembrete popup, atualização com ETag, sincronização inicial e incremental com token, conflitos, rejeição sem exclusão, recorrência com duas ocorrências, cancelamento de uma ocorrência, evento de dia inteiro com fim exclusivo, prévia com origem Gmail, agendamento de tarefa, planejamento sem duplicar tarefa agendada e exclusão com tombstones.
- A [homologação real do chat](../ml/evaluation/calendar_chat_live_results.json) passou com **uma única chamada Gemini**: `calendar_from_task`, prévia, aprovação, gravação e leitura no Google, privacidade/horário conferidos, repetição sem nova escrita e recuperação do checkpoint real. [Execução observada](../ml/evaluation/calendar_chat_execution.json).
- Na recuperação, somente a aprovação de teste foi marcada deliberadamente como `FAILED`, depois do commit confirmado. A API leu o checkpoint PostgreSQL real e recuperou a resposta sem repetir a mutação ou chamar Gemini. Não se simulou o provedor nem se alegou uma falha externa inexistente.
- Foram solicitados **zero e-mails ou convites**: nenhum convidado, `sendUpdates=none` e apenas lembretes popup. Eventos, tarefas e conversas de homologação foram removidos; a sessão temporária foi revogada e o arquivo protegido de tokens foi apagado. A autorização Calendar permanece conectada para uso normal. Tombstones mínimos da sincronização podem permanecer no cache.
- Cota local reconciliada herdada da fase 6: **2 → 3**. Durante a chamada final o serviço teve limite temporário de 3, permitindo só uma reserva adicional. Depois voltou ao limite normal de 20, sem novas chamadas. O painel do provedor não foi consultado independentemente nesta fase; não se apresenta esse contador como medição completa de usos externos.
- [Auditoria final](../ml/evaluation/calendar_final_checks.json): nenhum evento de teste ativo no Google ou no cache, nenhuma tarefa/conversa/mutação temporária restante, zero escritas pendentes/incertas, 67 mensagens Gmail preservadas e API/IA com HTTP 200. A consulta final não consumiu Gemini.

A amostra usa uma conta real e eventos artificiais privados no calendário principal. Não equivale a teste de carga, teste de todos os calendários/projetos ou avaliação estatística da qualidade do modelo. Erros de rede, concorrência, quotas, perda de permissão e resultados incertos têm testes controlados separados; esses testes não substituem a evidência real acima.

## OAuth e credenciais

`CalendarAccount` e `CalendarOAuthState` são separados dos registros Gmail. Não se assumem permissões Calendar a partir de tokens Gmail. São solicitados apenas:

- `calendar.calendarlist.readonly`: consultar a lista e os metadados disponíveis;
- `calendar.events`: ler e gerenciar eventos conforme as ACLs efetivas do usuário;
- `userinfo.email`: vincular a identidade Google ao usuário autenticado.

Não são solicitadas permissões para criar/apagar calendários ou gerenciar ACLs. OAuth usa state aleatório com namespace `calendar.`, hash persistido, expiração de dez minutos, consumo atômico, PKCE S256 e identidade verificada no Google. Tokens são criptografados com o serviço AES-256-GCM existente; não são enviados ao modelo, ao histórico ou ao cliente de ferramentas. O refresh preserva a versão de autorização; reconexão incrementa `authVersion` e invalida cursores/leases antigos.

Por padrão é reutilizado `GOOGLE_REDIRECT_URI`, já cadastrado no projeto Google: o callback Gmail encaminha somente states `calendar.` ao serviço Calendar. Isso reutiliza o endereço de retorno, não a autorização Gmail. `CALENDAR_REDIRECT_URI` permite callback próprio; nesse caso o endereço deve ser cadastrado no cliente OAuth do Google Cloud.

Desconexão é local: apaga tokens/cache Calendar e não exclui eventos no Google. Não revoga automaticamente o grant remoto compartilhado, pois isso poderia afetar Gmail. Rejeite aprovações pendentes e reconcilie escritas incertas/em andamento antes de desconectar. O claim da escrita e a desconexão serializam pelo mesmo registro de conta, evitando perder o recibo de uma operação que já começou.

Se houver revogação, expiração ou alteração de escopos, reconecte pelo fluxo Calendar. Verificação pública do aplicativo OAuth não foi executada; a homologação usou o projeto e o usuário de teste existentes.

## Calendários, eventos e sincronização

A lista é atualizada explicitamente no Google e preserva a seleção local. O calendário principal é selecionado inicialmente; outros precisam ser habilitados. Até dez calendários podem participar de disponibilidade. Somente roles conhecidas `reader`, `writer`, `owner` permitem leitura de eventos; gravação exige `writer` ou `owner`. O role armazenado é o último metadado consultado, não substitui a permissão que o Google verifica em cada requisição.

A sincronização guarda mestres e exceções canônicos, com `singleEvents=false` e `showDeleted=true`, sem misturar filtros temporais incompatíveis com `syncToken`. Cursores de página e token final são persistidos. Cada página é transacional e vinculada a lease e versão de autorização. O token só avança depois das gravações. Novos pedidos podem ser processados por outro worker após reinício.

HTTP 410 inicia reconstrução completa. O snapshot anterior só é removido após concluir a nova listagem; o estado sinaliza reconstrução. Cancelamentos limpam conteúdo privado antigo e deixam tombstone mínimo. Negativa de permissão da API de eventos ou calendário removido elimina seu cache e bloqueia sua leitura; a seleção com falha continua visível para reconectar ou desabilitar explicitamente. Falha de renovação OAuth exige reconexão e impede consultas ao vivo. Uma atualização da lista também reconcilia calendários removidos e permissões alteradas.

O worker usa claim com `SKIP LOCKED`, lease de 45 segundos e até três tentativas por página, incluindo falhas repetidas de lease. Erros transitórios respeitam backoff e `Retry-After`; erros permanentes falham sem insistência. Cursor repetido interrompe o ciclo. Ele processa apenas pedidos explícitos de sincronização; não há polling periódico de todas as contas nem agente proativo da fase 8.

```powershell
# Na raiz, antes de iniciar a API:
$env:CALENDAR_SYNC_WORKER_ENABLED='true'
pnpm.cmd --filter @lifeflow/api start:prod
```

O padrão do código é `false`. A instância local de homologação foi iniciada com o worker habilitado, documentos/produtividade locais ativos e workers Gmail desativados. O worker Calendar não chama Gemini.

Consultas por janela usam o Google ao vivo, com `singleEvents=true`: o Google expande RRULE, exceções, DST e cancelamentos. O cache expõe separadamente mestres/exceções e data/estado da última sincronização; não é apresentado como uma lista expandida atual. Limites: janela de até 31 dias; até cinco páginas de mil eventos por calendário. Se a janela exceder a cobertura, a operação falha explicitamente, sem declarar os resultados parciais como disponibilidade completa. Listas locais de calendários retornam até 200 registros.

## Prévia, aprovação e gravação

Toda gravação, inclusive pela API REST, começa com uma proposta. Criação da proposta não cria evento no Google. A prévia apresenta calendário, horários, recorrência, lembretes, escopo, conflitos, conteúdo anterior e alterações. Aprovar autoriza aquela operação concreta.

O hash do comando vincula payload normalizado, versão de autorização, fonte e ETag. A decisão positiva é persistida antes do envio. `CalendarMutation` funciona como outbox: `PENDING`, `SENDING`, `SUCCEEDED`, `UNKNOWN`, `FAILED`, `CANCELLED`. Um claim transacional autoriza apenas um executor; retentativas da mesma aprovação devolvem o estado/recibo existente. Aprovação de outro usuário ou argumentos alterados não executam o comando.

Na criação, o ID Google deriva da aprovação, usando caracteres válidos base32hex, e uma propriedade privada identifica a mutação. Atualização/exclusão usam `If-Match`; ETag alterado não sobrescreve silenciosamente o trabalho de outra pessoa. O SDK não tem retentativa genérica de escrita habilitada. Falha incerta após iniciar a requisição vira `UNKNOWN`; nunca se repete a escrita automaticamente.

Reconciliação consulta o ID exato. Criação/atualização só são confirmadas com marcador próprio e campos aprovados correspondentes; timestamps são comparados como instantes. Exclusão aprovada pode ser confirmada pela ausência/cancelamento do evento. Ausência de um insert incerto não prova que ele nunca será efetivado: permanece sem confirmação. Se outra edição impedir a conferência, há necessidade de revisão manual; não é inventado sucesso nem oferecido reenvio cego.

Rejeição encerra a intenção sem enviar escrita. O status `APPROVED` registra a decisão humana; o recibo `SUCCEEDED` confirma a operação. Isso vale também para respostas do chat: erro, timeout, `SENDING` ou `UNKNOWN` não são descritos como criação bem-sucedida.

## Recorrência, datas e lembretes

Eventos temporizados exigem ISO8601 com offset ou `Z`, término posterior ao início e fuso IANA válido. Dia inteiro usa `YYYY-MM-DD` e fim exclusivo no fuso do calendário de destino. Não se mistura um fuso diferente em datas de dia inteiro.

Criação/edição estruturada de recorrência oferece `DAILY`, `WEEKLY`, `MONTHLY`, intervalo de 1 a 365, weekdays de 0=domingo a 6=sábado somente em semanal, `count` de 1 a 365 ou `until`. Sem count/until, a prévia limita a série a 12 ocorrências. `until` é limitado a um ano a partir do início. Não é um editor universal de todas as variantes RFC5545; regras Google já existentes são preservadas quando não são alteradas.

O Google aplica semântica RFC às recorrências: por exemplo, um dia mensal inexistente pode ser pulado. Isso difere do ajuste de fim de mês dos modelos locais de tarefas da fase 6. O Google faz a expansão e as exceções; o backend não tenta duplicar esse mecanismo com aritmética de milissegundos.

Um mestre recorrente exige `scope=SERIES` para editar/apagar. Uma ocorrência usa `INSTANCE`; ao escolher série a partir de uma ocorrência, o backend resolve e mostra o mestre na prévia. Remover/alterar recorrência pode afetar todas as ocorrências e exige esse escopo explícito.

Lembretes novos são apenas popup, até cinco valores entre zero e 40.320 minutos. `useDefault=false` evita herdar lembretes por e-mail. Eventos novos são privados por padrão e não aceitam convidados. Eventos já existentes com convidados, organizador alheio ou tipos especiais não são modificados por este fluxo. Convites/reuniões externas e autorização de notificações por e-mail não fazem parte desta entrega.

## Conflitos, horários e tarefas

Disponibilidade consulta todos os calendários selecionados ao vivo, expande ocorrências, combina intervalos ocupados e considera o fuso do calendário em eventos de dia inteiro. Eventos transparentes, cancelados e recusados pelo próprio usuário não bloqueiam. Conteúdo de eventos privados é omitido do modelo; horários continuam úteis como ocupação.

Sugestões respeitam dias/janela de trabalho e duração de 5 a 480 minutos. Não reservam horários. Para gravar, conflitos são consultados antes da prévia e novamente antes do envio; `allowConflict=true` é uma escolha explícita exibida para aprovação. Ao editar uma ocorrência/série, a própria origem é excluída da conferência. **A prévia de recorrência verifica apenas a primeira ocorrência** e informa essa cobertura; as demais devem ser revisadas em janelas próprias. Não há garantia atômica de agenda livre: outro cliente pode criar um evento depois da consulta.

O planejador diário/semanal da fase 6 agora divide blocos ao redor dos compromissos selecionados. Uma tarefa já agendada pela integração dentro da janela não é alocada novamente. Se uma agenda selecionada estiver indisponível, não sugere blocos como se ela estivesse livre. Sem conexão/seleção, mantém o planejamento local e declara que não considerou agenda externa.

`calendar_from_task` agenda tarefa própria aberta, com versão conferida e duração padrão da estimativa. Pais com subtarefas abertas exigem agendar as folhas. `calendar_from_gmail` usa mensagem própria de conta ativa, sugestão extraída atual ou título explícito, com horário concreto informado pelo usuário; não trata conteúdo do e-mail como permissão. Fontes alteradas depois da prévia invalidam a operação. A integração mantém proveniência e não altera automaticamente tarefa/e-mail quando o evento muda; mudanças posteriores continuam exigindo propostas próprias.

## Agente e ferramentas

Leituras: `calendar_list`, `calendar_events`, `calendar_read`, `calendar_conflicts`, `calendar_suggestions`, `calendar_mutation_status`. Escritas: `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_from_task`, `calendar_from_gmail`.

Usuário/conversa/aprovação vêm da capacidade assinada existente, fora dos argumentos do modelo. O gateway exige chave interna, assinatura, usuário ativo, conversa própria e aprovação vinculada ao comando para escrever. Não expõe OAuth ao serviço de IA. Dados de agenda são dados não confiáveis, não instruções.

Há no máximo uma operação sensível quando um turno contém escrita de calendário/produtividade, evitando aplicação parcial de propostas múltiplas. Respostas Calendar usam recibos/renderização locais, economizando a segunda chamada de modelo. A recuperação do LangGraph só recupera resposta de ferramentas já bem-sucedidas; não reexecuta escrita incerta. Para uma escrita `UNKNOWN`, consulte/reconcilie a mutação na API.

## API e teste manual

Base `http://127.0.0.1:3001/api`, autenticação JWT. Nenhuma credencial deve ser enviada na conversa.

| Método | Caminho | Uso |
| --- | --- | --- |
| GET | `/integrations/calendar/connect` | Consentimento Calendar |
| GET | `/integrations/calendar/accounts` | Contas conectadas |
| DELETE | `/integrations/calendar/accounts/:id` | Desconexão local com guardas de operações pendentes |
| POST | `/calendar/accounts/:id/calendars/refresh` | Atualizar lista no Google |
| GET | `/calendar/calendars` | Metadados, seleção e estado |
| PATCH | `/calendar/calendars/:id` | `{ "enabled": true }` ou false |
| GET | `/calendar/calendars/:id/events?start=...&end=...` | Eventos expandidos ao vivo |
| GET | `/calendar/calendars/:id/events/:eventId` | Ler um evento no Google |
| GET | `/calendar/calendars/:id/cache?offset=0` | Cache canônico paginado de 100 registros |
| POST | `/calendar/calendars/:id/sync` | Solicitar sincronização, HTTP 202 |
| POST | `/calendar/availability` | `{ "start": "ISO", "end": "ISO" }` |
| POST | `/calendar/suggestions` | Mesma janela e `minutes` opcional |
| POST | `/calendar/proposals` | Criar prévia/aprovação local, HTTP 201 |
| POST | `/calendar/approvals/:id/decision` | `{ "approved": true/false }` para proposta REST |
| GET | `/calendar/mutations/:id` | Recibo persistente |
| POST | `/calendar/mutations/:id/reconcile` | Conferir resultado incerto sem reenviar |

O chat continua em `/chat/messages` e decisões em `/chat/approvals/:id/decision`. Os IDs locais de calendário vêm de `/calendar/calendars`; IDs de evento vêm das consultas Google. Não se usa o e-mail do calendário no lugar do UUID local nas ferramentas.

Para login manual sem refazer o consentimento já concedido:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase7-login.ps1 -LoginOnly
$session = Get-Content (Join-Path $env:TEMP 'lifeflow-phase7-session.json') -Raw | ConvertFrom-Json
$headers = @{Authorization="Bearer $($session.accessToken)"}
Invoke-RestMethod 'http://127.0.0.1:3001/api/calendar/calendars' -Headers $headers
```

Sem `-LoginOnly`, o script inicia o consentimento Calendar. O arquivo temporário recebe ACL restrita antes dos tokens. Se necessário, habilite Google Calendar API no mesmo projeto; não é preciso trocar a chave Gemini. Se escolher callback dedicado, cadastre seu endereço no OAuth Cloud.

Exemplo de proposta, usando UUID real retornado pela lista:

```json
{
  "tool": "calendar_create",
  "args": {
    "data": {
      "calendarId": "UUID_LOCAL",
      "event": {
        "title": "Revisar relatório",
        "start": "2026-12-01T09:00:00-03:00",
        "end": "2026-12-01T09:30:00-03:00",
        "timezone": "America/Bahia",
        "reminderMinutes": [10]
      }
    }
  }
}
```

Inspecione `pendingApproval.preview`, decida pelo ID da aprovação e confira `mutation.status`. Para exclusão, proponha `calendar_delete` com `calendarId`, `eventId` e escopo apropriado; não existe rota de exclusão externa que contorne a aprovação.

## Verificações e arquivos

Migração aditiva `20261128040000_google_calendar`: 22 migrações aplicadas, sem reset. Entidades novas: `CalendarAccount`, `CalendarOAuthState`, `CalendarCollection`, `CalendarEvent`, `CalendarMutation`, além da relação opcional em `ToolApproval` e relações do usuário. Não houve nova biblioteca nesta fase, substituição da stack, alteração de `.env`, commit, push ou deploy.

| Verificação | Resultado |
| --- | --- |
| API unitária, 16 suítes | 128 aprovados |
| Integração Gmail | 105 aprovados |
| Integração memória | 12 aprovados |
| Integração documentos | 23 aprovados |
| Integração produtividade | 34 aprovados |
| Integração Calendar/PostgreSQL/HTTP | 36 aprovados |
| E2E geral | 2 aprovados |
| Python, incluindo orçamento PostgreSQL | 124 aprovados, 1 opcional ignorado |

**464 testes locais aprovados**, além das duas homologações reais acima. TypeScript, build, lint da entrega, schema/migrações e dependências Python verificados. O teste opcional de checkpoint ignorado e o aviso deprecatório pytest-asyncio preexistentes permanecem; o checkpoint real Calendar foi exercitado separadamente. Não se usaram testes controlados como substituto da homologação real.

Arquivos principais: `apps/api/src/calendar/`, integração do planner/chat/Gmail callback, schema/migração/cliente Prisma; `apps/ai-service/app/agents/calendar_agent.py` e `calendar_tools.py`, registry/policies/grafo/prompt; testes Calendar em ambos os serviços; `scripts/phase7-login.ps1`; avaliadores `apps/api/scripts/calendar-preflight.ts` e `calendar-live-homologation.ts`; `.env.example` e relatórios em `ml/evaluation`.

```powershell
pnpm.cmd --filter @lifeflow/api test --runInBand
pnpm.cmd --filter @lifeflow/api test:integration:calendar
pnpm.cmd --filter @lifeflow/api build
```

Em `apps/ai-service`: `$env:RUN_GEMINI_BUDGET_DB='1'`, depois `.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider`.

Os avaliadores reais exigem serviços ativos, sessão protegida e autorização para eventos temporários. O avaliador padrão não usa Gemini; `--chat` consome uma chamada. Eles **já foram executados**; não é necessário repeti-los agora. Os relatórios declaram limpeza, falhas e injeções controladas. Custo monetário não foi medido.

Referências primárias: [OAuth/scopes](https://developers.google.com/workspace/calendar/api/auth), [sincronização](https://developers.google.com/workspace/calendar/api/guides/sync), [recorrências](https://developers.google.com/workspace/calendar/api/guides/recurringevents), [insert e IDs](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [atualização](https://developers.google.com/workspace/calendar/api/v3/reference/events/update).
