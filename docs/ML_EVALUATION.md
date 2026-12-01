# Fase 10 — ML, NLP e avaliação de IA

Concluída em **29/11/2026, horário da Bahia**. A auditoria usa timestamps UTC, que já podem indicar 30/11. Foram executados experimentos locais com dados públicos, regressão das integrações e **uma tentativa Gemini real, bem-sucedida**. A fase 11 aguarda autorização.

## O que foi entregue

- Comparação reproduzível de cinco pipelines de classificação de e-mails: baseline majoritário, TF-IDF + Naive Bayes, TF-IDF + regressão logística, embeddings locais LSA + regressão logística e combinação de TF-IDF de palavras/caracteres + regressão logística.
- Precision, recall, F1 por classe, macro F1, matriz de confusão, average precision, área trapezoidal da curva precision-recall e tempos efetivamente medidos. AP e área trapezoidal estão identificadas separadamente no JSON.
- Avaliação offline de recuperação lexical, rankings de embeddings Gemini previamente obtidos de verdade, fusão RRF e reranking lexical. Nenhuma nova chamada de embeddings.
- Casos de regressão explícitos para roteamento e matriz de aprovação; referências verificáveis às demonstrações reais anteriores de agentes. Limites de argumentos, permissões, falhas, recuperação e recibos continuam cobertos pelos testes de integração/graph.
- Versões e hashes dos templates, código estático de prompts/schemas/ferramentas, configurações, modelos, corpus e splits. O registro de experimento permanece separado da configuração de produção.
- Observações duráveis de todas as chamadas **assíncronas usadas pela aplicação** ao SDK Gemini, no ponto comum do orçamento: operação, modelo, versão retornada pelo provedor quando disponível, execução do agente, latência, tokens e custo opcional. O avaliador Gmail antigo também passou a usar esse cliente com orçamento e métricas, removendo a substituição por um cliente SDK sem proteção.
- Relatório operacional local, sem criar endpoint público, e comandos para rodar em portas alternativas sem editar `.env` ou interromper outro projeto.

## Classificação: dados, método e resultados reais

