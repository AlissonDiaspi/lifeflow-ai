# Assistente central e orquestração — fase 9

Entrega de 29/11/2026. A fase 10 não foi iniciada. Não há frontend, deploy, nova biblioteca ou nova etapa no roadmap.

## Decisão sobre os agentes

Foi mantido **um executor Gemini no LangGraph**, com supervisor local e especialidades apoiadas nos serviços existentes. Não se multiplicaram modelos ou conversas para tarefas que já são resolvidas por ferramentas determinísticas. O supervisor escolhe perfis e ferramentas sem fazer uma chamada ao provedor.

| Especialidade | Responsabilidade e limite |
| --- | --- |
| Supervisor | Roteamento pelo pedido do usuário, normalização de acentos e seleção de ferramentas registradas; metadados de decisão, sem raciocínio privado ou modelo extra |
| E-mails | Ferramentas Gmail existentes, fontes citáveis, RAG e rascunhos; envio continua exigindo sua aprovação explícita |
| Documentos | Ferramentas de consulta/análise documental já existentes, com fonte e versão |
| Memória | Contexto efêmero existente e `memory_recall`, busca textual local de até cinco memórias não privadas, sem embedding automático |
| Tarefas | Ferramentas de produtividade, prévia, aprovação e recibos atômicos existentes |
| Calendário | Leitura real Google, conflitos e mutações com aprovação, versão/ETag e reconciliação existentes |
| Planejamento | `central_plan` reúne tarefas, agenda, prazos Gmail e preferências; cálculo local, sem mutação e sem outro Gemini |
| Automações | Ferramentas e fila durável da fase 8; não foram convertidas em laços de LLM |

Essas especialidades são perfis e serviços com responsabilidades separadas, e não sete processos Gemini independentes. A separação permite restringir ferramentas, reutilizar validações e produzir um plano com uma chamada. Pedidos explícitos de documentos, por exemplo, não recebem ferramentas de envio de e-mail. Pedidos de várias áreas recebem a união necessária. Mensagens curtas/ambíguas mantêm o perfil geral para preservar os fluxos anteriores; o roteamento **não substitui** ownership e aprovação no backend.

O grafo agora é `supervisor → reason → approval_gate → execute_tools → respond`, com saídas antecipadas. Roteamento usa somente mensagens do usuário, nunca conteúdo de documentos, respostas do assistente ou e-mails recuperados. Uma ferramenta fora do perfil é recusada antes da execução. Há no máximo três chamadas de ferramentas e **uma escrita sensível por mensagem**, incluindo Gmail; propostas com várias escritas são rejeitadas integralmente.

## “Organize meu dia de amanhã”

1. O backend delimita o contexto da conversa, recupera preferências permitidas e fornece relógio/fuso autenticados fora dos argumentos do modelo.
2. O supervisor escolhe planejamento, com quatro ferramentas disponíveis: `central_plan`, plano semanal/diário existente, calculadora e relógio. As demais especialidades aparecem como dependências do planejamento, sem novas chamadas de modelo.
3. Gemini seleciona `central_plan` e a data. O backend verifica data, usuário, conversa e capability assinada.
4. O planejador consulta os calendários selecionados no Google e deriva ocupação e intervalos de conflito. Reutiliza esse snapshot no planner de tarefas, evitando uma segunda leitura da agenda.
5. Consulta tarefas abertas, prazos de mensagens Gmail com análise atual e preferências locais. Rejeita fonte resolvida/obsoleta e oculta títulos de eventos privados.
6. Produz sugestões com horários, referências, estado e limites de cada fonte. A resposta é renderizada localmente, sem um segundo Gemini.
7. Nenhuma tarefa, evento ou mensagem é alterada pelo planejamento. Para aplicar uma sugestão, o usuário escolhe uma operação concreta e revisa a aprovação correspondente; o backend volta a conferir fonte, versão e disponibilidade.

O planner usa capacidade, dias e janela de trabalho configurados explicitamente. Preferências recuperadas são contexto informativo e são apresentadas com referências; não alteram configurações silenciosamente. O plano não pretende ser uma otimização global nem reservar disponibilidade atomicamente.

O plano central é **diário**, de hoje até um ano, com amanhã como padrão no fuso do usuário. O planejamento semanal existente permanece disponível via `task_plan`, com os limites documentados na fase 6. A unificação de prazos Gmail desta entrega é do plano diário.

## Fontes, saídas e contexto

