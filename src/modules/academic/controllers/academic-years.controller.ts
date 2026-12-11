import {
  Controller,
  Get,
  Patch,
  Param,
  Query,
  Body,
  ParseUUIDPipe,
} from '@nestjs/common';
import { AcademicYearsService } from '../services/academic-years.service';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';
import { AcademicYearStatus } from '../../../generated/prisma/enums';
import { UpdateAcademicYearDto } from '../dto/academic-year.dto';

@Controller('academics/years')
export class AcademicYearController {
  constructor(private readonly yearService: AcademicYearsService) {}

  // Get All Academic Years
  @Get()
  @RequirePermissions(PERMISSIONS.ACADEMIC_YEAR_READ)
  findAllYears(@Query('status') status?: AcademicYearStatus) {
    return this.yearService.findAll(status);
  }

  // Get Academic Year By ID
  @Get(':id')
  @RequirePermissions(PERMISSIONS.ACADEMIC_YEAR_READ)
  findOneYear(@Param('id', ParseUUIDPipe) id: string) {
    return this.yearService.findOne(id);
  }

  // Update Academic Year
  @Patch(':id')
  @RequirePermissions(PERMISSIONS.ACADEMIC_YEAR_UPDATE)
  updateYear(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcademicYearDto,
  ) {
    return this.yearService.update(id, dto);
  }
}
