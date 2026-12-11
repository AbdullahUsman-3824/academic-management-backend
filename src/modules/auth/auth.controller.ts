import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Patch,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import ms from 'ms';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import type { SafeUser } from '../../common/types/user';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../common/constants/permissions';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { UpdateAdminAccountDto } from './dto/update-admin-account.dto';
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
  ) {
    const { accessToken, user } = await this.authService.login(dto);

    const minutes = await this.settings.getValue<number>(SETTING_KEYS.sessionMinutes);
    const cookieMaxAgeMs = ms(`${minutes}m` as ms.StringValue);

    res.cookie('access_token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      maxAge: cookieMaxAgeMs,
      path: '/',
    });

    return { user };
  }

  // Log Out
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @RequirePermissions(PERMISSIONS.AUTH_SELF_LOGOUT)
  logout(@Res({ passthrough: true }) res: Response) {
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
  @RequirePermissions(PERMISSIONS.AUTH_SELF_READ)
  getMe(@CurrentUser() user: SafeUser) {
    return this.authService.getMe(user);
  }

  // Update Password
  @Post('update-password')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  updatePassword(@CurrentUser() user: SafeUser, @Body() dto: UpdatePasswordDto) {
    return this.authService.updatePassword(user, dto);
  }

  // Update Own Admin Account
  @Patch('update-account')
  @UseGuards(JwtAuthGuard)
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  updateOwnAccount(@CurrentUser() user: SafeUser, @Body() dto: UpdateAdminAccountDto) {
    return this.authService.updateOwnAdminAccount(user, dto);
  }
}
