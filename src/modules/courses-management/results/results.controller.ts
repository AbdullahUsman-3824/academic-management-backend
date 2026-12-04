import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ResultsService } from './results.service';
import type { UploadedExcelFile } from './results.service';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { AdminGuard } from '../../../common/guards/admin.guard';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { SafeUser } from '../../../common/types/user';
import { FinalizeBatchResultsDto } from './result-management.dto';

@Controller('results')
@UseGuards(JwtAuthGuard)
export class ResultsController {
  constructor(private readonly resultsService: ResultsService) {}

  // Download Bulk Result Entry Workbook (all batches, with existing results)
  @Get('bulk-entry')
  @UseGuards(AdminGuard)
  async downloadBulkEntryTemplate(@Res() res: Response) {
    const { buffer, fileName } =
      await this.resultsService.generateBulkEntryTemplate();

    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Content-Length': buffer.length,
    });

    res.end(buffer);
  }

  // Import Bulk Results From Workbook
  @Post('bulk-entry')
  @UseGuards(AdminGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
    }),
  )
  async importBulkResults(@UploadedFile() file: UploadedExcelFile) {
    const data = await this.resultsService.importBulkResults(file);
    return {
      success: true,
      message: 'Bulk results imported',
      data,
    };
  }

  @Get('eligible-batches')
  async getEligibleBatches() {
    const data = await this.resultsService.getEligibleBatchesForPreview();
    return { success: true, data };
  }

  @Get('batches/:batchId/preview')
  async previewBatchResults(
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    const data = await this.resultsService.previewBatchResults(batchId);
    return { success: true, data };
  }

  @Post('batch/:batchId/finalize')
  @UseGuards(AdminGuard)
  async finalizeBatchResults(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: FinalizeBatchResultsDto,
    @CurrentUser() user: SafeUser,
  ) {
    const data = await this.resultsService.finalizeBatchResults(
      batchId,
      dto.changes ?? [],
      user.id,
    );
    return {
      success: true,
      message: 'Batch results finalized successfully',
      data,
    };
  }

  @Get('batches/:batchId/history')
  async getBatchResultHistory(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query('academicSessionId', ParseUUIDPipe) academicSessionId: string,
  ) {
    const data = await this.resultsService.getBatchResultHistory(
      batchId,
      academicSessionId,
    );
    return { success: true, data };
  }
}
