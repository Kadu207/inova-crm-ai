import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Response } from 'express';
import type { IdempotentResult } from './idempotency.service';

/** Header `Idempotency-Key` da tentativa (spec 061). */
export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<{ headers: Record<string, unknown> }>();
    const raw = request.headers['idempotency-key'];
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  },
);

/** Desembrulha o resultado e marca replay no header (spec 061). */
export function unwrapIdempotent<T>(response: Response, outcome: IdempotentResult<T>): T {
  if (outcome.replayed) {
    response.setHeader('Idempotency-Replayed', 'true');
  }
  return outcome.result;
}
