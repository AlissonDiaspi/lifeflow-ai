import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
type Actor = {
  id: string;
  email: string;
  password: string;
  name: string;
  accountId: string;
  messageId: string;
  conversationId: string;
};
let context: BrowserContext, page: Page, actor: Actor;
const errors: string[] = [];
const runKey = Date.now().toString(36);
test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ browser }, info) => {
  const fixture = JSON.parse(
    await readFile(resolve('../../.data/phase12-fixture.json'), 'utf8'),
  ) as { actors: Actor[] };
  actor = fixture.actors.find((a) => a.email.startsWith(`phase12.${info.project.name}.`))!;
  expect(actor).toBeTruthy();
  const use = info.project.use;
  context = await browser.newContext({
    baseURL: 'http://127.0.0.1:3000',
    viewport: use.viewport,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    userAgent: use.userAgent,
  });
  page = await context.newPage();
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error('Synthetic browser runtime:', e.message);
  });
  // Test safety tripwire: no approved send, provider mutation, AI generation or destructive real-account request.
  await page.route('**/api/backend/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.postDataJSON?.bind(request);
    if (
      request.method() === 'POST' &&
      (/\/(generate|processing|ask|index|analyze|sync|bootstrap|reconcile)$/.test(path) ||
        path.endsWith('/messages/stream'))
    ) {
      await route.abort();
      throw new Error('Unexpected provider-capable request in zero-provider E2E');
    }
    if (path.endsWith('/decision') && body()?.approved === true) {
      await route.abort();
      throw new Error('Real sends and approved external actions are forbidden in this test');
    }
    await route.continue();
  });
  await page.goto('/login');
  await page.getByLabel('E-mail', { exact: true }).fill(actor.email);
  await page.getByLabel('Senha', { exact: true }).fill(actor.password);
  await page.getByRole('button', { name: 'Entrar no meu espaço' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(
    page.getByRole('heading', { name: new RegExp(`Olá, ${actor.name.split(' ')[0]}`) }),
  ).toBeVisible();
});
test.afterAll(async () => {
  await context?.close();
});
async function navigate(path: string, title: RegExp | string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
}
async function accessibility() {
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(audit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual(
    [],
  );
}

test('dashboard real, cookies protegidos e layout responsivo', async ({}, info) => {
  await expect(page.getByText('Preparar meu primeiro planejamento', { exact: true })).toBeVisible();
  const cookies = (await context.cookies()).filter((c) => c.name.startsWith('lifeflow_'));
  expect(cookies).toHaveLength(2);
  expect(cookies.every((c) => c.httpOnly && c.sameSite === 'Lax')).toBe(true);
  expect(await page.evaluate(() => document.cookie.includes('lifeflow_'))).toBe(false);
  const previousRefresh = cookies.find((c) => c.name === 'lifeflow_refresh')!.value;
  await context.clearCookies({ name: 'lifeflow_access' });
  await page.reload();
  await expect(
    page.getByRole('heading', { name: new RegExp(`Olá, ${actor.name.split(' ')[0]}`) }),
  ).toBeVisible();
  const renewed = (await context.cookies()).find((c) => c.name === 'lifeflow_refresh');
  expect(renewed?.value).not.toBe(previousRefresh);
  expect(renewed?.httpOnly).toBe(true);
  const storage = await page.evaluate(() => ({ ...localStorage }));
  expect(Object.keys(storage).filter((k) => /token|session|password/i.test(k))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await accessibility();
  await page.screenshot({
    path: resolve(`../../.data/phase12-dashboard-${info.project.name}.png`),
    fullPage: true,
  });
});
test('cria, altera e conclui tarefa pelo frontend', async () => {
  await navigate('/app/tarefas', 'Tarefas');
  await page.getByRole('button', { name: 'Nova tarefa', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog
    .getByLabel('O que precisa ser feito?')
    .fill(`Minha tarefa validada na interface ${runKey}`);
  await dialog
    .getByLabel('Descrição', { exact: true })
    .fill('Conteúdo de teste sintético, preservado apenas nesta conta.');
  await dialog.getByLabel('Prioridade', { exact: true }).selectOption('HIGH');
  await dialog.getByRole('button', { name: 'Criar tarefa', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole('button', { name: `Minha tarefa validada na interface ${runKey}`, exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', {
      name: `Editar Minha tarefa validada na interface ${runKey}`,
      exact: true,
    })
    .click();
  await page
    .getByRole('dialog')
    .getByLabel('O que precisa ser feito?')
    .fill(`Minha tarefa revisada na interface ${runKey}`);
  await page.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await page
    .getByRole('button', {
      name: `Concluir Minha tarefa revisada na interface ${runKey}`,
      exact: true,
    })
    .click();
  await expect(
    page.getByRole('button', {
      name: `Reabrir Minha tarefa revisada na interface ${runKey}`,
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Quadro', exact: true }).click();
  await expect(
    page
      .locator('.kanban-card')
      .filter({ hasText: `Minha tarefa revisada na interface ${runKey}` }),
  ).toBeVisible();
});
test('upload real, extração local, download e busca textual', async () => {
  await navigate('/app/documentos', 'Documentos');
  await page.getByLabel('Arquivo para upload', { exact: true }).setInputFiles({
    name: `roteiro-interface-${runKey}.txt`,
    mimeType: 'text/plain',
    buffer: Buffer.from('Synthetic local document farolmarca' + runKey + ' sample.', 'utf8'),
  });
  await expect(
    page.getByRole('button', { name: `roteiro-interface-${runKey}.txt`, exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: `roteiro-interface-${runKey}.txt`, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect
    .poll(
      async () => {
        await dialog.getByRole('button', { name: 'Atualizar', exact: true }).click();
        return await dialog.locator('.chunk').count();
      },
      { timeout: 20000, intervals: [3000, 5000] },
    )
    .toBeGreaterThan(0);
  await expect(dialog.locator('.chunk')).toContainText(`farolmarca${runKey}`);
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('link', { name: 'Baixar versão 1' }).click();
  expect((await downloadEvent).suggestedFilename()).toBe(`roteiro-interface-${runKey}.txt`);
  await dialog.getByRole('button', { name: 'Fechar janela' }).click();
  await page.getByRole('tab', { name: 'Buscar e consultar' }).click();
  await page.getByLabel('O que você quer encontrar?').fill(`farolmarca${runKey}`);
  await page.getByRole('button', { name: 'Buscar nos documentos', exact: true }).click();
  await expect(page.locator('.search-result')).toContainText(`farolmarca${runKey}`);
  await expect(page.getByRole('button', { name: 'Perguntar à IA', exact: true })).toBeDisabled();
});
test('memória com CRUD e rotina com recorrência reais', async () => {
  await navigate('/app/memorias', 'Memórias');
  await page.getByRole('button', { name: 'Nova memória', exact: true }).click();
  await page
    .getByLabel('O que vale a pena lembrar?')
    .fill(`Prefiro revisar meus planos com calma. ${runKey}`);
  await page.getByRole('button', { name: 'Guardar memória', exact: true }).click();
  await expect(
    page.getByText(`Prefiro revisar meus planos com calma. ${runKey}`, { exact: true }),
  ).toBeVisible();
  const memoryCard = page.locator('.memory-card').filter({ hasText: runKey });
  await memoryCard.getByRole('button', { name: 'Editar memória', exact: true }).click();
  await page
    .getByLabel('O que vale a pena lembrar?')
    .fill(`Prefiro revisar meus planos no fim da manhã. ${runKey}`);
  await page.getByRole('button', { name: 'Guardar memória', exact: true }).click();
  await expect(memoryCard).toContainText('no fim da manhã');
  await memoryCard.getByRole('button', { name: 'Excluir memória', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(memoryCard).not.toBeVisible();
  await navigate('/app/rotinas', 'Rotinas');
  await page.getByRole('button', { name: 'Nova rotina', exact: true }).click();
  await page.getByLabel('Nome da rotina').fill(`Ritual de revisão ${runKey}`);
  await page.getByLabel('Primeiro horário').fill('2026-12-02T09:00');
  await page.getByLabel('Passo 1', { exact: true }).fill('Revisar minhas prioridades');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('heading', { name: `Ritual de revisão ${runKey}` })).toBeVisible();
  await page.getByRole('switch', { name: `Ativar Ritual de revisão ${runKey}` }).click();
  await expect(
    page.getByRole('switch', { name: `Ativar Ritual de revisão ${runKey}` }),
  ).toHaveAttribute('aria-checked', 'false');
});
test('caixa local, conteúdo sem HTML e rascunho sem envio', async () => {
  await navigate(
    `/app/emails?mensagem=${actor.messageId}&conta=${actor.accountId}`,
    'Caixa de entrada',
  );
  await expect(
    page.getByRole('heading', { name: 'Revisão do planejamento', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.mail-body')).toContainText('<img src=x onerror=alert(1)>');
  expect(await page.locator('.mail-body img').count()).toBe(0);
  await page.getByRole('button', { name: 'Preparar resposta', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog
    .getByLabel('Mensagem', { exact: true })
    .fill(`Resposta sintética ${runKey}. Este e-mail permanecerá sem envio.`);
  expect(
    await dialog.locator('.modal-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await dialog.getByRole('button', { name: 'Salvar rascunho', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Revisar para aprovação', exact: true }),
  ).toBeEnabled();
  await dialog.getByRole('button', { name: 'Revisar para aprovação', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Revise o rascunho' });
  await expect(review).toContainText('Este e-mail permanecerá sem envio.');
  await review.getByRole('button', { name: 'Criar pedido de aprovação', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/aprovacoes$/);
  const card = page.locator('.approval-card').filter({ hasText: `Resposta sintética ${runKey}` });
  await card.getByRole('button', { name: 'Revisar envio', exact: true }).click();
  const consent = page.getByRole('dialog', { name: 'Autorizar envio deste e-mail?' });
  await expect(
    consent.getByRole('button', { name: 'Enviar este e-mail', exact: true }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(consent).not.toBeVisible();
  await card.getByRole('button', { name: 'Recusar', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Recusar ação', exact: true }).click();
  await expect(card).not.toBeVisible();
});
test('histórico do chat, bloqueio privado e temas acessíveis', async ({}, info) => {
  await navigate(`/app/chat?conversa=${actor.conversationId}`, 'Seu assistente');
  await expect(
    page.getByText('Esta é uma conversa de teste local.', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.chat-message.assistant .message-content')).toContainText(
    'organização com clareza',
  );
  expect(await page.locator('.message-content script').count()).toBe(0);
  await expect(page.getByRole('button', { name: 'Enviar mensagem ao assistente' })).toBeDisabled();
  await page.getByLabel('Mensagem para o assistente', {exact:true}).fill('Planeje meu dia');
  await page.getByRole('button', { name: 'Enviar mensagem ao assistente' }).click();
  await expect(page.getByRole('heading', {name:/Seu plano para/})).toBeVisible();
  await expect(page.getByText(/Nenhuma alteração foi aplicada/)).toBeVisible();
  await accessibility();
  await page.getByRole('button', { name: 'Alternar tema' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await accessibility();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await page.screenshot({
    path: resolve(`../../.data/phase12-chat-dark-${info.project.name}.png`),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Alternar tema' }).click();
});
test('configurações, calendário vazio, automações, navegação e privacidade', async () => {
  await navigate('/app/configuracoes', 'Configurações');
  await page.getByLabel('Capacidade diária (minutos)').fill('240');
  await page.getByRole('button', { name: 'Salvar preferências', exact: true }).click();
  await expect(page.getByLabel('Capacidade diária (minutos)')).toHaveValue('240');
  await navigate('/app/calendario', 'Calendário');
  await expect(page.getByText('Vamos dar espaço à sua agenda?', { exact: true })).toBeVisible();
  await navigate('/app/automacoes', 'Automações');
  await page.getByRole('button', { name: 'Nova automação', exact: true }).click();
  await page.getByLabel('Nome da automação').fill(`Revisão semanal ${runKey}`);
  await page.getByRole('button', { name: 'Criar regra', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: `Revisão semanal ${runKey}`, exact: true }),
  ).toBeVisible();
  await page.getByRole('switch', { name: `Ativar Revisão semanal ${runKey}` }).click();
  await expect(
    page.getByRole('switch', { name: `Ativar Revisão semanal ${runKey}` }),
  ).toHaveAttribute('aria-checked', 'false');
  await navigate('/app/notificacoes', 'Notificações');
  await expect(
    page.getByRole('heading', { name: 'Um pouco de silêncio também faz bem' }),
  ).toBeVisible();
  await navigate('/app/integracoes', 'Integrações');
  await expect(page.getByRole('heading', { name: 'Gmail', exact: true })).toBeVisible();
  await expect(page.getByText('Conteúdo privado bloqueado', { exact: true })).toBeVisible();
  await navigate('/app/privacidade', 'Privacidade e controle');
  await expect(page.getByText('Esta sessão', { exact: true })).toBeVisible();
  await accessibility();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Aonde vamos?' })).toBeVisible();
  await page.getByRole('dialog').getByLabel('Buscar', { exact: true }).fill('Tarefas');
  await page.getByRole('dialog').getByRole('button', { name: 'Tarefas', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/tarefas$/);
  expect(errors).toEqual([]);
});