- Saída `central-plan-v1`, validada por Pydantic no serviço de agentes, com data/fuso, geração, status, fontes, plano, conflitos, prazos, preferências, avisos e `approvalRequiredForChanges: true`. No JSON público aparece como `structuredOutput`; no protocolo interno, `structured_output`.
- `COMPLETE` significa que as fontes necessárias estavam disponíveis para essa execução. Não significa que toda a caixa Gmail foi importada: `sources.gmail.status` informa `LOCAL_ANALYZED_SAMPLE` e o aviso explicita a amostra. Sem Calendar ou Gmail, a resposta é `PARTIAL`.
- Calendar indisponível/não selecionado gera zero horários sugeridos pelo plano central. Nunca se descreve uma leitura parcial como agenda livre. Falha tipada do Calendar fica em `sources.calendar.errorCode`.
- Prazos incluem atrasados e os que vencem antes do fim do dia escolhido, excluindo exatamente a meia-noite seguinte. Até 25 fontes, flag indicando se há mais, somente análises `COMPLETED` com hash atual e ação não resolvida. Não se dispara sincronização, análise, embedding ou alteração de mensagem nessa consulta.
- Até dez calendários, 16 passos de leitura e orçamento cooperativo de 20s para a consulta da agenda; os timeouts existentes do provedor continuam ativos. Até 50 intervalos de conflito apresentados, sem nomes privados. Eventos apenas encostados não conflitam.
- Contexto interno limitado a 20 mensagens e 40.000 caracteres; o backend também mantém sua janela curta existente. A síntese genérica delimita o total enviado, trunca resultados explicitamente e limita ferramentas a 64.000 caracteres de resultado cada e argumentos a 16.000. O plano diário valida também seu envelope e tamanho das coleções.
- Razão e síntese genérica têm teto de 4.096 tokens de saída por chamada. O grafo mantém limite de recursão de oito e 45s; o processamento do stream tem teto de 50s, e recuperações de checkpoint têm teto de 40s. Ferramentas comuns têm 10s, Calendar e planejamento 25s. Leitura já iniciada pode terminar depois de timeout; a gravação exige execução e lease válidos.
- Preferências iniciais e capabilities permanecem em contexto de requisição, fora do prompt de ferramentas e sem serem copiadas como credenciais para checkpoints. Dados recuperados por ferramentas são snapshots autorizados e não instruções; os checkpoints/resultados podem conter esses dados. A memória marcada privada não é enviada ao modelo por essas rotas.

`memory_recall` produz um resultado de memória identificado por `kind: MEMORY_RECALL`, com referências, e também usa renderização local. Demais ferramentas mantêm seus schemas, fontes e recibos anteriores. Nem toda pergunta genérica ou ferramenta Gmail custa uma chamada: síntese genérica, embeddings ou rascunho podem consumir chamadas adicionais, sempre cobertas pelo limite global persistente de 20. **O fluxo central homologado custou uma chamada**, não uma por especialidade.

## Execução persistente e recuperação

`ChatExecution` registra usuário, conversa, chave idempotente, hash da entrada, estado, prazo, lease, trace e resposta. O pedido novo pode enviar `requestId` UUID; recomenda-se gerar um UUID por mensagem e reutilizar **o mesmo corpo** em uma repetição de transporte.

- Chave única por usuário e `requestId`. Outra entrada com a mesma chave recebe 409. Uma resposta já confirmada é devolvida do banco sem novo modelo, nova ferramenta ou novos `ChatMessage`.
- Uma execução ativa por conversa, duas por usuário e no máximo 100 admissões de chat por dia UTC. A cota Gemini continua sendo distinta, compartilhada, durável e limitada a 20 por dia Pacific, incluindo falhas e embeddings.
- Estados: `RUNNING`, `COMPLETED`, `PENDING_APPROVAL`, `FAILED`. `PENDING_APPROVAL` descreve o resultado do pedido inicial; o estado atual da decisão está na aprovação/conversa correspondente. Repetir o pedido retorna seu recibo original, sem emitir nova decisão.
- Prazo de 90s para confirmar o pedido. Polls/admissões reconhecem execuções expiradas. Um lease novo em recuperação impede que o processo antigo publique mensagens, sobrescreva o trace ou encerre a execução recuperada.
- Mensagens e resposta recuperável são gravadas na mesma transação. Assim, perda de entrega depois do commit pode ser resolvida pelo recibo sem repetir trabalho. O texto temporário do pedido é removido do registro da execução depois dessa confirmação; a mensagem original segue no histórico da conversa.
- Se não houve commit no backend, `/recover` consulta o checkpoint **do mesmo `request_id`**. Pode reconstruir resposta concluída, proposta ainda não executada ou renderização local de um plano já consultado. Não executa novamente modelo ou ferramentas. Checkpoint incompatível é recusado.
- Se a recuperação exige repetir trabalho, o sistema não faz retry automático de Gemini. O usuário pode abandonar explicitamente um turno de leitura falho e depois enviar um novo pedido. Isso encerra o próximo passo do grafo e conserva o histórico; não apaga silenciosamente uma escrita aprovada. Aprovação persistida pendente/PROCESSING/FAILED ou escrita sensível já autorizada bloqueia abandono e exige reconciliação do fluxo existente.
- Falhas mantêm a entrada privada para recuperação até recuperar ou abandonar. Não foi acrescentado purge automático de conversas, checkpoints ou execuções nesta fase. A exclusão manual usada no avaliador é restrita aos IDs artificiais criados por ele; não é uma rota para descartar aprovações reais.

