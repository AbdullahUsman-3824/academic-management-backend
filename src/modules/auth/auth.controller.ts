import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import ms from 'ms';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AllowDuringPasswordChange } from '../../common/decorators/allow-during-password-change.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import type { SafeUser } from '../../common/types/user';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../common/constants/permissions';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { SETTING_KEYS } from '../system-settings/settings.registry';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService, private readonly settings: SystemSettingsService) {}

  // Log In
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
    @Ip() address: string,
  ) {
    const { accessToken, user } = await this.authService.login(dto, address);
    await this.setSessionCookie(res, accessToken);
    return { user };
  }

  // Log Out
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @AllowDuringPasswordChange()
  @RequirePermissions(PERMISSIONS.AUTH_SELF_LOGOUT)
  async logout(
    @CurrentUser() user: SafeUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.logout(user);
    res.clearCookie('access_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      path: '/',
    });
    return { message: 'Logged out' };
  }

  // Get Current User
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @AllowDuringPasswordChange()
  @RequirePermissions(PERMISSIONS.AUTH_SELF_READ)
  getMe(@CurrentUser() user: SafeUser) {
    return this.authService.getMe(user);
  }

  // Update Password
  @Post('update-password')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @AllowDuringPasswordChange()
  async updatePassword(
    @CurrentUser() user: SafeUser,
    @Body() dto: UpdatePasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { message, accessToken } = await this.authService.updatePassword(
      user,
      dto,
    );
    if (accessToken) await this.setSessionCookie(res, accessToken);
    return { message };
  }

  private async setSessionCookie(res: Response, accessToken: string) {
    const minutes = await this.settings.getValue<number>(
      SETTING_KEYS.sessionMinutes,
    );
    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      maxAge: ms(`${minutes}m` as ms.StringValue),
      path: '/',
    });
  }
}
