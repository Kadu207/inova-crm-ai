import { Global, Module } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service';

/** Spec 061 fatia 1: núcleo de idempotência disponível p/ todos os módulos. */
@Global()
@Module({
  providers: [IdempotencyService],
  exports: [IdempotencyService],
})
export class IdempotencyModule {}
