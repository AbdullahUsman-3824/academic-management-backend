import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import type { SafeUser } from '../../../common/types/user';
import { PaymentsService } from './payments.service';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { QueryPaymentsDto } from './dto/query-payments.dto';
import { PaymentActionDto } from './dto/payment-action.dto';

@Controller('finance/payments')
@UseGuards(JwtAuthGuard)
export class PaymentsController {
  constructor(private readonly service: PaymentsService) {}

  // Record a payment (finance)
  @RequirePermissions(PERMISSIONS.FEE_PAYMENT_CREATE)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async record(@Body() dto: RecordPaymentDto, @CurrentUser() user: SafeUser) {
    const data = await this.service.record(dto, user.id);
    return { success: true, message: 'Payment recorded', data };
  }

  // List payments (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_PAYMENT_READ)
  @Get()
  async findAll(@Query() query: QueryPaymentsDto) {
    const result = await this.service.findAll(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Get one payment (finance, admin)
  @RequirePermissions(PERMISSIONS.FEE_PAYMENT_READ)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id);
    return { success: true, data };
  }

  // Verify a pending payment (finance)
  @RequirePermissions(PERMISSIONS.FEE_PAYMENT_VERIFY)
  @Post(':id/verify')
  async verify(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.verify(id, user.id);
    return { success: true, message: 'Payment verified', data };
  }

  // Reject a pending payment (finance)
  @RequirePermissions(PERMISSIONS.FEE_PAYMENT_VERIFY)
  @Post(':id/reject')
  async reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PaymentActionDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.reject(id, user.id, body.reason);
    return { success: true, message: 'Payment rejected', data };
  }

  // Reverse a verified payment (admin only)
  @RequirePermissions(PERMISSIONS.FEE_PAYMENT_REVERSE)
  @Post(':id/reverse')
  async reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PaymentActionDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.service.reverse(id, user.id, body.reason);
    return { success: true, message: 'Payment reversed', data };
  }
}
