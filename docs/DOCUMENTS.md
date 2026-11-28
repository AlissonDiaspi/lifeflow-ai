# Fase 5 — documentos inteligentes e RAG

Implementada em 28/11/2026, mediante autorização explícita. Preserva NestJS, FastAPI, Gemini, LangGraph, PostgreSQL/pgvector e o orçamento compartilhado de 20 chamadas/dia. Não inclui frontend ou a fase 6.

## Funcionalidades entregues

Upload autenticado de TXT UTF-8, Markdown UTF-8, PDF textual e DOCX. O arquivo original fica em armazenamento local privado, usando nome UUID gerado pelo servidor, fora de qualquer rota estática. São validados extensão, MIME, assinatura e conteúdo; o nome enviado pelo usuário é apenas metadado. Download exige ownership e usa `attachment`, tipo binário e `nosniff`.

Limites: 10 MiB por arquivo, 100 MiB armazenados por usuário, até 100 documentos e 20 versões por documento. Todas as versões contam para a quota de armazenamento. Uploads iguais na versão ativa do próprio usuário são deduplicados por SHA-256, incluindo concorrência; não há deduplicação observável entre usuários.

A aceitação é HTTP 202. O worker local extrai texto, metadados e proveniência e gera resumo extrativo com fontes. Ele não chama Gemini. Indexação, RAG, comparação e análise generativa são solicitações explícitas e respeitam a cota global. Os modelos não recebem credenciais internas ou caminhos de armazenamento.

```mermaid
flowchart LR
    Upload[Upload JWT / multipart] --> Blob[Arquivo privado / UUID]
    Upload --> Job[Job durável PostgreSQL]
    Job --> Worker[Worker local / lease]
    Worker --> Parse[FastAPI / subprocesso offline]
    Parse --> Text[Texto / metadados / chunks / resumo extrativo]
    Text --> Index[Indexação explícita em lotes]
    Index --> Gemini[Gemini / contador global 20]
    Gemini --> Vector[(pgvector / HNSW)]
    Text --> Lexical[Busca textual / GIN]
    Vector --> RRF[Fusão de rankings]
    Lexical --> RRF
    RRF --> Agent[Agente especializado em documentos]
    Agent --> Answer[Resposta / fontes / evidências literais]
    Chat[Chat LangGraph] --> Tools[Ferramentas de leitura autenticadas]
    Tools --> Text
```

## Extração e segurança

- TXT/Markdown usam UTF-8 validado e rejeitam controles binários. Parágrafos recebem localização estável.
- PDF usa `pypdf` 7.2.0, sem executar JavaScript, abrir links, imagens ou programas externos. Rejeita criptografia e gatilhos ativos de abertura. Há limites de páginas, recursão, streams, descompressão e trabalho de parsing; texto recebe referências por página.
- DOCX é lido como ZIP/XML sem descompactar entradas no filesystem. Limita quantidade, tamanho descomprimido e razão de compressão; rejeita caminhos suspeitos, entradas criptografadas e conteúdo binário ativo. `defusedxml` bloqueia DTD/entidades externas. Extrai parágrafos, inclusive os de tabelas, e metadados de título/autor quando presentes.
- O parser roda em subprocesso descartável, com timeout de 20 segundos e no máximo duas extrações simultâneas por processo FastAPI. Não usa shell nem executa arquivos enviados.
- O processamento rejeita documentos sem texto e conteúdo acima de 200 mil caracteres; não declara processamento completo após truncamento silencioso. Há limite de 256 chunks.
- Texto original extraído permanece no registro privado. Chunks destinados ao modelo removem URLs e segredos identificados, mantendo localização e hash. Citações usam essa visão sanitizada, explicitada na proveniência.

Upload aceito não significa arquivo já processado. Um PDF corrompido pode passar pela assinatura e terminar como `FAILED` na extração, com código seguro consultável. PDFs digitalizados sem camada textual precisam de OCR externo; OCR e formatos antigos `.doc`, macros `.docm`, HTML e ZIP genérico não são suportados nesta entrega.

## Fila, versões e exclusão

`Document`, `DocumentRevision`, `DocumentChunk` e `DocumentJob` foram adicionados por migração incremental. Jobs `EXTRACT`, `INDEX` e `PURGE` usam claim atômico, lease, até três tentativas consecutivas e recuperação após expiração. Erros permanentes falham imediatamente; erros transitórios respeitam backoff e `Retry-After`.

