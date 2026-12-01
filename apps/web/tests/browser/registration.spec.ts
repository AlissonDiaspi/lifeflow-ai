import { test, expect } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
test('cadastro real, onboarding e exclusão reautenticada somente da conta sintética', async ({
  page,
}, info) => {
  const manifest = resolve('../../.data/phase12-fixture.json');
  const email = `phase12.${info.project.name}.${randomUUID()}@example.test`;
  const password = 'BrowserFixtureA1' + randomBytes(16).toString('hex');
  const fixture = JSON.parse(await readFile(manifest, 'utf8')) as {
    actors: {
      id: string;
      email: string;
      password: string;
      name: string;
      accountId: string;
      messageId: string;
      conversationId: string;
    }[];
  };
  const actor = {
    id: '',
    email,
    password,
    name: 'Carla Teste',
    accountId: '',
    messageId: '',
    conversationId: '',
  };
  fixture.actors.push(actor);
  await writeFile(manifest, JSON.stringify(fixture), { mode: 0o600 });
  await page.goto('/cadastro');
  await page.getByLabel('Como podemos chamar você?').fill('Carla Teste');
  await page.getByLabel('E-mail', { exact: true }).fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  const registered = page.waitForResponse(
    (r) => r.url().endsWith('/api/auth/register') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Criar minha conta', exact: true }).click();
  const response = await registered;
  expect(response.status()).toBe(201);
  await expect(page).toHaveURL(/\/app\/onboarding$/);
  await expect(page.getByRole('heading', { name: 'Bem-vindo, Carla.' })).toBeVisible();
  // Navigation may discard the unread registration response body; use the real authenticated session.
  const session = await page.request.get('/api/auth/session');
  expect(session.status()).toBe(200);
  actor.id = ((await session.json()) as { user: { id: string } }).user.id;
  await writeFile(manifest, JSON.stringify(fixture), { mode: 0o600 });
  await page.goto('/app/privacidade');
  await page.getByRole('button', { name: 'Solicitar exclusão', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('button', { name: 'Excluir minha conta e dados', exact: true }),
  ).toBeDisabled();
  await dialog.getByLabel('Sua senha atual').fill(password);
  await dialog.getByLabel('Digite EXCLUIR MINHA CONTA').fill('EXCLUIR MINHA CONTA');
  await dialog.getByRole('button', { name: 'Excluir minha conta e dados', exact: true }).click();
  await expect(page).toHaveURL(/\/conta-excluida$/);
  await expect(page.getByRole('heading', { name: 'Exclusão solicitada.' })).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.filter((c) => c.name.startsWith('lifeflow_'))).toHaveLength(0);
});
