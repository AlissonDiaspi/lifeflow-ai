import { parseAnalysisResponse } from './gmail-analysis.contract';
import { parseEmbeddings } from './gmail-search.service';
describe('Gmail intelligence contracts', () => {
  const response = () => ({
    version: 'gmail-analysis-v1',
    model: 'synthetic',
    input_tokens: 100,
    output_tokens: 30,
    analysis: {
      category: 'WORK',
      priority: 'HIGH',
      summary: 'Resumo',
      intent: 'request',
      requires_action: true,
      requires_reply: true,
      action_description: 'Responder',
      deadline_at: '2026-11-28T20:00:00-03:00',
      confidence: 0.8,
      evidence: ['Trecho'],
      tasks: [{ title: 'Responder', evidence: 'Trecho' }],
      appointments: [],
    },
  });
  it('accepts the structured versioned contract', () => {
    expect(parseAnalysisResponse(response()).analysis.category).toBe('WORK');
  });
  it.each([
    (x: ReturnType<typeof response>) => {
      x.version = 'v0';
    },
    (x: ReturnType<typeof response>) => {
      x.analysis.category = 'INVENTED';
    },
    (x: ReturnType<typeof response>) => {
      x.analysis.confidence = NaN;
    },
    (x: ReturnType<typeof response>) => {
      x.input_tokens = -1;
    },
    (x: ReturnType<typeof response>) => {
      x.analysis.summary = '';
    },
    (x: ReturnType<typeof response>) => {
      x.analysis.deadline_at = '2026-11-28';
    },
  ])('rejects malformed analysis', (change) => {
    const x = response();
    change(x);
    expect(() => parseAnalysisResponse(x)).toThrow();
  });
  it.each([
    null,
    {},
    [],
    { model: 'x', vectors: [[NaN]] },
    { model: 'x', vectors: [Array(768).fill(0)] },
  ])('rejects invalid vectors', (value) => {
    expect(() => parseEmbeddings(value, 1)).toThrow();
  });
});
