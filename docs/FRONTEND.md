# Frontend LifeFlow AI — fase 12

**Fase 12 concluída em 30/11/2026**, após autorização do proprietário. [Homologação operacional aprovada](../ml/evaluation/frontend_live_results.json) e [verificação final aprovada](../ml/evaluation/frontend_final_checks.json). A fase 13, publicação e contratação de serviços não foram iniciadas.

## Interface e funcionalidades

O frontend está em `apps/web`, preservando o monorepo pnpm e o backend NestJS/FastAPI. A direção visual usa verde, grafite, tipografia local DM Sans/Manrope, componentes próprios e ilustrações vetoriais em código. Há temas claro/escuro/sistema, navegação responsiva, busca de navegação por Ctrl/Cmd+K, estados vazios, loading, skeletons, erros e feedback de mutações.

| Área | Integração implementada |
| --- | --- |
| Entrada | Landing page, cadastro, login, onboarding e sessão autenticada |
| Dashboard | Tarefas, progresso, documentos e pendências locais; contagens explicitamente limitadas à página/amostra consultada |
| Tarefas | CRUD, lista/quadro, filtros, prioridades, prazos, lembretes, categorias, subtarefas, privacidade e controle de versão |
| Gmail | Contas, sincronização solicitada, paginação, busca textual/híbrida/semântica, mensagem em texto seguro, threads, prioridades, pendências, resumo extraído e tarefas com referência à origem |
| Rascunhos | Criação/edição manual, geração quando permitida, listagem, revisão, pedido de aprovação e consulta de envio incerto |
| Aprovações | Fila do usuário, revisão do conteúdo, confirmação explícita, recusa e recuperação de resultado; abrir/revisar não envia mensagens |
| Chat | Histórico paginado, Markdown sem HTML/imagens remotas, streaming SSE de progresso/resultado, chave idempotente por pedido e consulta/recuperação após interrupção |
| Planejamento | Consulta determinística diária pelo assistente, com fontes, avisos e horários apresentados sem aplicar alterações |
| Documentos | Upload/arrastar arquivo, validação de tamanho/formato, extração assíncrona, versões, download autenticado, trechos, busca, perguntas/comparação quando permitidas, reprocessamento e exclusão |
| Memórias | CRUD, importância, expiração, privacidade, busca textual, configurações de captura/recuperação e resolução de conflito |
| Calendário | Visões mensal/agenda, calendário selecionado, leitura Google, sugestões de horário, propostas de criação/edição/exclusão, recorrência, escopo de série/ocorrência e reconciliação de resultado |
| Organização | Rotinas com passos, tarefas recorrentes, pausa/edição/exclusão; regras de automação, execução manual, limites, histórico, cancelamento e decisão de sugestões |
| Conta | Integrações OAuth, escolha de calendários, notificações, preferências de produtividade, temas, sessões/revogação e exclusão reautenticada |

Os dados do produto vêm das APIs reais. As contas e mensagens sintéticas existem apenas na homologação automatizada, não em um modo de demonstração da aplicação.

## Bibliotecas e decisões

- Next.js **16.4.6**, React **19.3.1** e TypeScript, com App Router e Route Handlers.
- TanStack Query **5.108.4** para estado de servidor, deduplicação e invalidação após alterações. Não há persistência do cache privado em disco/localStorage nem retentativa automática de mutações.
- Radix UI **1.8.1** para diálogos e foco; Motion **14.14.0** para transições discretas, com respeito a movimento reduzido.
- React Hook Form/Zod para autenticação; Lucide para ícones; date-fns para calendário; next-themes para aparência; Sonner para feedback; react-markdown/remark-gfm para respostas com formatação segura.
- Fontes distribuídas por `@fontsource`, sem buscar Google Fonts no navegador. Não há analytics, imagens remotas de e-mail, contratação ou chamadas ao modelo para desenhar a interface.
- Playwright **1.65.1**, Edge headless instalado no computador e axe-core para navegador, responsividade e acessibilidade. Em outro sistema, use Chromium instalado conforme a documentação do Playwright e ajuste o canal no arquivo de configuração.

