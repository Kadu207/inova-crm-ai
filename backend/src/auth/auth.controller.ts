import { Controller, Post, Body, Get, UnauthorizedException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, JwtPayload, Roles } from '../common/constants';
import { UserRole } from '../generated/prisma/client';
import { CurrentUser } from '../common/decorators/tenant.decorator';
import { AuthService } from './auth.service';
import {
  AuthProfileDto,
  AuthResponseDto,
  ChangePasswordDto,
  LoginDto,
  LogoutDto,
  RefreshDto,
  RegisterDto,
} from './dto/auth.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @ApiOperation({ summary: 'Register new tenant and admin user' })
  register(@Body() dto: RegisterDto): Promise<AuthResponseDto> {
    return this.authService.register(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @ApiOperation({ summary: 'Login with email, password and tenant slug' })
  login(@Body() dto: LoginDto): Promise<AuthResponseDto> {
    return this.authService.login(dto);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('refresh')
  @ApiOperation({
    summary: 'Rotate refresh token and issue a short-lived access token',
  })
  refresh(@Body() dto: RefreshDto): Promise<AuthResponseDto> {
    return this.authService.refresh(dto);
  }

  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.SALES,
    UserRole.SUPPORT,
    UserRole.VIEWER,
  )
  @Post('logout')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke refresh token (or every session when omitted)',
  })
  logout(@CurrentUser() user: JwtPayload, @Body() dto: LogoutDto) {
    return this.authService.logout(user, dto.refreshToken);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.SALES,
    UserRole.SUPPORT,
    UserRole.VIEWER,
  )
  @Post('change-password')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change own password and revoke other sessions' })
  changePassword(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ChangePasswordDto,
  ): Promise<AuthResponseDto> {
    return this.authService.changePassword(user, dto);
  }

  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.SALES,
    UserRole.SUPPORT,
    UserRole.VIEWER,
  )
  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current authenticated user + tenant' })
  async me(@CurrentUser() user: JwtPayload): Promise<AuthProfileDto> {
    if (!user.tenantId) throw new UnauthorizedException('Tenant context required');
    const profile = await this.authService.me(user.sub, user.tenantId);
    if (!profile) throw new UnauthorizedException('User not found');
    return profile;
  }
}
