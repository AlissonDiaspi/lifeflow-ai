# Fase 11 — segurança, escalabilidade e observabilidade

Revisão e implementação concluídas em 29/11/2026, horário da Bahia. Evidências: [auditoria real](../ml/evaluation/security_live_results.json), [verificação final](../ml/evaluation/security_final_checks.json) e [dependências](../ml/evaluation/security_dependency_results.json). A fase 12 não foi iniciada.

## Resultado e mudança importante no Gemini

O proprietário confirmou nesta fase que usa a **modalidade gratuita**. Os [termos oficiais do Gemini](https://ai.google.dev/gemini-api/terms) vedam enviar informações pessoais/confidenciais nessa modalidade e descrevem uso das entradas para melhoria de modelos. Por isso, `GEMINI_DATA_HANDLING=unpaid` bloqueia geração e embeddings privados **antes de reservar cota ou chamar o SDK**. Nenhuma cobrança foi ativada, chave substituída ou mensagem real enviada. Esta fase usou **zero chamadas Gemini**.

E-mails, documentos, memórias, histórico e consultas pessoais não são mais encaminhados ao Gemini gratuito. Cadastro, sessões, sincronização/localização local, regras, parsing offline, tarefas, agenda e automações locais continuam implementados; geração privada, novos embeddings privados e respostas generativas privadas ficam indisponíveis. Vetores antigos não foram apagados ou regenerados. Uma autorização do usuário não transforma a modalidade gratuita em uma modalidade com garantia de não treinamento.

O padrão `unverified` também bloqueia dados privados. `no_training` é uma declaração operacional para uma modalidade cujos termos tenham sido verificados; não deve ser configurada para contornar a restrição confirmada. Não foi contratado um modelo alternativo nem instalado um LLM local. A proteção vale para novos envios; não afirma remover históricos já processados por terceiros.

`GET /api/ai-service/status`, autenticado, propaga `private_ai_allowed: false`; o status interno da IA também informa a release `phase11-v1`. Saúde de serviço não significa disponibilidade do Gemini ou permissão para processar dados privados. O override de fixture não pessoal existe somente no contexto de código de avaliação confiável, não em campos ou headers do usuário; a fronteira HTTP sempre elimina esse override.

## Revisão de segurança e correções

| Área | Implementação e evidência |
| --- | --- |
| Isolamento e autorização por recurso | Guard de sessão e consultas por proprietário em conversas, mensagens, memória, documentos/versões/chunks, tarefas, calendário, regras, execuções e aprovações. Suítes de integração entre dois usuários e recusas reais de documento/conversa na auditoria. O segredo interno sozinho não autoriza recuperação de checkpoint. |
| Checkpoints e capacidades | A IA consulta `POST /api/internal/assistant/context` antes de abrir uma conversa/checkpoint. O backend verifica assinatura HS256, tipo, expiração, proprietário, usuário ativo e correspondência da conversa. Capacidades emitidas por HTTP incluem a sessão; os seis gateways revalidam revogação/expiração antes de ferramentas. Avaliadores internos antigos sem sessão continuam exigindo chave interna e capacidade assinada válida. |
| Sessões | Access token de 15 minutos, refresh opaco de alta entropia armazenado como hash, rotação condicional contra renovação simultânea e invalidação por sessão no banco. Novos logins mantêm no máximo dez sessões ativas, sob lock do usuário, com leitura limitada às nove a preservar. Listar e revogar somente sessões próprias; revogação impede novos acessos/capacidades imediatamente. |
| Entradas e tamanho | DTOs com whitelist, campos extras proibidos, limites de login/refresh, JSON de 256 KiB no Nest. IA: 512 KiB, ou 14 MiB apenas para extração interna; chave verificada antes de ler corpo, deadline de recepção e respostas de validação sem `input`/`ctx`. Headers limitados no HTTP h11, timeouts de recepção e keepalive. |
| Rate limiting | Contadores PostgreSQL atômicos, compartilhados entre instâncias e reinícios. Chaves derivadas por hash, sem IP em claro. Limites existentes de 60/min e 5/min de autenticação preservados; rotas de negócio mantêm suas exceções ao segundo contador. Falha no armazenamento fecha o acesso. `X-Forwarded-For` não é confiado automaticamente. |
| Concorrência e uploads | Admissão antes do parser: 16 requisições de trabalho e dois uploads na API; quatro requisições de trabalho na IA. Liveness permanece acessível sob saturação. Memória/CPU de parsing continuam limitadas e extração usa processo descartável. Excesso recebe 503; não é fingido como sucesso. |
| Tokens e segredos | Senhas Argon2id; refreshes com hash; credenciais Google/PKCE com AES-256-GCM e IV aleatório. `.env` ignorado pelo Git; configurações Python não exibem segredos em repr/erros. Validação de produção exige chaves fortes e distintas para JWT e serviço. Scanner de padrões e de caminhos `.env` no histórico, sem imprimir valores. |
| OAuth e desconexão | State aleatório, hash, uso único, TTL e PKCE S256 preservados. Novo fence por usuário/provedor impede callback já consumido de recriar autorização após desconexão; a checagem final e desconexão serializam no mesmo lock do usuário. Usuário inativo não pode ser reconectado. Testes com callback suspenso e PostgreSQL real. |
| Revogação Google | Desconexão elimina credenciais/cache locais. Se o outro módulo usa o mesmo grant Google, preserva-o e informa `not_requested_shared_google_grant`; não declara revogação remota. Sem compartilhamento, tenta revogar e informa `completed`/`not_confirmed`. Exclusão completa tenta uma revogação por identidade Google, descarta credenciais e registra incerteza sem bloquear o apagamento local indefinidamente. |
| Envio incerto | Gmail passou a impedir desconexão com rascunho SENDING/UNKNOWN; Calendar já preservava operações em curso/incertas e decisões pendentes. Exclusão de conta exige finalizar/reconciliar operações externas em andamento. Recibos/idempotência e proibição de reenvio automático continuam valendo. |
| Prompt injection e tool abuse | Fontes tratadas como dados, schemas/evidências e nomes de ferramentas fechados. Limites de argumentos, resultados e quantidade; rejeição fora da especialidade e de múltiplas escritas sensíveis. Aprovação persiste no backend, vinculada ao conteúdo/hash, e não pode ser concedida pelo texto do modelo. Privacidade do Gemini é verificada no cliente comum, não depende do prompt. |
| Documentos e HTML | Ownership antes de ler/download/buscar; versões atuais e exclusão lógica; blobs UUID, assinatura/MIME/tamanho, integridade SHA-256, checagem de link/hardlink/root. TXT/MD inertes; PDF/DOCX com limites, conteúdo ativo/criptografado/expansão rejeitado e XML sem DTD/entidades. HTML de e-mail vira texto, links não são acessados. Isso não equivale a certificado antivírus. |
| SSRF e redirecionamentos | Nenhum fetch de URLs de e-mails/documentos. Serviços internos têm host exato permitido, sem credenciais/query/fragmento na URL; HTTPS exigido fora de loopback em produção. Axios interno sem proxy de ambiente e sem redirects, com tamanho/timeout; httpx sem proxy/redirect. Teste HTTP real confirma zero acesso ao destino de redirect. |
| CORS, CSRF e cookies | Origens exatas configuráveis; origem não permitida é recusada antes do handler. Não há cookies de autenticação nem credentials CORS; cookie isolado não autentica. Bearer não é credencial ambiente do navegador. OAuth usa state/PKCE. Política de cookies/CSRF deverá ser revista se o frontend mudar esse transporte; não foi inventado um cookie nesta fase. |
| Auditoria e erros | Operações HTTP sensíveis gravam STARTED antes do handler e resultado depois, sem corpo/headers/argumentos. Falha inicial impede efeito; falha final preserva a resposta e deixa resultado explicitamente incerto. Filtro global não expõe exceções SQL/SDK em 5xx; códigos de domínio permitidos são preservados. Erros de validação não retornam valores privados. |

Os defaults de desenvolvimento não são uma certificação de segurança para publicação. A [política de dados Google](https://developers.google.com/terms/api-services-user-data-policy), os [requisitos OAuth](https://developers.google.com/identity/protocols/oauth2/policies) e a [LGPD, especialmente direitos do titular e segurança](https://planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm) orientaram minimização, finalidade, exclusão, transparência e controle de acesso. A aplicação pública ainda precisa de política/contato do controlador e verificações aplicáveis ao projeto Google. Não se declara conformidade jurídica ou aprovação Google automática.

## Exclusão completa e recuperação

```http
GET /api/account/sessions
DELETE /api/account/sessions/:id
POST /api/account/deletion
Authorization: Bearer <sessão do próprio usuário>
Content-Type: application/json

{"password":"<senha atual>","confirmation":"DELETE_MY_ACCOUNT"}
```

A exclusão exige reautenticação e confirmação literal. Retorna **202**, ID do pedido e estado PENDING; não afirma que o apagamento físico já terminou. Desativa o usuário, revoga sessões, desabilita contas/regras e oculta documentos. Novos acessos e callbacks não podem restaurar o usuário. Requisições em curso têm **180 segundos reais de drenagem** antes do trabalho físico.

O worker durável usa claim com SKIP LOCKED, lease/fencing e lotes de quatro contas Google e vinte arquivos. Apaga blobs e revisões/chunks/vetores, checkpoints/writes/blobs LangGraph daquelas conversas, estados OAuth e dados relacionados ao usuário; desfaz a hierarquia de tarefas antes do cascade para respeitar a constraint. Recursos de outro usuário não são selecionados. E-mails e eventos existentes no Google não são excluídos por esse fluxo.

Falha de filesystem não é reportada como exclusão concluída: usuário segue bloqueado, pedido recebe backoff e até cinco tentativas; lease expirado é recuperável. Após correção operacional, o administrador pode reabrir **somente um pedido FAILED já existente**. Não existe endpoint de ferramenta do agente que solicite exclusão de conta ou crie esse pedido sem senha.

Os dados de conta ficam inacessíveis imediatamente e são removidos conforme a fila termina. O recibo mínimo de exclusão permanece por 30 dias e a auditoria tem vínculo de usuário removido pelo cascade. Metadados ainda devem ser protegidos; não são chamados de anônimos por definição. Backups externos/cópias já recebidas por clientes não são apagados por um unlink/DELETE local. Não houve configuração de backup/restore de produção nesta fase.

## Escala, recuperação e observabilidade

- Pool explícito de até **dez conexões** na API, com prazo de aquisição, idle/statement/transaction timeouts e fechamento no shutdown. IA: pools preguiçosos de até duas conexões por finalidade (operações e checkpoints), criação concorrente protegida e fechamento no lifespan; checkpoint setup uma vez por pool. Conexões curtas de orçamento/telemetria seguem limitadas pela admissão de trabalho.
- Históricos de chat paginados: até 50 conversas e 100 mensagens por página, `offset` inteiro de 0 a 10.000. Mensagens retornam em ordem cronológica dentro da página mais recente; pendências limitadas a vinte. O índice novo de sessões cobre usuário/revogação/expiração; índices, full-text/pgvector, paginação e queries parametrizadas dos demais domínios foram preservados. Não foi alegada otimização medida de uma query que não foi comparada.
- Workers/filas existentes mantêm leases, retries finitos, quotas, fencing, idempotência e leitura de versões. Não há cache global de conteúdo privado; dados derivados são escopados por dono/versão. O perfil de validação mantém os workers de negócio desligados, habilitando apenas exclusão explicitamente solicitada. Ativação seletiva dos outros workers segue seus manuais; nenhum worker generativo foi ativado nesta entrega.
- Circuit breaker comum e durável do Gemini: duas falhas transitórias, cooldown mínimo de 60s, rate limit pode abrir imediatamente respeitando Retry-After, uma única probe half-open e epoch contra resposta antiga fechando circuito novo. Circuito aberto não consome reserva. O orçamento e a admissão do circuito fazem parte da mesma transação; limite comum continua **20/dia Pacific**, SDK sem retries próprios. Teste concorrente real de PostgreSQL, com SDK controlado, validou estados e reservas; não se simulou indisponibilidade real do Google nesta fase.
- Correlation ID criado pela API para o cliente, reaproveitado apenas em hops autenticados. UUID de execução acompanha chamadas de ferramentas de ida e volta; a fronteira seguinte correlaciona modelos à execução. Não é token de autorização. Logs JSON têm timestamp, método, rota registrada, status e duração; query string, URL original, headers, senhas, corpo, argumentos e respostas privadas são excluídos. Uvicorn não gera access log bruto.
- Metadados de modelo da fase 10 continuam duráveis e distinguem retorno do SDK, validação e qualidade. Tokens ausentes/custos sem tarifa ficam desconhecidos. Esta fase não criou amostras pagas para preencher estatísticas; avaliações de IA anteriores são evidência histórica, não um novo benchmark.

| Endpoint | Contrato |
| --- | --- |
| `GET /api/health` | Compatibilidade: banco conectado. |
| `GET /api/health/live` | Processo vivo; não consulta dependências e não depende de rate limiting PostgreSQL. |
| `GET /api/health/ready` | Banco e IA interna/estrutura necessária disponíveis; 503 seguro se indisponíveis. Não chama Gemini/Google. |
| `GET /health/live` na IA | Liveness sem modelo/banco. |
| `GET /internal/ready` na IA | Chave interna; conexão e tabelas necessárias, sem SDK. |
| `GET /api/internal/operations/metrics` | Chave interna: HTTP por processo, pool, filas globais, leases expirados, circuito, tokens conhecidos, reservas e alertas. Sem conteúdo/identidade das contas. |
| `GET /internal/metrics` na IA | Chave interna: admissão e contagens/duração HTTP. |
| `GET /api/internal/operations/account-deletions` | Chave interna: até cinquenta pedidos pendentes/falhos, sem e-mail ou senha. |
| `POST /api/internal/operations/account-deletions/:id/retry` | Chave interna: reabre somente pedido FAILED, resposta 202 com aceitação explícita. |
| `POST /api/internal/operations/maintenance` | Chave interna: expurgo limitado, até mil por categoria; não toca em recibos de negócio/checkpoints. |

Alertas são **sinais consultáveis**, não mensagens enviadas: lease expirado, resultado de modelo/auditoria incerto, falha recente de modelo, fila com falhas, circuito aberto, cota baixa e exclusão atrasada. Não foi configurado paging, e-mail ou SaaS de monitoramento. Métricas HTTP têm cardinalidade limitada e buckets; os contadores locais reiniciam com o processo, enquanto filas/circuito/auditoria persistem no PostgreSQL.

Retenção por manutenção administrativa: rate limits expirados há um dia; auditoria finalizada de 90 dias; observações finalizadas de modelo de 30 dias; sessões expiradas há 30 dias; recibos concluídos de exclusão de 30 dias. STARTED incerto, pedidos pendentes e recibos de negócio não são expurgados por essa rotina. **Manutenção não foi executada nos dados reais para fabricar limpeza**; foi testada em schema isolado. O operador precisa executá-la periodicamente e tratar os alertas.

## Evidências e dependências

**626 testes aprovados**: 439 API e 187 Python, um opcional ignorado. A suíte de segurança acrescenta dezessete cenários com HTTP, PostgreSQL e filesystem; SDK Google controlado onde necessário. Os testes de falha intencional, avanço de tempo de fixture e concorrência estão identificados como testes, não como homologação de provedor.

A [validação real local](../ml/evaluation/security_live_results.json) usou duas contas cadastradas/autenticadas pela API, um arquivo artificial real e checkpoints LangGraph reais. Verificou negação entre usuários, bloqueio da IA privada, tentativa de recuperar checkpoint só com a chave interna, pool, revogação imediata de sessão e exclusão em background **depois de esperar os 180s reais**, sem adiantar datas do job. Contas, arquivos e checkpoints temporários foram removidos; as 67 mensagens Gmail e demais contagens originais ficaram preservadas.

Carga medida: **120 requisições**, concorrência **6**, 60 respostas 200 e 60 respostas 429; p95 das aceitas **26,52 ms** e p95 geral **18,38 ms** na rodada final. São leituras de sessão e rate limiting sobre infraestrutura local, com outros projetos no computador, não capacidade de produção, carga prolongada ou throughput de IA. O pool observado permaneceu abaixo do máximo de dez. Nenhuma falha 5xx ocorreu nesse lote final.

A [primeira tentativa](../ml/evaluation/security_live_attempt1.json) foi preservada: passou em isolamento/privacidade/carga, mas a consulta de leases tratava o enum Gmail como RUNNING em vez de PROCESSING, causando falha de monitoramento. A consulta foi corrigida, a suíte passou e a rodada real foi repetida; todas as contas daquela tentativa também foram apagadas. Outro problema de integração identificado no startup foi uma importação Express indireta resolvida pelos testes; o parser passou a usar o próprio adaptador Nest, sem acrescentar dependência transitiva implícita. Nenhum dos problemas foi atribuído ao Gemini.

Auditoria de dependências: produção Node sem avisos conhecidos; a visão completa inicial encontrou três transitivos de desenvolvimento (`glob`, `minimatch`, `effect`). Foram fixados por overrides de versões corrigidas no workspace, com instalação sem scripts e regressão. A varredura final Node e das **67 dependências Python fixadas avaliadas** não encontrou avisos conhecidos. Ferramenta `pip-audit` está fixada separadamente em `ml/security-requirements.txt`; não foi adicionada ao runtime da aplicação. Esses resultados não certificam ausência de vulnerabilidades ou cobrem imagens/OS.

## Operação e reprodução

Portas próprias persistidas: **PostgreSQL 15432, API 3001, IA 18000**. Nesta fase, `.env`, `apps/api/.env` e `apps/ai-service/.env` tiveram somente portas/URLs locais, modo gratuito confirmado e worker de exclusão ajustados. Senhas, chaves, tokens e valores não relacionados foram comparados e preservados; os arquivos continuam ignorados pelo Git. Isso evita que comandos normais apontem ao Sappi em 5432/8000. Seus contêineres não foram interrompidos ou alterados.

Na raiz, sem colar credenciais no histórico do terminal:

```powershell
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase11-local.py migrate
# Um comando em cada terminal:
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase11-local.py api
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase11-local.py ai
```

O launcher usa o banco/volume existentes, sem reset. O `run.py` também respeita a porta persistida. O perfil de validação desliga os outros workers e habilita a fila de exclusão; iniciá-lo não faz chamadas de modelo. Para uso normal dos demais workers, siga os manuais de cada domínio e escolha os flags desejados; a proteção do modo gratuito continua independente desses flags.

```powershell
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase11-local.py python-tests
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase11-local.py api-tests
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase11-local.py operations
```

Com a API ativa, em `apps/ai-service`, os comandos administrativos leem a chave do ambiente, sem imprimi-la:

```powershell
.\.venv\Scripts\python.exe ..\..\scripts\phase11-operations.py --deletions
.\.venv\Scripts\python.exe ..\..\scripts\phase11-operations.py --retry-deletion <UUID_DO_PEDIDO_FALHO>
.\.venv\Scripts\python.exe ..\..\scripts\phase11-operations.py --maintenance
```

`scripts/phase11-local.py audit` repete o experimento real com **novas contas artificiais** e espera o worker de exclusão; não use para benchmark repetitivo. Não envia e-mails, não tem contas Google e não chama o Gemini. `scripts/phase11-report.py` apenas confere as evidências, scanners e serviços. Os relatórios brutos de teste/auditoria ficam em `.data` ignorado; o fechamento contém hashes/contagens sem senhas ou conteúdo privado.

As três migrações aditivas de segurança/auditoria, circuito e fence OAuth foram aplicadas: **29 migrações totais**, sem editar migrações já aplicadas ou reset. Build, lint dirigido aos arquivos alterados, schema e consistência de dependências foram verificados. Nenhum commit, push, frontend ou deploy foi realizado.

## Limites e preparação para as próximas fases existentes

Esta entrega valida o ambiente local. Não houve pentest independente, carga distribuída/prolongada, teste de desastre/restauração, scanner de imagem/OS, certificados TLS, configuração de firewall de produção, secret manager, rotação real de credenciais ou notificações externas de incidente. Os defaults locais de banco não devem ser publicados. Produção precisa de usuários/roles mínimos, volumes privados/ACL/criptografia e backup/retensão apropriados, proxy confiável explícito, TLS e requisitos Google aplicáveis, conforme a fase 13 já prevista e dependente de autorização.

A fase 12 deve preservar as decisões de backend: sinalizar IA privada indisponível no gratuito, renderizar conteúdo como dados, explicar fonte/cobertura/falha parcial, exigir as aprovações correspondentes e representar exclusão 202 como pendente até confirmação. Não foi iniciada nesta revisão.
