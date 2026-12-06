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
import {
  ClassBlockDto,
  ClassScopeDto,
  ClassVisibilityDto,
} from './dto/class-vouchers.dto';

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

  // ── Class-level challan control ───────────────────────────────────────────
  // Declared before the ':id' routes so the literal paths are not swallowed.

  // Batch + section rollup (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get('classes')
  async classes() {
    const result = await this.service.listClasses();
    return { success: true, data: result.data };
  }

  // Issue challans for a whole class (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_ISSUE)
  @Post('classes/issue')
  @HttpCode(HttpStatus.OK)
  async issueClass(
    @Body() dto: ClassScopeDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.issueClass(dto, user.id);
    return {
      success: true,
      message: `${data.issued} challan(s) issued for ${data.students} student(s)`,
      data,
    };
  }

  // Show the class's challans to students between two dates (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_UPDATE)
  @Post('classes/visibility')
  @HttpCode(HttpStatus.OK)
  async classVisibility(
    @Body() dto: ClassVisibilityDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.setClassVisibility(dto, user.id);
    return {
      success: true,
      message: `Challans visible to students for ${data.updated} fee record(s)`,
      data,
    };
  }

  // Stop / reopen the class's challans (finance)
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_UPDATE)
  @Post('classes/block')
  @HttpCode(HttpStatus.OK)
  async classBlock(
    @Body() dto: ClassBlockDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.setClassBlocked(dto, user.id);
    return {
      success: true,
      message: dto.blocked
        ? `Stopped ${data.updated} challan(s) for this class`
        : `Reopened ${data.updated} challan(s) for this class`,
      data,
    };
  }

  // Print every live challan of a class as one document
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_PRINT)
  @Get('classes/print')
  async printClass(
    @Query('batchId', ParseUUIDPipe) batchId: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
    @Query('sectionId') sectionId?: string,
  ) {
    const html = await this.service.printClassHtml(
      { batchId, ...(sectionId ? { sectionId } : {}) },
      user.id,
    );
    res.type('html').send(html);
  }

  // Print one student's live challans as one document
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_PRINT)
  @Get('print-student')
  async printStudent(
    @Query('studentId', ParseUUIDPipe) studentId: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
  ) {
    const html = await this.service.printStudentHtml(studentId, user.id);
    res.type('html').send(html);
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
