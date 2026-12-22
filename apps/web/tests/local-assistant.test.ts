import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intent, targetDay, askLocal } from '../src/lib/local-assistant';

test('pedidos locais em português', () => {
  assert.equal(intent('Planeje meu dia!'), 'plan');
  assert.equal(intent('Organize meu dia de amanhã'), 'plan');
  assert.equal(intent('O que exige minha atenção nos e-mails?'), 'mail');
  assert.equal(intent('Quais são minhas próximas tarefas?'), 'tasks');
  assert.equal(intent('Busque nos documentos sobre viagem'), 'documents');
  assert.equal(intent('Memórias "viagem"'), 'memories');
  assert.equal(intent('Documentos "planeje meu dia"'), 'documents');
  assert.equal(intent('Planeje meu dia com tarefas e e-mails'), 'plan');
  assert.equal(intent('oi'), undefined);
});
test('e-mails priorizam respostas e usam somente a conta ativa e a listagem local', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('gmail/accounts'))
      return Response.json([
        { id: 'a', isActive: false },
        { id: 'b', isActive: true },
      ]);
    assert.equal(url, '/api/backend/integrations/gmail/accounts/b/local/messages?limit=20');
    return Response.json({
      items: [
        { id: '1', subject: 'Novidades' },
        { id: '2', subject: 'Convite', requiresReply: true },
      ],
    });
  });
  const answer = await askLocal('Meus e-mails recentes');
  assert.equal(answer.links?.[0].href, '/app/emails?conta=b&mensagem=2');
});
test('buscas usam texto local e não encaminham a pergunta inteira', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(url, /^\/api\/backend\/(documents|memories)\/search$/);
    assert.deepEqual(JSON.parse(String(init.body)), { query: 'viagem', mode: 'text' });
    return Response.json([{ content: 'roteiro' }]);
  });
  for (const source of ['documentos', 'memórias']) {
    const answer = await askLocal(source + ' "viagem"');
    assert.deepEqual(answer.lines, ['roteiro']);
  }
});
test('planejamento usa a data local mesmo na virada de ano', () => {
  const now = new Date('2027-01-01T01:00:00Z');
  assert.equal(targetDay('hoje', 'America/Bahia', now), '2026-12-31');
  assert.equal(targetDay('amanhã', 'America/Bahia', now), '2027-01-01');
});
test('planejamento local preserva o plano com calendário e Gmail indisponíveis', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('tasks/settings')) return Response.json({ timezone: 'America/Bahia' });
    if (url.endsWith('gmail/accounts')) return new Response(null, { status: 503 });
    assert.equal(url, '/api/backend/assistant/plan');
    return Response.json({
      plan: { days: [{ slots: [{ title: 'Estudar' }] }] },
      emailDeadlines: [],
      sources: { calendar: { errorCode: 'CALENDAR_RECONNECT_REQUIRED' } },
    });
  });
  const answer = await askLocal('Planeje meu dia');
  assert.match(answer.lines!.join(' '), /Estudar.*Reconecte.*falhou/);
});
