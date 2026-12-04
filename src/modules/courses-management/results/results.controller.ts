import {
  Controller,
  Get,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ResultsService } from './results.service';
import type { UploadedExcelFile } from './results.service';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { AdminGuard } from '../../../common/guards/admin.guard';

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
}
