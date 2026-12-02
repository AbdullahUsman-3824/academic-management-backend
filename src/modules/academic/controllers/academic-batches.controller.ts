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

@Controller('academics/batches')
export class AcademicBatchController {
  constructor(private readonly batchService: BatchService) {}

  // Get All Batches
  @Get()
  findAllBatches(@Query('status') status?: BatchStatus) {
    return this.batchService.findAll(status);
  }

  // List Batches For Selection
  @Get('list')
  listForSelect(@Query('status') status?: BatchStatus) {
    return this.batchService.listForSelect(status);
  }

  // Get Batch By ID
  @Get(':id')
  findOneBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchService.findOne(id);
  }

  // Update Batch
  @Patch(':id')
  updateBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBatchDto,
  ) {
    return this.batchService.update(id, dto);
  }
}
