import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  Res,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { ContactsService } from './contacts.service';
import { CreateContactDto, UpdateContactDto } from './dto/contact.dto';
import { ContactSearchQueryDto } from './dto/contact-search.dto';
import { SEARCH_ROUTE_ROLES } from './contact-search-access';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { resolveActorId } from '../common/audit-fields';
import { ListQueryInput } from '../common/list-query';
import { AdvancedSearchDto } from '../common/dto/advanced-search.dto';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { presentContact } from './contact-presenter';
import type { Response } from 'express';

@ApiTags('contacts')
@ApiBearerAuth()
@Controller('contacts')
@Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
export class ContactsController {
  constructor(private readonly contactsService: ContactsService) {}

  @Get()
  findAll(
    @TenantId() tenantId: string,
    @Query() query: ListQueryInput,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.contactsService.findAll(tenantId, query, user);
  }

  @Post('search')
  @ApiOperation({ summary: 'Advanced filter search (AND/OR + custom fields)' })
  search(
    @TenantId() tenantId: string,
    @Body() body: AdvancedSearchDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.contactsService.search(tenantId, body, user);
  }

  // Spec 076 Fatia 1 — Busca Global. Declarada ANTES de @Get(':id') para não
  // cair na rota de parâmetro. Gate de papel (SUPER_ADMIN fura o guard; VIEWER
  // negado); o teto por `context` é aplicado no service (403 genérico).
  @Get('search')
  @Roles(...SEARCH_ROUTE_ROLES)
  @ApiOperation({ summary: 'Busca global de clientes com autocomplete (Spec 076)' })
  searchGlobal(
    @TenantId() tenantId: string,
    @Query() query: ContactSearchQueryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.contactsService.searchGlobal(tenantId, query, user);
  }

  @Get(':id/leads')
  listLeads(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.contactsService.listLeads(tenantId, id);
  }

  @Get(':id/opportunities')
  listOpportunities(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.contactsService.listOpportunities(tenantId, id);
  }

  @Get(':id/conversations')
  listConversations(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.contactsService.listConversations(tenantId, id);
  }

  @Get(':id')
  findOne(@TenantId() tenantId: string, @Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.contactsService.findOne(tenantId, id, user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreateContactDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const created = unwrapIdempotent(
      response,
      await this.contactsService.createIdempotent(tenantId, dto, resolveActorId(user?.sub), {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
    return presentContact(created, user);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  update(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: UpdateContactDto,
  ) {
    return this.contactsService.update(tenantId, id, dto, resolveActorId(user?.sub), user);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete contact' })
  remove(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.contactsService.remove(tenantId, id);
  }
}