Uma versão nova substitui a versão ativa para recuperação e cancela jobs antigos. Versões anteriores continuam disponíveis para download autenticado; não são usadas no RAG. Reprocessar mantém a versão e o arquivo original, remove derivados e inicia novo ciclo explícito de extração. A indexação usa batches de no máximo 32 chunks, possivelmente de vários documentos; sucesso parcial é persistido e retomado na próxima solicitação, sem gerar de novo vetores já gravados.

Gravações após extração, embeddings ou análise verificam versão, lease e referências atuais. Uma resposta atrasada não restaura conteúdo apagado ou anterior a um reprocessamento. A leitura verifica o SHA-256 do blob antes de encaminhá-lo ao parser.

Excluir oculta o documento e remove texto, resumos, análise, chunks e vetores por transação. Um job `PURGE` elimina os arquivos de todas as versões e, então, o registro restante. Enquanto a limpeza não termina, somente um marcador de exclusão e os dados necessários para localizar os blobs ficam retidos. `GET /documents/deletions` mostra o andamento sem expor o conteúdo; se `PURGE` falhar, repetir `DELETE /documents/:id` reabre o ciclo. Nenhum caminho fornecido pelo cliente é usado para remoção.

Excluir o documento não apaga respostas antigas do chat que já citaram o conteúdo. O histórico de conversas é um armazenamento independente, assim como nas memórias da fase 4.

## Busca, RAG e agente

Chunks têm até 1.200 caracteres, passo de 1.000 e overlap de 200 dentro de cada página/parágrafo. Embeddings Gemini têm 768 dimensões normalizadas, com modelo e hash associados. Não há indexação paga automática.

A busca textual usa GIN/`tsvector` em português. A semântica usa pgvector/HNSW; a híbrida faz Reciprocal Rank Fusion, retornando até cinco trechos. Todos os caminhos filtram usuário, versão ativa e exclusão antes de retornar fontes. A consulta vetorial exige embedding compatível com o modelo do índice. Embeddings de consulta são reaproveitados por dez minutos no mesmo processo, com chave por usuário/hash, até cem entradas; reiniciar o processo perde somente esse cache.

O agente especializado responde e extrai informações em modo estruturado, sem ferramentas executáveis. Fontes são dados não confiáveis. O modelo escolhe IDs de spans; o servidor resolve-os para texto literal e valida novamente fonte, citação e evidência. Ausência de suporte deve produzir `insufficient_context`. Exclusão ou mudança de versão durante a geração invalida a resposta. Referências são `document:<chunkId>`, acompanhadas de documento, versão e página/parágrafo.

`analyze` retorna resumo, fatos, obrigações e prazos explícitos, com evidência. Analisa até oito chunks e informa `coveredChunks`, `totalChunks` e `completeCoverage`; resumo de um documento longo não é apresentado como cobertura integral. Datas ambíguas ficam `null`. Achados são sugestões informativas: não criam tarefas, eventos, memórias ou envios automaticamente.

Comparação seleciona fontes de cada um dos documentos pedidos, até cinco, e declara a cobertura de trechos. O chat tem `document_list`, `document_search` e `document_read`, registrados nas políticas existentes como leitura. O gateway usa a capacidade assinada por usuário/conversa já existente; o modelo não pode escolher outro usuário nem obter caminhos de arquivo. Ferramentas de alteração/exclusão de documentos não foram expostas ao agente.

Não foi adicionado reranker: no conjunto medido, a busca textual já recuperou os alvos. Não há benefício comprovado que justifique outra chamada ou um modelo adicional nesta etapa. A validação literal de citações é um controle estrutural, não uma prova automática de entailment de toda frase.

## API

Base: `http://127.0.0.1:3001/api`; endpoints públicos abaixo exigem JWT.

| Método e caminho | Comportamento |
| --- | --- |
| `POST /documents` | Upload multipart com único campo `file`; HTTP 202 |
| `GET /documents?offset=0` | Lista até 50 documentos próprios |
| `GET /documents/:id` | Metadados, versões e estado dos jobs atuais |
| `GET /documents/:id/chunks?offset=0` | Até 20 trechos e referências da versão ativa |
| `POST /documents/:id/versions` | Upload de nova versão; HTTP 202 |
| `GET /documents/:id/versions/:version/download` | Download privado do original |
| `POST /documents/:id/reprocess` | Reinicia extração, sem alterar versão; HTTP 202 |
| `POST /documents/index` | Um batch de embeddings; retorna `indexedChunks`, `providerCalls`, `pending` |
| `POST /documents/:id/retry-index` | Reinicia indexação que terminou `FAILED`; HTTP 202 |
| `POST /documents/search` | Busca textual, semântica ou híbrida |
| `POST /documents/ask` | Resposta fundamentada com evidências e fontes |
| `POST /documents/compare` | Compara de dois a cinco documentos próprios |
| `POST /documents/:id/analyze` | Resumo generativo e extração estruturada |
| `DELETE /documents/:id` | Oculta dados imediatamente e enfileira limpeza; HTTP 202 |
| `GET /documents/deletions` | Estado da limpeza de exclusões próprias |

