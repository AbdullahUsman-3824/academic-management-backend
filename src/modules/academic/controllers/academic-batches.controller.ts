import {
  Controller,
  Get,
  Patch,
  Param,
  Query,
  Body,
  ParseUUIDPipe,
} from '@nestjs/common';
import { BatchService } from '../services/batch.service';
import { UpdateBatchDto } from '../dto/batch.dto';
import { BatchStatus } from '../../../generated/prisma/enums';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('academics/batches')
export class AcademicBatchController {
  constructor(private readonly batchService: BatchService) {}

  // Get All Batches
  @RequirePermission(PERMISSIONS.BATCH_READ)
  @Get()
  findAllBatches(@Query('status') status?: BatchStatus) {
    return this.batchService.findAll(status);
  }

  // List Batches For Selection
  @RequirePermission(PERMISSIONS.BATCH_READ)
  @Get('list')
  listForSelect(@Query('status') status?: BatchStatus) {
    return this.batchService.listForSelect(status);
  }

  // Get Batch By ID
  @RequirePermission(PERMISSIONS.BATCH_READ)
  @Get(':id')
  findOneBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchService.findOne(id);
  }

  // Update Batch
  @RequirePermission(PERMISSIONS.BATCH_UPDATE)
  @Patch(':id')
  updateBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBatchDto,
  ) {
    return this.batchService.update(id, dto);
  }
}
