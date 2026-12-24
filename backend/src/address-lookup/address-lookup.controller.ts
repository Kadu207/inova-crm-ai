import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '../generated/prisma/client';
import { CurrentUser } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { AddressLookupService } from './address-lookup.service';

const COMMERCIAL = [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES] as const;

/**
 * BuscaCEP para preencher endereço do cliente em proposta/OS.
 * Só diretor/gestor/comercial; técnico e leitura são barrados no guard e
 * de novo no serviço. A tela chama esta rota — nunca o provedor direto.
 */
@ApiTags('address-lookup')
@ApiBearerAuth()
@Controller('address-lookup')
export class AddressLookupController {
  constructor(private readonly addressLookupService: AddressLookupService) {}

  @Get('cep/:cep')
  @Roles(...COMMERCIAL)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  lookupCep(@CurrentUser() user: JwtPayload, @Param('cep') cep: string) {
    return this.addressLookupService.lookupCep(user, cep);
  }
}
