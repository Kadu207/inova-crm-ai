import { IsEmail, IsEnum, IsNotEmpty, IsObject, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ClientType } from '../../generated/prisma/client';

/**
 * Identidade de cliente PF/PJ (Spec 076 Fatia 0). O formato (CPF/CNPJ por
 * tipo, telefone/WhatsApp com DDD, handle do Instagram) é validado no service
 * via `normalizeContactIdentity` — aqui só os tipos básicos. `null` limpa.
 */
class ContactIdentityDto {
  @ApiPropertyOptional({ enum: ClientType, description: 'PF ou PJ', nullable: true })
  @IsOptional()
  @IsEnum(ClientType)
  personType?: ClientType | null;

  @ApiPropertyOptional({ description: 'CPF (PF) ou CNPJ (PJ)', nullable: true })
  @IsOptional()
  @IsString()
  document?: string | null;

  @ApiPropertyOptional({ description: 'Handle do Instagram (sem @)', nullable: true })
  @IsOptional()
  @IsString()
  instagram?: string | null;

  @ApiPropertyOptional({ description: 'Telefone secundário com DDD', nullable: true })
  @IsOptional()
  @IsString()
  phoneSecondary?: string | null;

  @ApiPropertyOptional({ description: 'WhatsApp celular com DDD + 9', nullable: true })
  @IsOptional()
  @IsString()
  whatsapp?: string | null;
}

export class CreateContactDto extends ContactIdentityDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  companyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  customFields?: Record<string, unknown>;
}

export class UpdateContactDto extends ContactIdentityDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  customFields?: Record<string, unknown>;
}
