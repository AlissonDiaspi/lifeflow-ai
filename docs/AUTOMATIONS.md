# Automações e agentes proativos — fase 8

Implementação em `apps/api/src/automations`, ferramentas em `apps/ai-service/app/agents/automation_tools.py`. Fase 9 não iniciada. Não há frontend ou deploy nesta entrega.

## Comportamento

| Pedido | Regra | Resultado |
| --- | --- | --- |
| Resumir meus e-mails importantes às 8h | `SCHEDULE` / `EMAIL_DIGEST`, `hour: 8` | Aviso interno com resumo extrativo das últimas 24h de mensagens sincronizadas |
| Sugerir tarefa ao detectar um prazo em e-mail | `GMAIL_DEADLINE` / `SUGGEST_TASK` | Proposta com título, prazo e referência; tarefa criada somente após decisão positiva própria |
| Organizar a próxima semana todo domingo | `SCHEDULE` / `WEEKLY_PLAN`, `frequency: WEEKLY`, `weekday: 0` | Plano dos sete dias seguintes, considerando tarefas, capacidade e agenda consultada no Google; nenhuma reserva automática |
| Avisar sobre conflitos de agenda | `CALENDAR_CHANGED` / `CHECK_CONFLICTS`, ou horário diário | Consulta real aos calendários selecionados, detecta sobreposições e publica aviso interno |

Entrega significa **notificação dentro do LifeFlow**, consultável pela API. Não significa envio de e-mail, push ou aviso do sistema operacional. Nenhuma ação de automação chama Gmail send, cria eventos Google ou executa código fornecido pelo usuário. As rotinas não usam Gemini; a interpretação inicial de um pedido pelo chat usa o orçamento global existente.

O chat oferece `automation_create`, `automation_list` e `automation_history`. Criar pelo chat prepara uma prévia e uma aprovação humana, com hash dos argumentos, recibo atômico e recuperação de checkpoint. A aprovação da regra nunca aprova suas futuras sugestões de tarefas. O cadastro REST é uma ação explícita do usuário autenticado; cada tarefa sugerida continua exigindo aprovação separada.

## Fila, relógio e recuperação

- PostgreSQL é a fila durável, sem Redis ou outro serviço novo. `AutomationRule`, `AutomationEvent`, `AutomationRun`, `AutomationAttempt`, `AutomationNotice` e `AutomationUsage` mantêm regras, outbox, estados, tentativas, entregas e quotas.
- Migração aditiva `20261129000000_automations`; 23 migrações aplicadas. Sem reset, alteração de tabelas antigas ou biblioteca nova. Os gatilhos PostgreSQL gravam somente IDs/metadados de evento na mesma transação da fonte.
- Agenda diária/semanal com hora, minuto, fuso IANA e domingo = 0. Temporal resolve lacunas DST avançando o horário e usa a primeira ocorrência em uma sobreposição; uma execução por data local. Após indisponibilidade, enfileira no máximo uma ocorrência atrasada e avança para o próximo horário, sem reproduzir todos os dias perdidos.
- O worker consulta a fila a cada três segundos e não sobrepõe seus próprios polls. A claim usa lock transacional, limite global e índice único parcial para uma execução `RUNNING` por usuário. Identificador de lease impede que um worker antigo publique resultado depois de cancelamento ou recuperação.
- Cada tentativa tem 45s de orçamento de leitura, lease de 60s e transação final limitada a 15s. Verificações entre páginas, timeout HTTP existente e máximo de passos impedem laços indefinidos. Uma leitura já iniciada pode terminar após cancelamento; somente a transação com lease válido pode publicar efeito local.
- Até três tentativas, incluindo leases expirados. Falhas transitórias usam backoff de 30/60s com jitter e respeitam `retry-after`, limitado a uma hora. Permissão negada ou configuração inválida encerra sem retry. Reiniciar o processo não zera tentativas ou quota.
- Estados: `QUEUED`, `RUNNING`, `RETRY_WAIT`, `WAITING_APPROVAL`, `SUCCEEDED`, `SKIPPED`, `FAILED`, `CANCELLED`, `REJECTED`. Ausência de conflito é `SKIPPED` com o resultado da consulta; indisponibilidade nunca é descrita como agenda livre.
- Idempotência: chave por regra/horário, evento ou solicitação manual, recibo por aprovação de chat, uma notificação por execução e deduplicação da tarefa por fonte. Repetir uma decisão concordante devolve o resultado salvo; decisão oposta recebe 409.
- Pausar uma regra cancela sua fila, leases e propostas ainda abertas. Retomar agenda para o próximo horário. Cancelar execução não desfaz uma tarefa já aprovada. Propostas expiram em sete dias; histórico terminal/notificações e quotas antigas são retidos por 90 dias. Eventos aguardam despacho por até 48h e são removidos após sete dias quando não sustentam trabalho ativo.