Corpos de consulta:

```json
{"query":"Qual é o prazo do projeto?","mode":"text","documentIds":["<UUID>"]}
```

```json
{"query":"Compare os valores e obrigações destes contratos","documentIds":["<UUID 1>","<UUID 2>"]}
```

`mode` afeta `search`; `ask` e `compare` usam recuperação híbrida. Sem fontes, `ask` retorna insuficiência de contexto sem geração paga. `index` pode precisar de solicitações adicionais para documentos grandes; a existência de texto e resumo extrativo não depende de embeddings.

## Execução e teste manual

Instale dependências no projeto e aplique a migração pelo fluxo existente, sem reset:

```powershell
pnpm.cmd install
pnpm.cmd --filter @lifeflow/api exec prisma migrate deploy
pnpm.cmd --filter @lifeflow/api exec prisma generate
pnpm.cmd --filter @lifeflow/api build
# Em apps/ai-service:
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
```

O serviço de IA mantém a chave existente; não cole credenciais em relatórios. Em terminais separados:

```powershell
# apps/ai-service, para habilitar chamadas explícitas:
$env:DOCUMENT_AI_ENABLED='true'
$env:GEMINI_DAILY_REQUEST_LIMIT='20'
.\.venv\Scripts\python.exe run.py
```

```powershell
# apps/api; somente extração/purge automáticos, sem Gemini:
$env:DOCUMENT_WORKER_ENABLED='true'
$env:GMAIL_PROCESSING_WORKER_ENABLED='false'
node dist/src/main.js
```

O worker tem padrão desabilitado; ative-o no processo de execução. `DOCUMENT_STORAGE_DIR` pode apontar para um diretório privado; o padrão é `.data/documents` no diretório de trabalho da API. `.data/` está ignorado no Git. Nenhum `.env` existente foi sobrescrito.

Com um JWT obtido no login existente:

```powershell
$token = '<ACCESS TOKEN>'
curl.exe -X POST http://127.0.0.1:3001/api/documents -H "Authorization: Bearer $token" -F "file=@C:\Docs\contrato.pdf"
```

1. Consulte o ID retornado em `GET /documents/:id` até `READY`; examine metadados, trechos e resumo extrativo. Esse fluxo não consome Gemini.
2. Consulte `/documents/search` com `mode=text` e confirme a fonte.
3. Quando houver cota, chame `/documents/index` uma vez. Se `pending=true`, confira jobs antes de solicitar outro batch.
4. Use `/documents/ask` ou peça no chat para ler o documento e citar a referência. Cada chat com ferramenta normalmente usa duas gerações; RAG sem cache pode usar um embedding e uma geração. `analyze` e comparação geram respostas adicionais. O limite global impede superar 20; não repita a avaliação completa se a cota estiver curta.
5. Envie nova versão e confirme que a busca usa apenas a nova. Reprocesse-a se necessário.
6. Exclua, confirme ausência nas buscas e acompanhe `/documents/deletions`; após o purge, o registro desaparece. Não há envio de e-mail nesse módulo.

## Validação executada

| Verificação | Resultado |
| --- | --- |
| API unitária, incluindo política de upload/chunks | 117 aprovados |
| Integração Gmail | 105 aprovados |
| Integração memória | 12 aprovados |
| Integração documentos: PostgreSQL/pgvector, filesystem e HTTP/JWT | 23 aprovados |
| E2E geral | 2 aprovados |
| Python, incluindo parsers e orçamento PostgreSQL opt-in | 71 aprovados, 1 ignorado |

**330 aprovados, zero reprovados, 1 ignorado.** O teste ignorado é o checkpoint PostgreSQL opcional anterior. A consulta de ferramenta do chat desta fase foi confirmada por logs estruturados reais. TypeScript, build, Prisma validate/status e lint dos arquivos novos/modificados desta etapa são executados; o lint global mantém as pendências antigas já registradas.

```powershell
pnpm.cmd --filter @lifeflow/api test --runInBand
pnpm.cmd --filter @lifeflow/api test:integration:gmail
pnpm.cmd --filter @lifeflow/api test:integration:memory
pnpm.cmd --filter @lifeflow/api test:integration:documents
pnpm.cmd --filter @lifeflow/api test:e2e
# Em apps/ai-service:
$env:RUN_GEMINI_BUDGET_DB='1'
.\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider
```

