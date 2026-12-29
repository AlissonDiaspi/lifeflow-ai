# LifeFlow AI

Assistente pessoal para organizar tarefas, e-mails, compromissos e documentos em um só lugar.

Um e-mail com prazo pode virar uma tarefa. Quando você pede **“Planeje meu dia”**, o LifeFlow consulta as tarefas abertas, verifica a disponibilidade dos calendários selecionados e mostra os prazos identificados nas mensagens. Você revisa a sugestão antes de decidir o que entra na agenda.

![Página inicial do LifeFlow AI em um navegador de desktop](docs/assets/phase12-landing-desktop.png)

[Versão para celular](docs/assets/phase12-landing-mobile.png) · [Guia da interface](docs/FRONTEND.md) · [Arquitetura do assistente](docs/ASSISTANT.md)

## O que dá para fazer

| Área | Recursos |
| --- | --- |
| Gmail | Sincronizar as 20 mensagens mais recentes da caixa de entrada, pesquisar o histórico local, acompanhar pendências e revisar rascunhos antes do envio. |
| Tarefas e rotinas | Organizar tarefas em lista ou quadro, criar subtarefas, definir prioridades, prazos e recorrências. |
| Google Calendar | Consultar compromissos, identificar conflitos e revisar propostas de criação, edição ou exclusão de eventos. |
| Documentos e memórias | Pesquisar trechos de arquivos, consultar versões e registrar preferências pessoais. |
| Automações | Definir regras, acompanhar execuções e revisar ações que exigem aprovação. |

## Como o assistente funciona

**Modo local.** Um classificador por similaridade de palavras identifica o pedido em português. O planejador combina as fontes disponíveis com o fuso horário e as preferências de trabalho. Se o calendário estiver indisponível, o plano informa essa limitação. As consultas locais são temporárias e não oferecem conversa generativa livre.

Experimente no chat:

- **Planeje meu dia de amanhã**
- **O que exige minha atenção nos e-mails?**
- **Quais são minhas próximas tarefas?**
- **Busque nos documentos sobre viagem**

**IA generativa.** O serviço em Python integra Gemini e LangGraph para recursos como respostas com contexto e busca semântica. O inicializador local usa o perfil gratuito, bloqueia o envio de conteúdo privado ao Gemini e mantém o limite de até 20 chamadas diárias por projeto. A busca textual e o planejamento local continuam disponíveis.

## Arquitetura

| Componente | Responsabilidade |
| --- | --- |
| [Web](apps/web) · Next.js, React, TypeScript | Interface responsiva, sessão, navegação e comunicação com a API. |
| [API](apps/api) · NestJS, Prisma | Autenticação, regras de negócio, integrações Google, aprovações e processamento em segundo plano. |
| [Serviço de IA](apps/ai-service) · FastAPI, LangGraph | Orquestração de agentes, recuperação de contexto e controle de uso dos modelos. |
| [Banco de dados](apps/api/prisma/schema.prisma) · PostgreSQL, pgvector | Dados da aplicação, histórico de sincronização e vetores de busca. |
| [Avaliação](ml/evaluation) | Experimentos, métricas e verificações dos módulos. |

## Execução local no Windows

Os comandos abaixo usam PowerShell na raiz do repositório. Você precisa de **Node.js 24 ou superior**, **pnpm 12.14.0**, **Python 3.12** e **Docker com Compose**.

### 1. Instale as dependências

