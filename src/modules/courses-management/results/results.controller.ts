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
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { SafeUser } from '../../../common/types/user';
import { FinalizeBatchResultsDto } from './result-management.dto';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('results')
@UseGuards(JwtAuthGuard)
export class ResultsController {
  constructor(private readonly resultsService: ResultsService) {}

  // Download Bulk Result Entry Workbook
  @Get('bulk-entry')
  @RequirePermissions(PERMISSIONS.RESULT_READ)
  async downloadBulkEntryTemplate(
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId: string | undefined,
    @Res() res: Response,
  ) {
    const { buffer, fileName } =
      await this.resultsService.generateBulkEntryTemplate(academicSessionId);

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
  @RequirePermissions(PERMISSIONS.RESULT_IMPORT)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
    }),
  )
  async importBulkResults(
    @UploadedFile() file: UploadedExcelFile,
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId: string | undefined,
  ) {
    const data = await this.resultsService.importBulkResults(
      file,
      academicSessionId,
    );
    return {
      success: true,
      message: 'Bulk results imported',
      data,
    };
  }

  // Get Eligible Batches
  @Get('eligible-batches')
  @RequirePermissions(PERMISSIONS.RESULT_READ)
  async getEligibleBatches(
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId: string | undefined,
  ) {
    const data =
      await this.resultsService.getEligibleBatchesForPreview(academicSessionId);
    return { success: true, data };
  }

  // Preview Batch Results
  @Get('batches/:batchId/preview')
  @RequirePermissions(PERMISSIONS.RESULT_READ)
  async previewBatchResults(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId: string | undefined,
  ) {
    const data = await this.resultsService.previewBatchResults(
      batchId,
      academicSessionId,
    );
    return { success: true, data };
  }

  // Finalize Batch Results
  @Post('batch/:batchId/finalize')
  @RequirePermissions(PERMISSIONS.RESULT_FINALIZE)
  async finalizeBatchResults(
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() dto: FinalizeBatchResultsDto,
    @CurrentUser() user: SafeUser,
    @Query('academicSessionId', new ParseUUIDPipe({ optional: true }))
    academicSessionId: string | undefined,
  ) {
    const data = await this.resultsService.finalizeBatchResults(
      batchId,
      dto.changes ?? [],
      user.id,
      academicSessionId,
    );
    return {
      success: true,
      message: 'Batch results finalized successfully',
      data,
    };
  }

  // Get Batch Result History
  @Get('batches/:batchId/history')
  @RequirePermissions(PERMISSIONS.RESULT_READ)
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
