import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserService } from './user.service';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/permissions';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import type { SafeUser } from '../../common/types/user';

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UserController {
  constructor(private readonly userService: UserService) {}

  // Create User (admin only)
  @Post()
  @RequirePermissions(PERMISSIONS.USER_CREATE)
  create(@Body() dto: CreateUserDto) {
    return this.userService.create(dto);
  }

  // Get All Users (admin only)
  @Get()
  @RequirePermissions(PERMISSIONS.USER_READ)
  findAll() {
    return this.userService.findAll();
  }

  // Get User By Email (admin only)
  @Get('by-email')
  @RequirePermissions(PERMISSIONS.USER_READ)
  findByEmail(@Query('email') email: string) {
    return this.userService.findByEmail(email);
  }

  // Get User By ID (admin only — self profile is served by GET /auth/me)
  @Get(':id')
  @RequirePermissions(PERMISSIONS.USER_READ)
  findById(@Param('id', ParseUUIDPipe) id: string) {
    return this.userService.findById(id);
  }

  // Update User (admin only)
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto) {
    return this.userService.update(id, dto);
  }

  // Deactivate User (admin only)
  @Patch(':id/deactivate')
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  deactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.userService.deactivate(id);
  }

  // Activate User (admin only)
  @Patch(':id/activate')
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  activate(@Param('id', ParseUUIDPipe) id: string) {
    return this.userService.activate(id);
  }

  // Delete User (admin only) — refuses self-deletion, admin accounts and
  // accounts that already own financial records.
  @RequirePermissions(PERMISSIONS.USER_DELETE)
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async remove(
    @Param('id') id: string,
    @CurrentUser() actor: SafeUser,
  ): Promise<{ success: true; message: string; data: SafeUser }> {
    const data = await this.userService.remove(id, actor.id);
    return {
      success: true,
      message: `User "${data.username}" deleted`,
      data,
    };
  }
}
