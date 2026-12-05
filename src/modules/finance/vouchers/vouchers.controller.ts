import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { VouchersService } from './vouchers.service';
import { IssueVoucherDto } from './dto/issue-voucher.dto';
import { ReissueVoucherDto } from './dto/reissue-voucher.dto';
import { ApplyFineDto } from './dto/apply-fine.dto';
import { QueryVouchersDto } from './dto/query-vouchers.dto';

@Controller('finance/vouchers')
@UseGuards(JwtAuthGuard)
export class VouchersController {
  constructor(private readonly service: VouchersService) {}

  // Issue a challan (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_ISSUE)
  @Post('issue')
  @HttpCode(HttpStatus.CREATED)
  async issue(@Body() dto: IssueVoucherDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.issue(dto, user.id);
    return { success: true, message: 'Challan issued', data };
  }

  // List challans (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get()
  async findAll(@Query() query: QueryVouchersDto) {
    const result = await this.service.findAll(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Get one challan (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Reissue a challan (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_REISSUE)
  @Post(':id/reissue')
  async reissue(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReissueVoucherDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.reissue(id, dto, user.id);
    return { success: true, message: 'Challan reissued', data };
  }

  // Apply a late fine to a challan (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_APPLY_FINE)
  @Post(':id/apply-fine')
  async applyFine(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyFineDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.applyFine(id, dto, user.id);
    return { success: true, message: 'Fine applied', data };
  }

  // Cancel a challan (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_UPDATE)
  @Patch(':id/cancel')
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.cancel(id, user.id);
    return { success: true, message: 'Challan cancelled', data };
  }

  // Print the challan (finance) — returns printable HTML
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_PRINT)
  @Get(':id/print')
  async print(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
  ) {
    const html = await this.service.printHtml(id, user.id);
    res.type('html').send(html);
  }
}
