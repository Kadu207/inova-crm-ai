import { Module } from '@nestjs/common';
import {
  PublicServiceOrdersController,
  ServiceOrdersController,
} from './service-orders.controller';
import { ServiceOrdersService } from './service-orders.service';

@Module({
  controllers: [ServiceOrdersController, PublicServiceOrdersController],
  providers: [ServiceOrdersService],
  exports: [ServiceOrdersService],
})
export class ServiceOrdersModule {}