Fonte: [SpamAssassin public corpus, Apache](https://spamassassin.apache.org/old/publiccorpus/), arquivos de 28/02/2003 `easy_ham`, `hard_ham` e `spam`. Os termos do [readme do corpus](https://spamassassin.apache.org/old/publiccorpus/readme.html) oferecem seu uso para testes de filtros; o copyright das mensagens continua com os remetentes. Os e-mails brutos permanecem **ignorados pelo Git**, em `ml/datasets/spamassassin`; não são redistribuídos, renderizados em navegador, enviados a destinatários ou importados na conta Gmail. O único texto enviado ao Gemini nesta fase veio desse corpus público.

O download tem limite de tamanho, SHA-256 fixado em [manifesto](../ml/evaluation/public_email_manifest.json), validação antes da leitura e leitura dos membros do tar sem extração para o disco. HTML é convertido em texto inerte, sem executar scripts ou seguir links; anexos e cabeçalhos de transporte/filtros são descartados. O conteúdo usado é assunto e corpo, limitado por mensagem. Nenhuma mensagem privada do LifeFlow participa do treino.

Foram lidas **3.250 mensagens** e mantidos **3.179 templates únicos** após normalizar caixa, espaços, números, URLs e endereços e remover repetições. Templates conflitantes seriam excluídos; não foram encontrados. Divisão com sementes 42/43 e estratificação por origem: **1.907 treino, 636 validação e 636 teste**. O teste contém 539 ham e 97 spam. Não há grupos normalizados compartilhados entre splits. Essa medida reduz duplicação evidente, mas não garante ausência de similaridade semântica ou correlação por autor.

Vocabulário, IDF e SVD são ajustados **somente no treino**, usando pipelines. O protocolo segue a recomendação de [evitar vazamento entre treino e teste do scikit-learn](https://scikit-learn.org/stable/common_pitfalls.html). Hiperparâmetros e limiar 0,5 são fixos; a seleção usa macro F1 da validação. A repetição técnica após adicionar limites de leitura preservou os mesmos splits, parâmetros e resultados de qualidade; não houve ajuste pelo teste.

Resultados do holdout, conforme [public_email_results.json](../ml/evaluation/public_email_results.json):

| Pipeline | Macro F1 validação | Macro F1 teste | Precision spam | Recall spam | F1 spam | AP spam |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Majoritário | 0,4564 | 0,4587 | 0 | 0 | 0 | 0,1525 |
| TF-IDF + Naive Bayes | 0,9122 | 0,8880 | 0,9851 | 0,6804 | 0,8049 | 0,9651 |
| TF-IDF + regressão logística | 0,9370 | 0,9223 | 1,0000 | 0,7629 | 0,8655 | 0,9823 |
| LSA 128 + regressão logística | **0,9644** | 0,9447 | 0,9878 | 0,8351 | 0,9050 | 0,9695 |
| Palavras + caracteres + regressão logística | 0,9603 | 0,9547 | 1,0000 | 0,8557 | 0,9222 | 0,9881 |

Selecionado pelo critério fixado: **LSA 128 + regressão logística**, mesmo que o híbrido tenha pontuação maior no teste. Sua matriz, linhas reais e colunas previstas, ordem ham/spam: `[[538, 1], [16, 81]]`. O tempo amortizado de inferência em lote foi aproximadamente **0,375 ms/mensagem** para LSA e **2,194 ms/mensagem** para o híbrido, com duas threads; são medições deste computador, não p95 de produção. O JSON contém os tempos de treino e de cada lote e a configuração completa.

**Decisão: experimento, sem promoção automática para produção.** Esse corpus histórico majoritariamente em inglês permite comparar métodos e custos de inferência local; não valida prioridades, prazos ou as categorias em português do LifeFlow. As marcações SPAM confiáveis do Gmail continuam resolvidas pela regra já existente, sem Gemini. Não houve treinamento privado, modelo de classificação novo aplicado à caixa pessoal ou exportação de pesos para uso automático. LSA é uma representação vetorial aprendida localmente, não um Transformer pré-treinado.

Um Transformer e um benchmark LLM de todo o corpus não foram executados: não há evidência de benefício suficiente para justificar download adicional ou consumo da cota. A tarefa binária deste corpus também não fornece rótulos para resumos, entidades, pendências ou todas as categorias do produto. Nenhuma métrica dessas tarefas foi inventada a partir das próprias respostas do modelo.

## Embeddings, busca híbrida, reranking e RAG

[offline_ai_results.json](../ml/evaluation/offline_ai_results.json) recalcula os resultados locais e preserva o hash e a data do [artefato real de embeddings da fase 3](../ml/evaluation/gmail_embedding_results.json). São **oito mensagens artificiais e três consultas**, claramente identificadas como casos de regressão, sem estimativa representativa de produção:

| Recuperação | Recall@3 | Precision@3 | MRR |
| --- | ---: | ---: | ---: |
| TF-IDF | 0,3333 | 0,1111 | 0,5000 |
| Rankings Gemini gravados | 1,0000 | 0,3333 | 1,0000 |
| RRF, constante 60 | 1,0000 | 0,3333 | 0,8333 |
| Candidatos semânticos top 5, reordenados por cosseno TF-IDF | 1,0000 | 0,3333 | 0,6111 |

O reranking lexical **reduziu o MRR nessa amostra**; não foi ativado no produto. A busca híbrida PostgreSQL/pgvector/RRF já existente foi preservada. A amostra não demonstra superioridade geral de nenhum método. O processamento de e-mails/documentos/memórias já fornece chunks, embeddings normalizados de 768 dimensões, similaridade vetorial, busca lexical e respostas com fontes. Não foram regenerados vetores da conta pessoal nesta fase.

Validação de citações literais e schemas não prova fidelidade semântica de um resumo ou resposta RAG. Não há conjunto representativo com julgamentos humanos de relevância, completude ou factualidade; métricas de resposta e NER/extração de datas por entidade permanecem **não medidas**. Prazos, tarefas e compromissos usam a extração estruturada/validação existente, com evidências e tratamento de ambiguidade, sem acrescentar treinamento sem justificativa.

## Agentes, prompts e qualidade

O arquivo [agent_regression_cases.json](../ml/evaluation/agent_regression_cases.json) declara a origem manual e artificial dos 25 casos. O roteamento local produziu **23 rotas exatas em 25**; a ferramenta requerida ficou disponível nos 25. `Show my inbox` e a pergunta indireta sobre boletos caíram na rota geral, que disponibiliza o registro completo de ferramentas. Isso é um limite da redução de escopo pelo roteador; ownership e aprovação no backend continuam obrigatórios. Não se trata de acurácia do Gemini nem de tráfego real rotulado.

A matriz avalia a coerência da política de cada ferramenta registrada; ferramentas desconhecidas exigem aprovação. As 27 integrações do assistente e os testes Python verificam seleção fora da especialidade, argumentos/limites, contextos concorrentes, recusa de múltiplas escritas, timeout, aprovação e recuperação sem replay. Esses casos usam provedores controlados e não são apresentados como homologação real do modelo.

O relatório referencia, com SHA-256, **duas demonstrações reais históricas**, das fases 8 e 9: proposta de automação/aprovação/recuperação e planejamento das quatro fontes/aplicação posterior. Cada demonstração consumiu uma chamada já registrada naquela fase. Não se executou novo chat, criação de evento ou envio de e-mail para aumentar uma estatística nesta fase. As verificações e falhas locais injetadas são preservadas como tal; os tokens antigos não foram reconstruídos por estimativa.

O registro inclui hashes dos símbolos estáticos `SYSTEM`, `SYSTEM_PROMPT`, `PROMPT_VERSION`, hash de todo o código Python da aplicação e identificadores de modelos/configurações. Não há alegação de teste A/B de qualidade entre prompts: seriam necessárias consultas rotuladas, revisão independente de respostas e comparação pareada apropriada. A ausência desse conjunto não é substituída por respostas simuladas ou por rótulos gerados pelo próprio modelo. Não foi criada outra etapa no roadmap.

## Monitoramento de chamadas e custo

Migração aditiva **`20261129030000_model_observations`**, aplicada no banco existente; 26 migrações aplicadas no total. O modelo Prisma `ModelObservation` contém somente metadados operacionais. Não grava corpo/assunto de e-mail, memória, prompt dinâmico, resposta, argumentos, capacidade JWT, conta, senha ou chave. O hash de artefato corresponde aos arquivos estáticos; contexto privado não participa dele. A configuração registrada inclui parâmetros numéricos, formato permitido, task type, thinking budget e nomes das ferramentas declaradas, sem seus argumentos.

O cliente reserva no orçamento comum antes de chamar o SDK e grava `STARTED` antes do dispatch. Há apenas uma tentativa SDK por chamada. Retorno do SDK vira `RETURNED`; erro tipado vira `FAILED`; cancelamento vira `CANCELLED`, com resultado externo incerto. Um crash ou falha na gravação final pode deixar `STARTED`: o relatório não converte esse estado em sucesso ou custo zero e não o repete automaticamente.

Se a gravação inicial estiver indisponível, não há dispatch ao provedor (`METRICS_UNAVAILABLE`, retryable). A reserva local já feita pode permanecer conservadoramente consumida. Se a gravação final falhar após resposta, a resposta paga é preservada para não provocar nova chamada por falha de telemetria. Os jobs existentes continuam responsáveis por retries limitados; métricas não criam um segundo mecanismo de retentativa.

Tokens de entrada, resposta, thinking, cache e total vêm de `usage_metadata`; campos ausentes ficam `null`. `RETURNED` indica retorno do SDK, **não aprovação do schema, grounding ou qualidade da resposta**. Execuções do agente correlacionam chamadas por UUID interno. O relatório agrupa por operação/modelo/release/hashes, mostra cobertura dos valores conhecidos, p50/p95 e soma dos tokens/custos conhecidos por execução. Essa soma cobre chamadas correlacionadas no processo; chamadas adicionais feitas por serviços de ferramentas através de HTTP não herdam automaticamente esse UUID e continuam registradas separadamente. Não se alega custo completo de uma tarefa distribuída. Uma única amostra não sustenta conclusão sobre p95 operacional. Latência de modelo não equivale ao tempo completo da tarefa.

Tarifas ficam **sem configuração por padrão**. `AI_PRICING_VERSION` e os três campos `AI_*_USD_PER_MILLION` permitem uma estimativa fornecida pelo operador para o `GEMINI_MODEL`; é necessário nomear uma versão e informar tarifas válidas. O cálculo separa entrada com/sem cache e saída + thinking, conforme a estrutura da [documentação de preços do Google](https://ai.google.dev/gemini-api/docs/pricing). Não assume tarifa, plano gratuito, cobrança ou custo de ferramentas externas. Embeddings sem tarifa/tokenização correspondente ficam desconhecidos. Nada foi contratado ou ativado para cobrança. O relatório não chama soma parcial de custo total.

Na chamada real desta fase, [phase10_live_results.json](../ml/evaluation/phase10_live_results.json) registra a seleção determinística de **um e-mail público**, sem fornecer o rótulo spam ao modelo. A análise retornou SPAM, resumo de 521 caracteres, três evidências validadas, zero tarefas e zero compromissos. Não se inferiu taxa de acerto a partir desse único caso. O relógio de referência foi fixado na data de coleção, não atribuído como data de recebimento real; não se alegou acerto de prazo.

[model_observation_results.json](../ml/evaluation/model_observation_results.json): **986 tokens de entrada, 202 de resposta, 1.188 totais, 2.591,677 ms** de SDK, custo desconhecido por falta de tarifa. A captura foi real, persistida e consultada novamente no PostgreSQL. Depois da chamada houve somente um refinamento local na configuração registrada (nomes de ferramentas); o hash do artefato executado permanece no registro original e o hash final no registry, sem fingir nova chamada com a versão final.

O orçamento local do dia **29/11 Pacific passou de 2 para 3**, sob teto temporário de baseline + 1 apenas no processo do avaliador. O serviço continua com máximo de 20; não houve reconciliação, reset ou exclusão de reservas históricas. O consumo externo do projeto pode incluir usos fora do LifeFlow: reserva local não é fatura nem painel do Google.

## Ambiente e comandos reproduzíveis

As portas 5432/8000 estavam ocupadas pelo Sappi e os contêineres LifeFlow estavam parados. A primeira migração e os testes PostgreSQL falharam porque apontavam ao banco de outro projeto, cuja autenticação os rejeitou. Não era falha Gemini. O PostgreSQL **do LifeFlow** foi iniciado na porta **15432**, reutilizando o volume `lifeflow-ai_postgres_data`; nenhuma senha, `.env` ou dado foi alterado. Não houve intervenção nos contêineres Sappi. API LifeFlow: **3001**; IA LifeFlow: **18000**. `run.py` agora respeita HOST/PORT da configuração, antes fixados em código.

Na raiz, PowerShell:

```powershell
# Caso o PostgreSQL próprio esteja parado; não execute compose down nem remova volumes.
$env:POSTGRES_PORT='15432'
docker compose up -d postgres
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py migrate
```

Em dois terminais, respectivamente:

```powershell
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py api
```

```powershell
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py ai
```

O launcher mantém os workers da API desligados, habilita as funcionalidades manuais da IA e ajusta portas/URLs só no ambiente dos subprocessos. Chamadas manuais continuam sujeitas ao orçamento; iniciar os serviços não faz chamadas Gemini. Não é preciso reconectar Gmail/Calendar para esta entrega. A conta permaneceu preservada, mas não se refez validação OAuth nesta fase.

Sem Gemini, para reproduzir os experimentos:

```powershell
.\apps\ai-service\.venv\Scripts\python.exe -m pip install --only-binary=:all: -r ml/requirements.txt
.\apps\ai-service\.venv\Scripts\python.exe ml/evaluation/public_email_benchmark.py --download
.\apps\ai-service\.venv\Scripts\python.exe ml/evaluation/public_email_benchmark.py
.\apps\ai-service\.venv\Scripts\python.exe ml/evaluation/offline_ai_evaluation.py
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py report
```

O download requer internet e valida os hashes existentes; treino e avaliação offline não precisam de rede ou credenciais. A avaliação de roteamento força credenciais inertes, porta de banco inválida e orçamento zero no próprio processo para não poder consumir a cota. As dependências ML estão fixadas em `ml/requirements.txt`, separadas das dependências necessárias ao serviço; foram instaladas apenas no `.venv` do projeto.

Para conferir serviços, testes e métricas sem consumir a cota:

```powershell
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py python-tests
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py api-tests
.\apps\ai-service\.venv\Scripts\python.exe scripts/phase10-local.py audit
```

Os relatórios brutos dos testes ficam em `.data`, ignorado pelo Git. A auditoria publica contagens e hashes no artefato de avaliação, sem mensagens privadas. O alvo `live` é **pago/consome cota**, já foi executado e se recusa a rodar novamente enquanto existir seu artefato; não apague o arquivo para tentar de novo. O avaliador não envia e-mails nem executa ferramentas. Os avaliadores históricos das outras fases podem criar fixtures externas/consumir Gemini e não são necessários para repetir a auditoria da fase 10.

## Verificação final e limites

[phase10_final_checks.json](../ml/evaluation/phase10_final_checks.json): **PASSED**. API: 414 testes aprovados; Python: 175 aprovados, um teste LangGraph opcional ignorado. **589 aprovados**, zero falhas finais; os dois testes PostgreSQL inicialmente bloqueados pelo conflito de ambiente passaram após usar o banco correto. Build Nest, geração/validação do Prisma, consistência das dependências Python e verificação de whitespace também passaram.

Foram verificados no ambiente real: migração aplicada, persistência da observação Gemini, contadores, zero schemas temporários restantes, saúde HTTP 200 de API/IA e proteção 401 dos endpoints internos sem credenciais. As **67 mensagens Gmail, 17 conversas existentes e demais contagens da aplicação ficaram preservadas**. Nenhum e-mail real enviado, evento criado, reset, commit, push ou deploy nesta entrega.

Os resultados não demonstram qualidade representativa em português, calibração de confiança, fidelidade humana de resumos/RAG, generalização de extração de entidades, carga, disponibilidade prolongada ou vantagem de um Transformer. Qualidade online só pode ser monitorada com rótulos/feedback apropriados, sem transformar previsões em verdade de referência. Os hashes versionam evidências e configurações; não substituem uma avaliação humana. O serviço deve ser reiniciado ao trocar código/prompts, mantendo os arquivos da versão em execução imutáveis. Metadados não têm expurgo automático nesta entrega; o acesso é somente administrativo local. Revisão geral de segurança/escala/observabilidade pertence à fase 11 já existente, ainda não iniciada.
