import { Global, Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

/** Spec 061 fatia 2b: ledger de notificação disponível p/ todos os módulos. */
@Global()
@Module({
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