| Limite por usuário, persistente | Valor |
| --- | --- |
| Regras cadastradas, incluindo pausadas | 20 |
| Execuções abertas, incluindo propostas | 100 |
| Admissões por dia UTC | 100 |
| Tentativas por dia UTC | 40 |
| Execuções simultâneas por usuário / global | 1 / 4 |
| Tentativas por execução | 3 |
| Passos lógicos por tentativa | 16 |
| Gemini por execução automática | 0 |

Atingir a quota de tentativas adia para o próximo dia UTC sem iniciar nova tentativa; atingir a quota de admissão impede novos jobs e mantém eventos pendentes para despacho posterior dentro da janela. Os limites Gemini continuam seguindo o dia **Pacific** e o teto global de 20; são quotas distintas. Reservas históricas não foram apagadas ou reconciliadas nesta fase.

## Fontes e condições

O evento Gmail ocorre depois de uma análise `COMPLETED` com prazo e hash atual. Não roda uma nova análise, não altera mensagens e não faz backfill automático. Mensagens novas precisam primeiro dos mecanismos de sincronização/análise da fase 3. Os workers Gmail que usam Gemini continuam desligados nesta homologação para preservar a cota.

Uma regra Gmail pode restringir `accountId`, `unreadOnly`, `importantOnly`, `minimumPriority` e, para sugestões, `dueWithinDays: 1..90`. Condições são combinadas com **E**; `importantOnly` usa a marca de importância sincronizada do Gmail. Não há expressões arbitrárias, regex fornecida pelo usuário, URLs, shell, código ou loops configuráveis.

Antes de propor e novamente antes de aprovar uma tarefa, a fonte deve pertencer ao usuário e à conta ativa, continuar não resolvida e satisfazer as condições. A decisão bloqueia a mensagem durante a conferência da versão e compara o hash do conteúdo preparado com a prévia. Mudança de título/prazo/fonte ou condição invalidada exige cancelar a proposta e obter uma nova; não se adapta a tarefa silenciosamente depois do consentimento.

Eventos Calendar são emitidos ao concluir sincronização de calendário selecionado ou confirmar mutação local no Google. Alterações feitas fora do LifeFlow são observadas quando uma sincronização é solicitada e concluída; não foi acrescentado polling global nem webhook Google. A regra agendada de conflitos consulta o Google diretamente em seu horário.

Conflitos usam até dez calendários, sete dias, 2.000 eventos relevantes e 50 pares apresentados. Paginação incompleta ou limite de passos gera falha explícita. Eventos transparentes, cancelados e recusados pelo próprio usuário são ignorados; intervalos apenas encostados não conflitam. Títulos privados são ocultados. O plano semanal considera as mesmas proteções de disponibilidade da fase 7.

O resumo tem até 25 destaques e informa total/omissões e estado da sincronização. Usa resumo anteriormente analisado apenas quando o hash está atual; caso contrário usa trecho da mensagem. Seu escopo é a amostra local sincronizada, não a caixa Gmail inteira. O histórico enviado ao agente contém estados/metadados; conteúdos completos ficam nas rotas autenticadas próprias.

