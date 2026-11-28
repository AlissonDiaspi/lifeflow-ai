# Fase 3 — homologação real

Concluída em 28/11/2026, dentro da fase 3 existente. Não foi criada outra etapa no roadmap. A autorização posterior do usuário incluiu iniciar a fase 4 e respeitar 20 requisições Gemini por dia.

## Resultado e escopo

Evidências: [relatório cronológico sanitizado](../ml/evaluation/phase3_real_homologation.json), [diagnóstico do provedor](../ml/evaluation/gemini_diagnostics.json). Os registros anteriores de falhas foram preservados; o último `verification_snapshot` está `PASSED`.

A conta Gmail foi reconectada pelo usuário. O perfil real retornou 7.620 mensagens e 6.813 threads na primeira verificação. Foram importados lotes reais e amostras pesquisadas pela API Gmail: o armazenamento local passou de 20 para **67 mensagens**. O bootstrap completo permanece `IN_PROGRESS`, com checkpoint preservado; não se declarou importação integral ou homologação incremental de uma caixa completamente importada.

| Fluxo real | Resultado observado |
| --- | --- |
| OAuth, leitura e sincronização | Autenticação real, HTTP 202, dois lotes de dez e importação direcionada; gravação de mensagens/threads e checkpoints |
| Classificação, prioridade e resumo | Seis mensagens da amostra final com análise Gemini concluída; exemplos de avisos, promoções e pedido de ação profissional |
| Pendência e prazo | Mensagem real de teste técnico classificada `WORK/HIGH`, com ação necessária e data absoluta; horário e offset conferidos independentemente contra o texto inglês original |
| Embeddings | Seis mensagens da amostra final indexadas, 39 chunks; provedor Gemini e PostgreSQL/pgvector reais |
| Busca híbrida e RAG | Um resultado textual, três híbridos, alvo recuperado; resposta com uma citação válida e contexto suficiente |
| Consulta pelo chat | Resposta concluída com referência ao e-mail; checkpoint LangGraph confirmou `gmail_read: success` |
| Rascunho | Texto gerado pelo Gemini, armazenado localmente como `DRAFT` |
| Aprovação | Solicitação real `PENDING`, hash do conteúdo conferido, decisão negativa `REJECTED`; rascunho continuou local, sem identificador de envio no Gmail |
| Recuperação | Interrupção real do FastAPI, falhas reais 503/429 e posterior conclusão do job após correção e nova tentativa explícita |

**Nenhum e-mail foi enviado.** Aprovação positiva e entrega real foram deliberadamente excluídas, conforme a restrição do usuário. Os testes de integração cobrem o envio com provedor controlado; isso não é apresentado como homologação de entrega externa.

## Diagnóstico de 503/504 e correções

- Chamadas pequenas reais, simples e estruturadas, retornaram sucesso em 0,769 s e 0,648 s. Isso confirmou funcionamento básico da chave, modelo, API `v1beta` e schema naquele instante; não prova disponibilidade contínua.
- O processamento de mensagens reais também recebeu `503 PROVIDER_UNAVAILABLE`. Houve indisponibilidade externa intermitente, com sucessos em outros momentos. Não foi constatada uma falha permanente de credencial Gemini.
- O erro 504 da avaliação anterior não preservava detalhes suficientes para atribuição definitiva. Agora `PROVIDER_TIMEOUT`, `SDK_TIMEOUT`, `APPLICATION_TIMEOUT`, `AI_HTTP_TIMEOUT` e indisponibilidade da rede/serviço são distinguidos. Não se afirma ter reproduzido cada tipo de timeout ao vivo.
- O SDK antes podia repetir chamadas ocultamente. Clientes compartilhados agora usam **uma tentativa por chamada**, timeout padrão de **25 s**; a operação Gmail tem **35 s**, e o cliente NestJS **40 s**. O diagnóstico inicial registra 30 s porque antecedeu o ajuste para 25 s.
- `AI_DISABLED`, autenticação interna e requisição inválida não são confundidas com sobrecarga externa.
- Foram observados `429 PROVIDER_RATE_LIMIT` e `google.rpc.RetryInfo`, com espera até aproximadamente 05h de 28/11 na Bahia. O usuário escolheu aguardar; não houve novas chamadas antes da reposição. Não se inferiu uma janela de cota específica apenas pelo status 429.
- Em 28/11, o provedor aceitou chamadas. O caso pendente expôs `intent` acima do limite e evidências reescritas. Foram mantidas as validações estritas; o prompt ganhou limites explícitos, arrays preservam `maxItems`, e o modelo passou a citar IDs de trechos. O servidor resolve os IDs para spans literais da fonte e valida novamente.
- Mensagens somente HTML ficavam sem `bodyText`. O normalizador agora extrai texto localmente com `html-to-text`, preserva HTML original, ignora scripts/estilos/imagens e não carrega recursos externos. O novo caso real de prazo passou pela extração corrigida.
- URLs, códigos identificados e segredos são removidos da visão enviada ao modelo. Os originais continuam no banco para o proprietário. Metadados registram quando houve redação/truncamento.

