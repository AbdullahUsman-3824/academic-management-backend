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
import { FindByEmailDto } from './dto/find-by-email.dto';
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

  // Create User
  @Post()
  @RequirePermissions(PERMISSIONS.USER_CREATE)
  create(@Body() dto: CreateUserDto, @CurrentUser() actor: SafeUser) {
    return this.userService.create(dto, actor.id);
  }

  // Get All Users
  @Get()
  @RequirePermissions(PERMISSIONS.USER_READ)
  findAll() {
    return this.userService.findAll();
  }

  // Get User By Email
  @Get('by-email')
  @RequirePermissions(PERMISSIONS.USER_READ)
  findByEmail(@Query() query: FindByEmailDto) {
    return this.userService.findByEmail(query.email);
  }

  // Get User By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.USER_READ)
  findById(@Param('id', ParseUUIDPipe) id: string) {
    return this.userService.findById(id);
  }

  // Update User
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() actor: SafeUser,
  ) {
    return this.userService.update(id, dto, actor.id);
  }

  // Delete User
  @RequirePermissions(PERMISSIONS.USER_DELETE)
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: SafeUser,
  ): Promise<{ success: true; message: string; data: SafeUser }> {
    const data = await this.userService.remove(id, actor.id);
    return {
      success: true,
      message: `User "${data.username}" deleted`,
      data,
    };
  }

  // Deactivate User
  @Patch(':id/deactivate')
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: SafeUser,
  ) {
    return this.userService.deactivate(id, actor.id);
  }

  // Activate User
  @Patch(':id/activate')
  @RequirePermissions(PERMISSIONS.USER_UPDATE)
  activate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: SafeUser,
  ) {
    return this.userService.activate(id, actor.id);
  }
}