As versões e dependências transitivas exatas estão em `pnpm-lock.yaml`; a seleção das versões principais foi conferida no registro npm. Referências: [Next BFF](https://nextjs.org/docs/app/guides/backend-for-frontend), [autenticação](https://nextjs.org/docs/app/guides/authentication), [CSP](https://nextjs.org/docs/app/guides/content-security-policy), [TanStack Query](https://tanstack.com/query/latest/docs/framework/react/overview) e [Radix Dialog](https://www.radix-ui.com/primitives/docs/components/dialog).

## Autenticação e fronteira do navegador

O navegador fala somente com o Next.js, na mesma origem. O BFF encaminha rotas permitidas à API fixa configurada no servidor. Não encaminha endpoints internos de ferramentas, callbacks OAuth arbitrários, hosts do cliente, cookies de terceiros ou chaves de serviço.

Access/refresh tokens ficam em cookies `HttpOnly`, `SameSite=Lax`, com `Secure` obrigatório em produção. Login devolve somente dados do usuário ao JavaScript. Renovações simultâneas são deduplicadas em memória por processo, com janela curta e limite de entradas; a API mantém validação, rotação e revogação duráveis. Várias réplicas Next exigirão coordenação adicional de refresh na infraestrutura da fase 13; isso não é alegado como resolvido pelo cache local.

Mutações exigem `Origin` exata configurada, inclusive autenticação e início de OAuth. A ausência de Origin não é aceita para escritas do navegador. Há limites de corpo, timeout de leitura, ausência de cache privado, bloqueio de redirecionamentos internos e CSP com nonce por resposta. Scripts de terceiros, HTML de e-mail e HTML embutido nas respostas não são executados. Logs de requisições/URLs, fetches e console do navegador foram desativados no Next para não registrar termos de busca privados; a API preserva seus logs estruturados por rota.

Somente tema e ponteiros de recuperação/recibo sem conteúdo nem credenciais podem usar armazenamento do navegador. Senhas, tokens, mensagens e arquivos não são persistidos em localStorage/sessionStorage pela interface. Ferramentas do navegador naturalmente recebem os conteúdos que o próprio usuário está autorizado a visualizar.

## Ajustes de API necessários ao frontend

- `GET /api/chat/approvals?offset=0`: fila paginada de até 50 aprovações pendentes/em processamento/falhas, limitada às conversas do usuário.
- `GET /api/integrations/gmail/accounts/:id/drafts?offset=0`: até 50 rascunhos, com conta ativa e ownership verificados; nenhum token OAuth retornado.
- O bucket `auth` de cinco tentativas/minuto permanece nos fluxos de credenciais. Leituras autenticadas e módulos de dados deixam de consumir esse bucket, conservando o limite geral existente e os limites específicos de negócio/IA. A alteração evita bloquear navegação, leitura e progresso de documentos depois de cinco consultas.

Nenhuma migração, reset de banco, troca de credencial ou mudança do callback Google registrado foi necessária. O consentimento abre no Google; ao ver a confirmação no callback existente, feche a janela e atualize as contas. O frontend também atualiza as listas quando detecta o fechamento da janela.

## Executar localmente

Na raiz do repositório, com o PostgreSQL LifeFlow existente disponível na porta **15432** e os `.env` do backend/IA já configurados:

```powershell
pnpm.cmd install --ignore-scripts
pnpm.cmd --filter @lifeflow/api build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase12-services.ps1 start -Workers
```

Abra **http://127.0.0.1:3000**. API: `127.0.0.1:3001`; IA: `127.0.0.1:18000`. O launcher não modifica `.env`, não inicia Docker, não para outros projetos e não ativa cobrança. Ele recusa portas ocupadas. `-Workers` habilita sincronização, produtividade, calendário e automações determinísticas para usar as filas; extração/PURGE documental e exclusão de conta também ficam ativos. Processamento generativo automático e digest worker permanecem desligados. Sem `-Workers`, os pedidos dessas filas podem permanecer pendentes, como informado pelo estado da API.

Para a versão compilada local:

```powershell
pnpm.cmd --filter @lifeflow/web build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase12-services.ps1 start -Production -Workers
```

Não execute os dois modos ao mesmo tempo. Para consultar/parar somente os processos registrados pelo launcher:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase12-services.ps1 status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase12-services.ps1 stop
```

Os processos abrem sem janelas visíveis e seus PIDs/horários são conferidos antes da parada. Logs e estado operacional ficam em `.data`, ignorado pelo Git. O PostgreSQL/volume existente não é parado nem apagado pelo script.

Alternativamente, execute `scripts/phase12-local.py api --workers`, `ai` e `web` em terminais separados, usando o Python de `apps/ai-service/.venv`. As variáveis opcionais do frontend estão em [apps/web/.env.example](../apps/web/.env.example); nenhuma chave Gemini ou segredo de serviço deve usar prefixo `NEXT_PUBLIC_`.

## Verificação e evidências

```powershell
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase12-checks.py
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase12-local.py api-tests
pnpm.cmd --filter @lifeflow/web exec playwright test
```

A suíte de navegador privada requer preparar suas contas sintéticas com `scripts/phase12-local.py seed`, com serviços ativos, e excluí-las ao terminar com `cleanup`. Não prepara nem altera a conta pessoal. O comando `audit` verifica a limpeza após a janela real de segurança de 180 segundos. Não avance relógios nem reenvie ações incertas. A suíte pública pode rodar isoladamente com `playwright test public.spec.ts`.

Os relatórios finais desta fase são [frontend_live_results.json](../ml/evaluation/frontend_live_results.json) e [frontend_final_checks.json](../ml/evaluation/frontend_final_checks.json). Logs locais e screenshots de contas sintéticas ficam em `.data`; não devem ser publicados. O manifesto com senhas descartáveis foi removido depois da auditoria aprovada. Uma nova execução começa com `seed`. Os testes locais de contrato/segurança não substituem uma chamada real a serviços Google quando esta for necessária e autorizada.

### Resultados executados em 30/11/2026

| Verificação | Resultado da execução final |
| --- | --- |
| Regressão da API | **442 aprovados**, zero reprovados/ignorados; dez suítes, incluindo 20 testes de segurança |
| Segurança e protocolo do frontend | **9 aprovados**, zero reprovados/ignorados |
| Navegador | **22 aprovados**, zero reprovados/ignorados e zero flaky; desktop 1440×1000 e celular emulado, contra `next start` |
| Build | API e frontend compilados; TypeScript do frontend aprovado |
| Lint | Frontend e arquivos alterados da API aprovados |
| Dependências | Zero avisos conhecidos na auditoria Node de todas as dependências instaladas |
| Uso Gemini | **Zero chamadas novas**; contadores e observações do provedor inalterados |
| Limpeza e preservação | Seis atores conhecidos excluídos; duas contas vazias de tentativas anteriores removidas por teardown restrito; assinaturas das 21 tabelas de negócio verificadas idênticas; zero schemas temporários |
| Arquivos públicos | Nenhum valor de segredo configurado encontrado nos bundles JavaScript públicos; varredura de padrões sem achados nos textos visíveis ao Git |

Total de testes aprovados nesta entrega: **473**. A janela de exclusão e a comparação final do banco são verificações operacionais adicionais, não testes simulados contados nesse total. A suíte Python da fase 11 não foi recontada como execução nova desta fase, pois seu código de produção não foi alterado.

As três aplicações usadas na homologação foram encerradas ao final, pelos PIDs registrados. O PostgreSQL e seu volume foram preservados. Para abrir a interface novamente, use o launcher acima. Nenhum `.env` existente foi editado nesta fase.

O navegador verificou cadastro/login/onboarding, cookies inacessíveis ao JavaScript, renovação real da sessão, tarefas/lista/quadro, upload/download/extração/busca textual, edição/exclusão de memória, criação/pausa de rotina, caixa local e HTML escapado, rascunho e recusa de envio, diálogo com confirmação positiva desabilitada, histórico/Markdown, bloqueio de IA privada, temas, preferências, automações, navegação por teclado, sessões e exclusão reautenticada. As verificações axe não encontraram violações WCAG A/AA nas telas auditadas; isso não cobre todas as possíveis interações.

Durante a homologação foram corrigidos rótulos acessíveis que incluíam o texto de erro, contraste e transições de tema, tratamento do resumo documental JSON, interpretação da listagem de contas ativas, POST sem corpo no BFF, o bucket de login aplicado a consultas de dados e quebra de botões em telas pequenas. O teste de cadastro passou a buscar o ID pela sessão autenticada, pois a navegação podia descartar o corpo da resposta anterior. Duas contas vazias de tentativas anteriores tiveram limpeza de fixture estritamente limitada a nome/domínio/instante do teste e ausência de quaisquer dados/concessões; as contas registradas no manifesto seguem o fluxo de exclusão reautenticada e a espera real de 180 segundos.

Arquivos centrais: [apps/web/src/app](../apps/web/src/app), [componentes](../apps/web/src/components), [interfaces por área](../apps/web/src/features), [BFF](../apps/web/src/lib/server), [testes do navegador](../apps/web/tests/browser), [launcher](../scripts/phase12-services.ps1), [checks](../scripts/phase12-checks.py) e [auditoria final](../scripts/phase12-report.py). Os ajustes de API estão nos controllers de autenticação/módulos de dados, no serviço de chat, no serviço/controller de rascunhos e nos testes de segurança. O schema e as migrações de produção permaneceram em 29 migrações aplicadas.

Prévia pública, sem conteúdo de conta pessoal:

![Landing desktop](assets/phase12-landing-desktop.png)

[Prévia da landing no celular](assets/phase12-landing-mobile.png).

## Limites preservados

- **Zero Gemini nesta fase.** Conteúdo privado continua bloqueado na modalidade gratuita confirmada. Botões generativos, novos embeddings e respostas privadas só ficam disponíveis quando o status real do backend permitir; não há fallback silencioso com dados inventados.
- **Nenhum e-mail real enviado** ou alteração real de evento efetuada pela homologação do frontend. As decisões automatizadas de teste são recusas; o teste impede aprovação positiva/envio/geração. Integrações Google já homologadas nas fases anteriores não foram revalidadas por chamadas fictícias.
- Perfil é somente leitura porque o backend atual não oferece edição de nome/e-mail, troca ou recuperação de senha. Não há botão sem implementação prometendo esses fluxos.
- Calendário mensal consulta o mês selecionado, dentro do limite de 31 dias do backend; células externas ao mês não têm consulta própria. Eventos de vários dias aparecem na data de início; a visão agenda permite revisar seus detalhes. Não se adicionou suporte a convites/convidados além do que o backend permite.
- O streaming é de progresso e resultado real do backend, sem animação de digitação que invente tokens. Interromper a conexão não cancela automaticamente trabalho no servidor.
- Acessibilidade automatizada, um motor de navegador e emulação de celular não equivalem a certificação, testes em todos os aparelhos ou auditoria manual completa com leitores de tela.
- Sem deploy, CI/CD, domínio, cobrança, commit ou push. O próximo trabalho é a fase 13, somente após autorização.
