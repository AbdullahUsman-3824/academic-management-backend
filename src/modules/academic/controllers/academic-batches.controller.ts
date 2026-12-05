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
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { UpdateBatchDto } from '../dto/batch.dto';
import { BatchStatus } from '../../../generated/prisma/enums';

@Controller('academics/batches')
export class AcademicBatchController {
  constructor(private readonly batchService: BatchService) {}

  // Get All Batches
  @Get()
  @RequirePermissions(PERMISSIONS.BATCH_READ)
  findAllBatches(@Query('status') status?: BatchStatus) {
    return this.batchService.findAll(status);
  }

  // List Batches For Selection
  @Get('list')
  @RequirePermissions(PERMISSIONS.BATCH_READ)
  listForSelect(@Query('status') status?: BatchStatus) {
    return this.batchService.listForSelect(status);
  }

  // Get Batch By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.BATCH_READ)
  findOneBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchService.findOne(id);
  }

  // Update Batch
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.BATCH_UPDATE)
  updateBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBatchDto,
  ) {
    return this.batchService.update(id, dto);
  }
}
