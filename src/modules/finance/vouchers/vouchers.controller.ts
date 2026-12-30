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
import { IssueCustomVoucherDto } from './dto/issue-custom-voucher.dto';
import { ReissueVoucherDto } from './dto/reissue-voucher.dto';
import { ApplyFineDto, DecideWaiverDto } from './dto/apply-fine.dto';
import { QueryVouchersDto } from './dto/query-vouchers.dto';
import {
  ClassBlockDto,
  ClassIssueDto,
} from './dto/class-vouchers.dto';

@Controller('finance/vouchers')
@UseGuards(JwtAuthGuard)
export class VouchersController {
  constructor(private readonly service: VouchersService) {}

  // Get All Vouchers
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get()
  async findAll(@Query() query: QueryVouchersDto) {
    const result = await this.service.findAll(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Get Class Voucher Summary
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get('classes')
  async classes() {
    const result = await this.service.listClasses();
    return { success: true, data: result.data };
  }

  // Preview The Challan Template With Sample Data
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get('template-preview')
  async templatePreview(@Res() res: Response) {
    const html = await this.service.templatePreviewHtml();
    res.type('html').send(html);
  }

  // Print Student Vouchers
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_PRINT)
  @Post('print-student')
  @HttpCode(HttpStatus.OK)
  async printStudent(
    @Query('studentId', ParseUUIDPipe) studentId: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
  ) {
    const html = await this.service.printStudentHtml(studentId, user.id);
    res.type('html').send(html);
  }

  // Get Voucher By ID
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Issue Voucher
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_ISSUE)
  @Post('issue')
  @HttpCode(HttpStatus.CREATED)
  async issue(@Body() dto: IssueVoucherDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.issue(dto, user.id);
    return { success: true, message: 'Challan issued', data };
  }

  // Issue Voucher For A Custom Amount
  @RequirePermissions(
    PERMISSIONS.FEE_VOUCHER_ISSUE,
    PERMISSIONS.FEE_INSTALLMENT_UPDATE,
  )
  @Post('issue-custom')
  @HttpCode(HttpStatus.CREATED)
  async issueCustom(
    @Body() dto: IssueCustomVoucherDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.issueCustom(dto, user.id);
    return { success: true, message: 'Challan issued', data };
  }

  // Issue Class Vouchers
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_ISSUE)
  @Post('classes/issue')
  @HttpCode(HttpStatus.OK)
  async issueClass(
    @Body() dto: ClassIssueDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.issueClass(dto, user.id);
    return {
      success: true,
      message: `${data.issued} challan(s) issued for ${data.students} student(s)`,
      data,
    };
  }

  // Block Or Unblock Class Vouchers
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

  // Print Class Vouchers
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_PRINT)
  @Post('classes/print')
  @HttpCode(HttpStatus.OK)
  async printClass(
    @Query('batchId', ParseUUIDPipe) batchId: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
    @Query('sectionId', new ParseUUIDPipe({ optional: true })) sectionId?: string,
  ) {
    const html = await this.service.printClassHtml(
      { batchId, ...(sectionId ? { sectionId } : {}) },
      user.id,
    );
    res.type('html').send(html);
  }

  // Preview Voucher Reissue
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_READ)
  @Get(':id/reissue-preview')
  async reissuePreview(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.reissuePreview(id);
    return { success: true, data };
  }

  // Reissue Voucher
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

  // Apply Late Fine
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_APPLY_FINE)
  @Post(':id/apply-fine')
  async applyFine(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyFineDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.applyFine(id, dto, user.id);
    return {
      success: true,
      message:
        data.waiverFineAmount != null
          ? 'Fine waiver sent for approval by another person'
          : 'Fine applied',
      data,
    };
  }

  // Approve Fine Waiver
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_APPLY_FINE)
  @Post(':id/fine-waiver/approve')
  @HttpCode(HttpStatus.OK)
  async approveWaiver(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideWaiverDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.approveWaiver(id, dto, user.id);
    return { success: true, message: 'Fine waiver approved', data };
  }

  // Reject Fine Waiver
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_APPLY_FINE)
  @Post(':id/fine-waiver/reject')
  @HttpCode(HttpStatus.OK)
  async rejectWaiver(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.rejectWaiver(id, user.id);
    return { success: true, message: 'Fine waiver rejected', data };
  }

  // Cancel Voucher
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_UPDATE)
  @Patch(':id/cancel')
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.cancel(id, user.id);
    return { success: true, message: 'Challan cancelled', data };
  }

  // Print Voucher
  @RequirePermissions(PERMISSIONS.FEE_VOUCHER_PRINT)
  @Post(':id/print')
  @HttpCode(HttpStatus.OK)
  async print(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
    @Res() res: Response,
  ) {
    const html = await this.service.printHtml(id, user.id);
    res.type('html').send(html);
  }
}
