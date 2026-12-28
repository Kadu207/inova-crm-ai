import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload } from '../common/constants';
import { AiAgentsService, RunInput } from './ai-agents.service';

const AGENT_ROLES = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SALES,
] as const;

@ApiTags('ai-agents')
@ApiBearerAuth()
@Controller('ai/agents')
export class AiAgentsController {
  constructor(private readonly agents: AiAgentsService) {}

  @Get()
  @Roles(...AGENT_ROLES)
  @ApiOperation({ summary: 'Catálogo de agentes conforme o papel (Spec 039)' })
  catalog(@CurrentUser() user: JwtPayload) {
    return this.agents.catalog(user.role);
  }

  @Get('runs')
  @Roles(...AGENT_ROLES)
  @ApiOperation({ summary: 'Fila de sugestões dos agentes do tenant' })
  listRuns(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.agents.listRuns(tenantId, user.role);
  }

  @Post(':agentId/run')
  @Roles(...AGENT_ROLES)
  @ApiOperation({
    summary: 'Executar agente: gera sugestão pendente de aprovação humana',
  })
  async run(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('agentId') agentId: string,
    @Body() body: RunInput,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.agents.runIdempotent(
        tenantId,
        user.role,
        user.sub,
        agentId,
        body ?? { context: '' },
        {
          actorId: user.sub,
          idempotencyKey,
        },
      ),
    );
  }

  @Post('runs/:id/approve')
  @Roles(...AGENT_ROLES)
  @ApiOperation({
    summary: 'Aprovar sugestão para execução humana (não executa ação externa)',
  })
  approve(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.agents.decide(tenantId, user.role, user.sub, id, 'approve');
  }

  @Post('runs/:id/reject')
  @Roles(...AGENT_ROLES)
  @ApiOperation({ summary: 'Recusar sugestão do agente' })
  reject(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.agents.decide(tenantId, user.role, user.sub, id, 'reject');
  }
}
