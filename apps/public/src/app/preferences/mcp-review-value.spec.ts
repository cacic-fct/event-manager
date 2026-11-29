import { describe, expect, it } from 'vitest';
import { reviewValue } from './mcp-review-value';

describe('personal MCP review values', () => {
  it('presents booleans, numbers, missing fields and nested records without losing false or zero', () => {
    expect(reviewValue({ enabled: false, input: { score: 0, notes: null } })).toBe(
      'Ativo: Não\nDados da solicitação\n  Pontuação: 0\n  Observações: Sem valor',
    );
  });

  it('hides protected values nested inside lists', () => {
    const text = reviewValue([{ token: 'private-value', feedPath: '/private-calendar' }]);
    expect(text).toContain('conteúdo protegido');
    expect(text).not.toContain('private');
  });
});