## API e teste manual

Prefixo `http://127.0.0.1:3001/api`; rotas públicas exigem Bearer LifeFlow válido e ownership. Não envie senhas ou tokens ao chat.

| Método / rota | Uso |
| --- | --- |
| `GET /automations/limits` | Limites e uso atual UTC |
| `GET /automations/rules` | Até 20 regras próprias |
| `POST /automations/rules` | Cadastrar regra explicitamente |
| `PATCH /automations/rules/:id` | `{ "enabled": false }` pausa; `true` retoma |
| `POST /automations/rules/:id/run` | Execução manual de leitura, com `idempotencyKey` de 8..100 caracteres; HTTP 202 |
| `POST /automations/rules/:id/recheck` | Reavaliar análise de prazo Gmail existente com `{ "sourceId": "UUID local" }`; sem nova análise Gemini; HTTP 202 |
| `GET /automations/runs?offset=0` | Histórico próprio em páginas de 50 |
| `GET /automations/runs/:id` | Resultado, prévia, estados e tentativas |
| `POST /automations/runs/:id/cancel` | Cancelar trabalho ainda aberto |
| `POST /automations/runs/:id/decision` | `{ "approved": true/false }`, somente para proposta aberta |
| `GET /automations/notifications` | Últimos 50 avisos e estado atual da execução |
| `PATCH /automations/notifications/:id/read` | Marcar lido, idempotente |

Exemplo de corpo para cadastrar o resumo das 8h, obtendo antes a conta real em `/integrations/gmail/accounts`:

```json
{
  "name": "Resumo dos importantes",
  "trigger": "SCHEDULE",
  "action": "EMAIL_DIGEST",
  "frequency": "DAILY",
  "timezone": "America/Bahia",
  "hour": 8,
  "minute": 0,
  "accountId": "UUID local da conta Gmail",
  "conditions": { "importantOnly": true }
}
```

Para sugestões de prazo, use `trigger: GMAIL_DEADLINE`, `action: SUGGEST_TASK`, sem `frequency/hour/minute/weekday`. A configuração é imutável nesta entrega; pause e crie outra regra para trocar horário/condições, respeitando o limite total de regras. Não há exclusão de regra pelo agente ou endpoint de exclusão de histórico.

Para executar continuamente, defina `AUTOMATION_WORKER_ENABLED=true` no ambiente do processo da API e reinicie-o. O padrão é `false`, documentado em `.env.example`; o processo usado na homologação está com `true`. Nenhuma credencial nova é necessária. O worker precisa do mesmo acesso de rede ao Google que a integração Calendar existente. Configure isso no terminal do projeto, sem modificar configurações de segurança do computador.

Teste sem Gemini: cadastre uma regra de leitura, chame `/run` com uma chave única e consulte `/runs/:id` até sair de `QUEUED/RUNNING`; confirme a notificação e repita a mesma chave para verificar que o ID se mantém. Para um prazo já analisado, use `/recheck`, veja `WAITING_APPROVAL` e confira que a tarefa ainda não existe. Decida negativamente ou aprove conscientemente a prévia. Para testar o chat, peça uma única regra concreta e aprove sua prévia; isso pode consumir uma requisição Gemini do orçamento diário.

As rotas internas `/internal/automations/tools/:tool` exigem chave interna e capability HS256 vinculada a usuário, conversa ativa e, para escrita, aprovação persistida. Não são substitutos do login público.

## Evidência real de 29/11/2026

