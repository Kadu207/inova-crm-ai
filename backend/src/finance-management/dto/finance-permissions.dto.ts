import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { FinancePermission } from '../../generated/prisma/client';

export class FinancePermissionOverrideDto {
  @ApiProperty({ enum: FinancePermission })
  @IsEnum(FinancePermission)
  permission!: FinancePermission;

  @ApiProperty()
  @IsBoolean()
  allowed!: boolean;
}

export class SetFinancePermissionsDto {
  @ApiProperty({
    type: [FinancePermissionOverrideDto],
    description: 'Conjunto absoluto de overrides; vazio volta tudo ao default do papel.',
  })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FinancePermissionOverrideDto)
  permissions!: FinancePermissionOverrideDto[];
}
