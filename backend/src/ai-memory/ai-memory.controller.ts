import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AiMemoryService } from './ai-memory.service';
import {
  BackfillEmbeddingsDto,
  ContextAiMemoryQueryDto,
  ForgetAiMemoryDto,
  ListAiMemoryQueryDto,
  UpdateAiMemoryDto,
  UpsertAiMemoryDto,
} from './dto/ai-memory.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { UserRole } from '../generated/prisma/client';

@ApiTags('ai-memory')
@ApiBearerAuth()
@Controller('ai-memory')
export class AiMemoryController {
  constructor(private readonly service: AiMemoryService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Listar/buscar memórias (FTS por q)' })
  findAll(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ListAiMemoryQueryDto,
  ) {
    return this.service.findAll(tenantId, query, user.sub);
  }

  @Get('context')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Top-K de memória para contexto da IA' })
  context(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ContextAiMemoryQueryDto,
  ) {
    return this.service.context(tenantId, query, user.sub);
  }

  @Get('export')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'LGPD — exportar tudo sobre um titular' })
  export(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ForgetAiMemoryDto,
  ) {
    return this.service.exportSubject(tenantId, query.scope, query.subjectId, user.sub);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Criar/reforçar memória (idempotente por dedupeKey)' })
  upsert(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpsertAiMemoryDto,
  ) {
    return this.service.upsert(tenantId, dto, user.sub);
  }

  @Post('forget')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'LGPD — esquecer o dado de um titular' })
  forget(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: ForgetAiMemoryDto,
  ) {
    return this.service.forgetSubject(tenantId, dto, user.sub);
  }

  @Post('backfill-embeddings')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Reprocessa embeddings do acervo (memórias sem vetor); no-op se a porta estiver desligada. Re-execute até remaining=0.',
  })
  backfillEmbeddings(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: BackfillEmbeddingsDto,
  ) {
    return this.service.backfillEmbeddings(tenantId, { max: dto.max }, user.sub);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Detalhe de uma memória' })
  findOne(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.service.findOne(tenantId, id, user.sub);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Editar/arquivar memória' })
  update(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdateAiMemoryDto) {
    return this.service.update(tenantId, id, dto);
  }

  @Post(':id/reinforce')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Reforçar memória (occurrences++)' })
  reinforce(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.service.reinforce(tenantId, id, user.sub);
  }
}
