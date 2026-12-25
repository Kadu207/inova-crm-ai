import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { OperationAuditInterceptor } from './operation-audit.interceptor';

@Module({
  controllers: [AuditController],
  providers: [
    AuditService,
    // Spec 051: captura automática de toda escrita autenticada (CRM/slatec).
    { provide: APP_INTERCEPTOR, useClass: OperationAuditInterceptor },
  ],
  exports: [AuditService],
})
export class AuditModule {}