A integração usa schema e diretório temporários próprios, sem tocar em documentos pessoais. Cobre spoofing, limites, concorrência, isolamento, troca de versões, stale responses, exclusão, integridade de arquivo, purge com falha/recuperação, retries, cache e grounding. Os parsers reais são testados em Python, incluindo casos hostis.

## Avaliação real e resultados

- [Conjunto controlado reproduzível](../ml/evaluation/document_corpus.py): quatro documentos artificiais, nos quatro formatos, sem dados privados. Inclui um trecho adversarial, tratado como fonte e sem ferramentas de execução no agente especializado.
- [Resultados Gemini reais](../ml/evaluation/document_live_results.json): upload HTTP, extração real, seis chunks indexados em uma chamada de embeddings, duas consultas híbridas, RAG, análise, comparação, chat e exclusão. Foram oito chamadas Gemini; o contador do dia passou de 11 para **19/20**.
- [Execução real de ferramenta no chat](../ml/evaluation/document_chat_execution.json): `document_read: success`, resposta concluída com citação. O verificador inicial herdou a DSN Prisma `?schema=`, incompatível com psycopg. A falha e o diagnóstico foram preservados; a confirmação independente usou logs reais, sem nova chamada ao modelo. O executor agora isola a configuração de banco do processo Python.
- [Worker automático real](../ml/evaluation/document_worker_results.json): upload, extração e limpeza por timer do processo da API; **zero chamadas Gemini**, conta/arquivo de teste removidos.

| Métrica, média das duas consultas | Textual | Híbrida |
| --- | ---: | ---: |
| Recall@3 por documento | 1,0 | 1,0 |
| Precision@3, denominador fixo 3 | 0,5 | 0,5 |
| MRR | 1,0 | 1,0 |
| Latência média observada | 27 ms | 391 ms |

São apenas quatro documentos e duas consultas fáceis, com nomes de projetos. Não estimam qualidade de produção nem demonstram ganho da busca híbrida. Não houve reranking ou treinamento. A resposta de prazo coincidiu com a fonte; a análise identificou data e obrigação; a comparação retornou os dois valores com fontes de ambos os documentos. Evidências foram verificadas como literais. A resposta RAG medida levou 1.370 ms e usou 714 tokens de entrada e 151 de saída; o embedding da pergunta foi reaproveitado. O custo monetário não foi calculado; chamadas e tokens reais estão registrados.

Para reproduzir, compile e execute em `apps/api`:

```powershell
node dist/scripts/documents-live-homologation.js
```

O roteiro exige no mínimo oito chamadas restantes no contador local antes de começar, usa conta temporária, limpa somente seus próprios dados e não repete chamadas automaticamente. Não o execute novamente com a cota atual de 19/20. Para verificar o worker sem Gemini: `node dist/scripts/documents-worker-smoke.js`, com o worker da API habilitado.

## Arquivos e decisões

- `apps/api/src/documents/*`: armazenamento, validação, persistência, worker, busca, cliente de IA, controllers, ferramentas e testes.
- `20261128020000_documents`: migração aditiva e cliente Prisma gerado; total de 20 migrações aplicadas.
- `apps/ai-service/app/services/document_extract_worker.py`: parsers offline isolados.
- `apps/ai-service/app/agents/document_agent.py`, `document_tools.py` e `app/api/documents.py`: agente, schemas, endpoints e ferramentas de leitura.
- Registros em `app.module.ts`, FastAPI/main, políticas e declarações LangGraph existentes.
- Roteiros em `apps/api/scripts`, `apps/ai-service/scripts` e resultados em `ml/evaluation`.
- `multer`/tipos no projeto Node; `pypdf` e `defusedxml` na virtualenv. Dependências de checkpoint/psycopg já utilizadas foram declaradas em requirements para reprodução; `requirements-dev.txt` separa os testes.

Armazenamento é local, com quotas por usuário; não há storage distribuído, OCR ou teste de carga. A extração generativa é limitada aos trechos declarados. Não houve frontend, contratação, billing, deploy, reset, sobrescrita de `.env`, commit, push ou envio de e-mails. A próxima fase é a **6 — tarefas, produtividade e rotinas**, ainda não iniciada.

Fontes técnicas: [upload NestJS](https://docs.nestjs.com/techniques/file-upload), [extração PDF e limites](https://pypdf.readthedocs.io/en/stable/user/extract-text.html).