```powershell
pnpm.cmd install --ignore-scripts
py -3.12 -m venv apps/ai-service/.venv
.\apps\ai-service\.venv\Scripts\python.exe -m pip install -r apps/ai-service/requirements-dev.txt
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

### 2. Configure o ambiente

Na raiz, edite o arquivo `.env` criado a partir de [`.env.example`](.env.example). Use `POSTGRES_DB=lifeflow_db`, `POSTGRES_USER=lifeflow`, `POSTGRES_PORT=15432` e defina uma senha própria em `POSTGRES_PASSWORD`.

Crie os dois arquivos abaixo se ainda não existirem. Substitua os valores entre `< >`. Use a mesma URL do banco nos dois serviços e codifique os caracteres reservados da senha na URL.

**`apps/api/.env`**

```dotenv
NODE_ENV=development
PORT=3001
DATABASE_URL=postgresql://lifeflow:<senha>@127.0.0.1:15432/lifeflow_db
AI_SERVICE_URL=http://127.0.0.1:18000
AI_SERVICE_INTERNAL_API_KEY=<chave-interna>
JWT_ACCESS_SECRET=<segredo-jwt>
REFRESH_TOKEN_DAYS=7
GMAIL_TOKEN_ENCRYPTION_KEY=<chave-hexadecimal-de-64-caracteres>
GOOGLE_CLIENT_ID=<id-do-cliente-oauth>
GOOGLE_CLIENT_SECRET=<segredo-do-cliente-oauth>
GOOGLE_REDIRECT_URI=http://127.0.0.1:3001/api/integrations/gmail/callback
```

**`apps/ai-service/.env`**

```dotenv
DATABASE_URL=postgresql://lifeflow:<senha>@127.0.0.1:15432/lifeflow_db
INTERNAL_API_KEY=<mesma-chave-interna-da-api>
GEMINI_API_KEY=<chave-do-gemini>
GEMINI_DATA_HANDLING=unpaid
GEMINI_DAILY_REQUEST_LIMIT=20
```

Para gerar a chave interna, o segredo JWT e a chave de criptografia do Gmail, execute o comando abaixo três vezes e use um valor diferente para cada finalidade.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Para usar Gmail e Calendar, habilite as duas APIs no seu projeto do Google Cloud e cadastre a URL de retorno acima no cliente OAuth do tipo aplicativo da Web. A autorização de cada integração é feita dentro do LifeFlow. O serviço de IA também exige que a variável `GEMINI_API_KEY` esteja definida na inicialização.

Mantenha credenciais, arquivos `.env`, backups e dados pessoais fora do Git. O frontend recebe a configuração local pelo inicializador. As opções adicionais estão em [apps/web/.env.example](apps/web/.env.example).

### 3. Prepare o banco e inicie a aplicação

```powershell
docker compose up -d postgres
docker compose ps
```

Aguarde o PostgreSQL ficar pronto. Depois, execute:

```powershell
pnpm.cmd --filter @lifeflow/api exec prisma generate
pnpm.cmd --filter @lifeflow/api exec prisma migrate deploy
pnpm.cmd --filter @lifeflow/api build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/phase12-services.ps1 -Action start
```

Abra [LifeFlow AI](http://127.0.0.1:3000), crie sua conta e acesse **Integrações**. Depois de conectar o Gmail, clique em **Sincronizar** na caixa de entrada. Para planejar o dia, selecione os calendários que deseja consultar e defina seus horários de trabalho nas configurações.

O botão **Sincronizar** busca as mensagens recentes diretamente. Para processar também as filas de importação histórica, produtividade, calendário e automações, acrescente `-Workers` ao comando de inicialização. Se os serviços já estiverem ativos, pare-os antes de reiniciar.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/phase12-services.ps1 -Action status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/phase12-services.ps1 -Action stop
```

O PostgreSQL continua no Docker. Para interrompê-lo sem remover o volume, use `docker compose stop postgres`.

## Testes

```powershell
pnpm.cmd --filter @lifeflow/web typecheck
pnpm.cmd --filter @lifeflow/web test
pnpm.cmd --filter @lifeflow/api test --runInBand
Push-Location apps/ai-service
.\.venv\Scripts\python.exe -m pytest
Pop-Location
```

Consulte o [guia do frontend](docs/FRONTEND.md) para os testes de navegador com contas de teste e o [relatório de avaliação](docs/ML_EVALUATION.md) para os experimentos de aprendizado de máquina.

## Documentação

- [Sincronização do Gmail](docs/GMAIL_SYNC.md) e [caixa de entrada](docs/GMAIL_SMART_INBOX.md)
- [Tarefas](docs/TASKS.md), [calendário](docs/CALENDAR.md) e [automações](docs/AUTOMATIONS.md)
- [Documentos](docs/DOCUMENTS.md) e [memórias](docs/MEMORY.md)
- [Segurança e operação](docs/SECURITY_OPERATIONS.md)