- [Worker e dados reais](../ml/evaluation/automation_live_results.json): agendamento real em background; primeiro vencimento da regra artificial adiantado explicitamente para evitar espera até o dia seguinte; entrega interna idempotente; plano com consulta Google; conflito positivo de dois eventos privados temporários; outbox de mutação Calendar; prazo de análise Gmail real convertido em propostas; rejeição sem tarefa; aprovação com uma tarefa e repetição sem duplicação; cancelamento. **Zero chamadas Gemini.** O resumo dos importantes tinha **zero mensagens nas últimas 24h**; não se inventaram destaques. Não se alegou observar um novo e-mail: foi reavaliação explícita da análise real existente.
- [Primeira tentativa preservada](../ml/evaluation/automation_live_attempt1.json): resumo entregue, mas consulta de agenda indisponível no processo da API iniciado em ambiente restrito. Eventos temporários foram removidos. Após reiniciar a API com rede disponível, a homologação real passou. O planner agora preserva erros tipados para que a fila distinga falha temporária de permissão. Não se atribuiu essa falha ao Gemini e não se simulou uma indisponibilidade Google.
- [Chat Gemini real](../ml/evaluation/automation_chat_live_results.json): proposta `automation_create`, nenhuma regra antes da aprovação, criação confirmada, recibo idempotente e recuperação do checkpoint PostgreSQL sem cadastrar outra regra. [Logs reais](../ml/evaluation/automation_chat_execution.json). A recuperação foi exercitada mudando somente o status da aprovação artificial depois do commit; não se alegou falha externa. **Uma requisição Gemini em toda a fase 8**, contador local de 29/11 Pacific de 0 para 1, sob teto temporário de 1, restaurado para 20 após o teste. Não houve chamada adicional durante a restauração.
- Avaliador executa serviços reais com ownership da conta já conectada; callback do agente usa HTTP interno autenticado real. Não fabrica sessão/login público. Testes HTTP/JWT e falhas controladas usam schema PostgreSQL isolado e estão separados da homologação.
- Eventos Google, tarefa, regras, notificações, conversas e checkpoints temporários removidos. A auditoria identificou checkpoints do chat artificial que a remoção inicial da conversa não havia apagado; a limpeza foi corrigida e executada somente para esse thread conhecido, sem repetir Gemini. 67 mensagens reais preservadas. Nenhum envio de e-mail, convite ou lembrete por e-mail. Auditoria final: [automation_final_checks.json](../ml/evaluation/automation_final_checks.json).

| Verificação local | Resultado |
| --- | --- |
| API unitária, 17 suítes | 135 aprovados |
| Gmail / memória / documentos | 105 / 12 / 23 aprovados |
| Produtividade / Calendar | 34 / 36 aprovados |
| Automações, PostgreSQL/HTTP | 40 aprovados |
| E2E geral | 2 aprovados |
| Python, incluindo orçamento PostgreSQL | 137 aprovados, 1 opcional ignorado |

Total: **524 aprovados**, mais as homologações reais. Falhas temporárias, retry, lease expirado, concorrência global/por usuário, cancelamento durante leitura, fonte/condição alterada, quota e isolamento foram exercitados nos testes controlados; isso não representa uma medição de indisponibilidade real do Google ou de carga em produção.

Comandos de verificação a partir de `apps/api`: `pnpm test`, `pnpm test:integration:automations`, demais suítes `test:integration:*`, `pnpm test:e2e`, `pnpm build`, `pnpm exec prisma migrate status`. Em `apps/ai-service`, no PowerShell: `$env:RUN_GEMINI_BUDGET_DB='1'; .\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider`; esses testes não chamam Gemini real.

`node dist/scripts/automation-live-homologation.js` é um avaliador **com escritas temporárias reais**: cria dois eventos privados e uma tarefa e os remove. Requer API separada com worker habilitado e acesso Google. `--chat` faz **uma chamada Gemini real**, cria regra temporária e recupera o checkpoint; não o repita sem reservar cota. Não use o avaliador para remover eventos que alguém editou: a limpeza confere IDs, prefixo e marcador de propriedade e falha explicitamente se houver dúvida.

Limites deliberados: quatro ações fechadas, calendário consultado no momento do job, dados Gmail previamente sincronizados/analisados, sem envio externo, sem automação genérica baseada em código, sem teste de carga ou operação de vários dias. O roteiro de fases não ganhou etapa adicional. A conclusão desta fase não inicia a fase 9.
