import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { resolve } from 'node:path';
test('landing, navegação e acessibilidade sem sessão', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Sua vida tem/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Começar a organizar' })).toHaveAttribute(
    'href',
    '/cadastro',
  );
  await expect(page.locator('body')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(audit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual(
    [],
  );
  await page.screenshot({
    path: resolve(`../../.data/phase12-landing-${info.project.name}.png`),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
test('login e cadastro com validação e labels', async ({ page }, info) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar no meu espaço' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await page.getByLabel('E-mail', { exact: true }).fill('exemplo@example.test');
  await page.getByLabel('Senha', { exact: true }).fill('TesteSemEnvio123');
  await page.getByRole('button', { name: 'Mostrar senha' }).click();
  await expect(page.getByLabel('Senha', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Ocultar senha' }).click();
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(audit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual(
    [],
  );
  await page.screenshot({
    path: resolve(`../../.data/phase12-login-${info.project.name}.png`),
    fullPage: true,
  });
  await page.getByRole('link', { name: 'Criar conta', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Abra espaço para você.' })).toBeVisible();
  await page.getByRole('button', { name: 'Criar minha conta' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
});
test('rotas privadas exigem sessão e BFF recusa rotas internas e origens externas', async ({
  page,
  request,
}) => {
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login$/);
  expect((await request.get('/api/backend/internal/assistant/context')).status()).toBe(404);
  expect((await request.get('/api/backend/tasks')).status()).toBe(401);
  expect(
    (
      await request.post('/api/auth/login', {
        headers: { Origin: 'https://untrusted.example' },
        data: { email: 'test@example.test', password: 'NothingSent123' },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post('/api/backend/tasks', {
        headers: { Origin: 'https://untrusted.example' },
        data: { title: 'Não executar' },
      })
    ).status(),
  ).toBe(403);
  expect((await request.get('/api/backend/integrations/gmail/connect')).status()).toBe(404);
});
