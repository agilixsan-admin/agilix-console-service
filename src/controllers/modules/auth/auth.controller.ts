import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse as SwaggerResponse,
  ApiBearerAuth,
  ApiBody,
  ApiQuery,
} from '@nestjs/swagger';
import { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { BaseController } from '../../base-controller';
import {
  AuthService,
  LoginResponse,
  RefreshResponse,
} from '../../../service/modules/auth/auth.service';
import { LoginDto } from '../../../dto/auth/login.dto';
import { RefreshTokenDto } from '../../../dto/auth/refresh-token.dto';
import { ResetPasswordDto } from '../../../dto/auth/reset-password.dto';
import { SetPasswordDto } from '../../../dto/auth/set-password.dto';
import {
  InvitationInfo,
  UserInvitationService,
} from '../../../service/modules/users/user-invitation.service';
import { JwtAuthGuard } from '../../../guards/jwt-auth.guard';
import { CurrentUser } from '../../../decorators/current-user.decorator';
import { User } from '../../../models/user.model';
import { ApiResponse } from '../../../types/response.types';

@ApiTags('Auth')
@Controller('auth')
export class AuthController extends BaseController {
  constructor(
    private readonly authService: AuthService,
    private readonly userInvitationService: UserInvitationService,
  ) {
    super();
  }

  /**
   * Login — rate limited to 10 requests per 60 seconds per IP.
   * Lebih ketat dari global throttle untuk mencegah brute force attack.
   * IMPLEMENTATION_ROADMAP.md Phase 10 § Security
   */
  @ApiOperation({ summary: 'Login user dan dapatkan JWT token' })
  @ApiBody({ type: LoginDto })
  @SwaggerResponse({ status: 200, description: 'Login berhasil' })
  @SwaggerResponse({ status: 401, description: 'Invalid credentials' })
  @SwaggerResponse({ status: 429, description: 'Too many requests' })
  @Post('login')
  @Throttle({ auth: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request & { ipAddress?: string; userAgent?: string },
  ): Promise<ApiResponse<LoginResponse>> {
    const result = await this.authService.login(
      dto,
      req.ipAddress,
      req.userAgent,
    );
    return this.success(result, 'Login successful');
  }

  @ApiOperation({ summary: 'Refresh access token menggunakan refresh token' })
  @ApiBody({ type: RefreshTokenDto })
  @SwaggerResponse({ status: 200, description: 'Token berhasil di-refresh' })
  @SwaggerResponse({
    status: 401,
    description: 'Invalid or expired refresh token',
  })
  @SwaggerResponse({ status: 429, description: 'Too many requests' })
  @Post('refresh')
  @Throttle({ auth: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Body() dto: RefreshTokenDto,
  ): Promise<ApiResponse<RefreshResponse>> {
    const result = await this.authService.refresh(dto);
    return this.success(result, 'Token refreshed successfully');
  }

  @ApiOperation({ summary: 'Reset / ganti password user yang sedang login' })
  @ApiBearerAuth()
  @ApiBody({ type: ResetPasswordDto })
  @SwaggerResponse({ status: 200, description: 'Password reset successfully' })
  @SwaggerResponse({
    status: 400,
    description: 'Current password incorrect or new password validation failed',
  })
  @SwaggerResponse({ status: 401, description: 'Unauthorized' })
  @Post('reset-password')
  @UseGuards(JwtAuthGuard)
  @Throttle({ auth: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @CurrentUser() actor: User,
    @Body() dto: ResetPasswordDto,
    @Req() req: Request & { ipAddress?: string; userAgent?: string },
  ): Promise<ApiResponse<void>> {
    await this.authService.resetPassword(
      actor.id,
      dto,
      req.ipAddress,
      req.userAgent,
    );
    return this.noContent('Password reset successfully');
  }

  /**
   * Public — validasi token undangan sebelum menampilkan form set password.
   */
  @ApiOperation({ summary: 'Cek token undangan user (public)' })
  @ApiQuery({ name: 'token', type: 'string', required: true })
  @SwaggerResponse({ status: 200, description: 'Invitation is valid' })
  @SwaggerResponse({
    status: 400,
    description: 'Invitation link is invalid or has expired',
  })
  @SwaggerResponse({ status: 429, description: 'Too many requests' })
  @Get('invitation')
  @Throttle({ auth: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  async verifyInvitation(
    @Query('token') token: string,
  ): Promise<ApiResponse<InvitationInfo>> {
    const result = await this.userInvitationService.verify(token);
    return this.success(result, 'Invitation is valid');
  }

  /**
   * Public — set password pertama kali memakai token undangan (sekali pakai).
   */
  @ApiOperation({ summary: 'Set password via token undangan (public)' })
  @ApiBody({ type: SetPasswordDto })
  @SwaggerResponse({
    status: 200,
    description: 'Password has been set successfully',
  })
  @SwaggerResponse({
    status: 400,
    description: 'Invitation link is invalid or has expired',
  })
  @SwaggerResponse({ status: 429, description: 'Too many requests' })
  @Post('set-password')
  @Throttle({ auth: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  async setPassword(
    @Body() dto: SetPasswordDto,
    @Req() req: Request & { ipAddress?: string; userAgent?: string },
  ): Promise<ApiResponse<void>> {
    await this.userInvitationService.setPassword(
      dto.token,
      dto.password,
      req.ipAddress,
      req.userAgent,
    );
    return this.noContent('Password has been set successfully');
  }

  @ApiOperation({ summary: 'Logout dan blacklist refresh token' })
  @ApiBearerAuth()
  @ApiBody({ type: RefreshTokenDto })
  @SwaggerResponse({ status: 200, description: 'Logout berhasil' })
  @SwaggerResponse({ status: 401, description: 'Unauthorized' })
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logout(
    @CurrentUser() actor: User,
    @Body() body: RefreshTokenDto,
    @Req() req: Request & { ipAddress?: string; userAgent?: string },
  ): Promise<ApiResponse<void>> {
    await this.authService.logout(
      actor.id,
      req.ipAddress,
      req.userAgent,
      body.refreshToken,
    );
    return this.noContent('Logged out successfully');
  }

  @ApiOperation({ summary: 'Get user profile yang sedang login' })
  @ApiBearerAuth()
  @SwaggerResponse({ status: 200, description: 'Profile retrieved' })
  @SwaggerResponse({ status: 401, description: 'Unauthorized' })
  @Get('profile')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  getProfile(@CurrentUser() user: User): ApiResponse<User> {
    return this.success(user, 'Profile retrieved successfully');
  }
}