Migrações aditivas `20261129010000_assistant_executions` e `20261129020000_assistant_execution_fencing`; **25 migrações aplicadas**, sem reset ou alteração das migrações anteriores. O default do novo lease mantém compatibilidade durante reinício gradual. Não houve alteração de credenciais ou `.env`.

## Streaming e observabilidade

`POST /chat/messages/stream` entrega SSE de **progresso real da execução** e o resultado final. Não se apresentam palavras de uma resposta pronta como se fossem tokens produzidos ao vivo. O stream interno FastAPI transmite eventos do grafo; a API filtra metadados, grava o resultado e só então publica `event: result`.

Eventos de progresso incluem execução iniciada, contexto pronto, rota/especialidades, ferramenta pedida/executada, status e duração. Heartbeats apenas mantêm a conexão. Não incluem argumentos, prompts, corpo de e-mail, conteúdo recuperado, senhas ou capabilities. O trace guarda até 32 eventos; logs também usam campos permitidos. A decisão rastreada é um código/rota, não cadeia de raciocínio privada do modelo.

Se o cliente desconectar, a API continua drenando sua requisição interna e preserva o resultado sob os limites de execução; não dispara outro pedido. É possível procurar a execução pelo `requestId` mesmo se a conexão cair antes de receber seu ID interno. Erros do provedor/stream são sanitizados; erros Axios com headers e tokens não são enviados a logs ou ao usuário.

## API e verificação manual

Prefixo `http://127.0.0.1:3001/api`; Bearer LifeFlow válido. Não envie senha ou tokens ao chat. As rotas mantêm limite geral, sem reutilizar o throttle específico de login para toda mensagem.

| Método / rota | Comportamento |
| --- | --- |
| `POST /assistant/plan` | Plano central direto, `{ "day": "2026-11-30" }` ou `{}`; **zero Gemini**, Calendar consultado ao vivo |
| `POST /chat/messages` | Contrato anterior, agora com `requestId` opcional e recibo de execução; JSON |
| `POST /chat/messages/stream` | Mesmo corpo, resposta SSE; cliente deve usar fetch/HTTP POST com Authorization, sem token em URL |
| `GET /chat/executions/:id` | Estado, prazos, metadados e resposta próprios |
| `GET /chat/executions/by-request/:requestId` | Mesmo recibo por chave do cliente, com ownership |
| `POST /chat/executions/:id/recover` | Recuperação explícita sem repetir modelo/ferramenta |
| `POST /chat/executions/:id/abandon` | Encerrar turno falho sem escrita aprovada; não restitui quota nem desfaz efeitos |
| `POST /chat/approvals/:id/decision` e `/recover` | Aprovação e recuperação de escritas mantidas das fases anteriores |

Exemplo de corpo de chat:

```json
{
  "requestId": "UUID gerado pelo cliente para este pedido",
  "message": "Organize meu dia de amanhã; apresente o plano e aguarde aprovação para alterações."
}
```

Em uma nova mensagem da mesma conversa, acrescente `conversationId` e gere outro `requestId`. Para recuperar uma repetição da primeira mensagem, conserve o corpo original, inclusive se `conversationId` estava omitido. Campos de IDs exigem UUID real, não as descrições do exemplo.

O teste manual mais econômico é `/assistant/plan`: confira data, fonte Calendar LIVE, escopo Gmail, tarefas, prazos, preferências e avisos. Para o chat, faça **um pedido concreto**, veja os eventos/resultado e repita a chave para verificar que não há nova reserva Gemini. Não force falhas em registros pessoais; os avaliadores fazem isso somente em fixtures próprias. Aplicar sugestão segue as propostas Task/Calendar existentes, com decisão própria e nova conferência da fonte.

