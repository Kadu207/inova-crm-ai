import { Module } from '@nestjs/common';
import { FinanceAccountsController } from './finance-accounts.controller';
import { FinanceAccountsService } from './finance-accounts.service';
import { FinanceChartAccountsController } from './finance-chart-accounts.controller';
import { FinanceChartAccountsService } from './finance-chart-accounts.service';
import { FinanceCostCentersController } from './finance-cost-centers.controller';
import { FinanceCostCentersService } from './finance-cost-centers.service';
import { FinanceEntriesController } from './finance-entries.controller';
import { FinanceEntriesService } from './finance-entries.service';
import { FinancePermissionsController } from './finance-permissions.controller';
import { FinancePermissionsService } from './permissions/finance-permissions.service';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { FinanceCardFeeRulesController } from './finance-card-fee-rules.controller';
import { FinanceCardFeeRulesService } from './finance-card-fee-rules.service';
import { FinanceSettlementsController } from './finance-settlements.controller';
import { FinanceSettlementsService } from './finance-settlements.service';

/**
 * Spec 071 fatia 2 — financeiro de gestão: contas/caixas, plano de contas,
 * centros de custo, lançamentos a pagar/receber e permissões financeiras
 * granulares. PrismaService e IdempotencyService são globais; nada a importar.
 */
@Module({
  controllers: [
    FinanceAccountsController,
    FinanceChartAccountsController,
    FinanceCostCentersController,
    FinanceEntriesController,
    FinancePermissionsController,
    FinanceCardFeeRulesController,
    FinanceSettlementsController,
  ],
  providers: [
    FinanceAccountsService,
    FinanceChartAccountsService,
    FinanceCostCentersService,
    FinanceEntriesService,
    FinancePermissionsService,
    FinancePermissionGuard,
    FinanceCardFeeRulesService,
    FinanceSettlementsService,
  ],
  exports: [FinancePermissionsService, FinancePermissionGuard],
})
export class FinanceManagementModule {}
