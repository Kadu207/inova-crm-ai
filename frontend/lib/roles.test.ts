import { describe, expect, it } from 'vitest';
import { ROLE_LABELS } from './roles';

describe('role labels (presentation only)', () => {
  it('labels SUPPORT as atendimento/técnico', () => {
    expect(ROLE_LABELS.SUPPORT).toBe('Atendimento / técnico');
  });
});