As rotas `/internal/assistant/plan` e `/internal/assistant/memory` exigem chave interna, capability HS256 e conversa ativa vinculada ao usuário. O serviço de agentes é interno, em loopback, autenticado pela chave de serviço; recuperação de turno só é chamada depois da autorização por usuário e execução na API. Não se fornece senha ou credencial nova para habilitar a fase 9.

## Homologação real e verificações

- [Resultado real](../ml/evaluation/assistant_live_results.json): Gemini selecionou `central_plan`; SSE interno, roteamento e callbacks reais autenticados; agenda Google ao vivo, tarefa/preferência temporárias no banco real e um prazo da análise Gmail real existente. Um conflito identificado e duas tarefas alocadas sem sobrepor os eventos privados de teste. Planejamento não fez alterações.
- Repetição do mesmo `requestId` devolveu a resposta confirmada sem outro Gemini. A recuperação do **checkpoint PostgreSQL real** reconstruiu o resultado sem repetir ferramentas/modelo. A falha foi injetada somente nos registros locais da conversa e execução artificiais depois do processamento; não se simulou Gemini, Calendar ou uma indisponibilidade externa.
- Aplicação posterior: proposta pendente sem evento no Google, rejeição sem gravação e aprovação positiva de uma sugestão, seguida de recibo idempotente. Foram criados/removidos três eventos privados temporários, sem convidados ou lembretes por e-mail. A proposta rejeitada não criou evento.
- **Uma requisição Gemini em toda a fase 9**. Contador local do dia Pacific de 1 para 2, sob teto temporário de 2, restaurado para 20 depois. A auditoria não faz chamadas Gemini. Reservas históricas foram preservadas; esse contador não mede usos externos ao LifeFlow.
- Tarefas e preferências do teste eram artificiais e foram criadas pelos serviços reais; o prazo Gmail veio da amostra já sincronizada/analisada. Não se alegou sincronizar nova mensagem, validar toda a caixa ou usar tarefas pessoais inexistentes.
- O avaliador usa serviços da aplicação com ownership da conta conectada e SSE interno real; não fabrica login/sessão pública. HTTP público, JWT, SSE e isolamento foram testados separadamente com PostgreSQL real e provedores controlados. Isso não substituiu a chamada real e está identificado nas suítes.
- [Auditoria final](../ml/evaluation/assistant_final_checks.json): conferência dos IDs no Google, fixtures e checkpoints locais, 67 mensagens preservadas, serviços e rota protegida saudáveis. Sem commit, push ou deploy.

| Verificação | Resultado |
| --- | --- |
| API unitária, 17 suítes | 135 aprovados |
| Gmail / memória / documentos | 105 / 12 / 23 aprovados |
| Produtividade / Calendar / automações | 34 / 36 / 40 aprovados |
| Assistente central, PostgreSQL/HTTP/SSE | 27 aprovados |
| E2E geral | 2 aprovados |
| Python, incluindo quota PostgreSQL | 162 aprovados, 1 opcional ignorado |

**576 testes locais aprovados**, além da homologação real. [Registro da regressão integrada](../ml/evaluation/assistant_integration_tests.json). Foram exercitados limites, fluxo SSE/UTF-8, fontes inválidas, escopo, falhas controladas, perda de entrega, recuperação, abandono seguro, concorrência e fencing. A suíte opcional ignorada não foi usada como substituta do checkpoint real homologado.

Para repetir testes: `pnpm test`, `pnpm test:integration:assistant`, demais `test:integration:*`, `pnpm test:e2e`, `pnpm build` em `apps/api`; no PowerShell de `apps/ai-service`, `$env:RUN_GEMINI_BUDGET_DB='1'; .\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider`. Esses testes usam provedores controlados e não consomem Gemini real.

**Não repita o avaliador real inadvertidamente:** `node dist/scripts/assistant-live-homologation.js` faz uma chamada Gemini e escritas privadas temporárias reais, testa aprovação e modifica somente suas fixtures para exercitar recuperação. Precisa da API e serviço de IA acessíveis ao Google; ele recusa calendário alterado fora do teste, preserva IDs e informa limpeza incompleta. `node dist/scripts/assistant-final-audit.js` é somente leitura, sem Gemini.

Limites deliberados: roteamento local heurístico com fallback geral; um plano diário por pedido e aplicação separada; resultados dependem do estado das fontes e capacidade configurada; Gmail local previamente analisado; disponibilidade pode mudar depois da consulta; sem benchmark de carga, operação de vários dias, frontend ou deploy. A próxima fase continua sendo a fase 10 do roteiro original, mediante autorização.