A falha OAuth anterior era mascarada por uma resposta genérica. Reconectar resolveu o acesso real; não há evidência suficiente para atribuí-la especificamente a expiração, revogação ou outro motivo de refresh.

## Retentativa e orçamento

Jobs duráveis mantêm até três tentativas por ciclo, lease e fencing. Falhas transitórias usam backoff com jitter e respeitam o maior `Retry-After`/`RetryInfo`. Jobs futuros não são executados nem consomem novas tentativas enquanto aguardam. Reabrir um ciclo esgotado foi uma ação explícita do roteiro, registrada com o erro e a contagem anteriores; não há loop de reinício automático.

O contador adicional `GeminiDailyUsage` limita **todos os clientes compartilhados do serviço de IA a 20 chamadas por dia**, incluindo chat, Gmail, embeddings, memória e tentativas que falham. Usa reserva atômica PostgreSQL antes de chamar o provedor, persiste entre reinícios e bloqueia se o banco não estiver disponível. A janela segue `America/Los_Angeles`. Não substitui a cota Google nem mede usos feitos fora deste serviço.

Até a auditoria final de 28/11 foram registradas **11 chamadas no dia**: seis para concluir a homologação Gmail, incluindo falhas, e cinco para validar memória. Nenhum outro teste local faz chamadas ao Gemini. Os workers de sincronização, IA e digest ficaram desligados no processo de homologação; a solicitação de importar a caixa inteira foi desativada preservando o checkpoint.

## Reprodução

1. Inicie os serviços locais conforme [memória](MEMORY.md), com os workers desligados.
2. Se necessário, rode `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase3-login.ps1 -ReconnectGmail` na raiz. A senha é digitada somente no terminal; o navegador conclui OAuth. O script cria uma sessão temporária protegida fora do repositório.
3. Compile com `pnpm.cmd --filter @lifeflow/api build`. Os roteiros usam o JavaScript compilado por causa dos imports do cliente Prisma gerado.
4. Em `apps/api`, `node dist/scripts/gmail-live-homologation.js verification_snapshot` consulta o estado; não chama o Gemini. `process_pending_once` faz no máximo uma análise de job vencido; `index_current_once` pode fazer uma chamada de embeddings. As ações de busca/RAG/chat/rascunho também consomem a cota: não execute o roteiro inteiro indiscriminadamente.

O executor bloqueia envio e decisão positiva de aprovação. Identificadores privados ficam no estado temporário; o JSON do repositório contém hashes, contagens e estados. A avaliação de dados artificiais anterior continua como experimento separado e não substitui estas evidências reais.

Ao finalizar, `session_cleanup` revoga somente a sessão criada para homologação e remove o arquivo temporário de credenciais. A conexão OAuth Gmail permanece ativa. Para repetir depois dessa limpeza, execute o login local novamente.

## Limites

Amostra pequena, revisão manual e conferência literal não permitem declarar métricas de qualidade de produção. Não foram realizados importação integral, teste de carga, aprovação positiva, entrega externa, verificação OAuth pública ou deploy. Não houve reset de banco, sobrescrita de `.env`, commit ou push.

Referências oficiais: [limites e reposição de cota](https://aistudio.google.com/docs/rate-limits), [diagnóstico e retentativas](https://aistudio.google.com/docs/troubleshooting), [conversor HTML utilizado](https://github.com/html-to-text/node-html-to-text).
