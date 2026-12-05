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
import { AcademicYearStatus } from '../../../generated/prisma/enums';
import { UpdateAcademicYearDto } from '../dto/academic-year.dto';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import { PERMISSIONS } from '../../../common/constants/permissions';

@Controller('academics/years')
export class AcademicYearController {
  constructor(private readonly yearService: AcademicYearsService) {}

  // Get All Academic Years
  @RequirePermission(PERMISSIONS.ACADEMIC_YEAR_READ)
  @Get()
  findAllYears(@Query('status') status?: AcademicYearStatus) {
    return this.yearService.findAll(status);
  }

  // Get Academic Year By ID
  @RequirePermission(PERMISSIONS.ACADEMIC_YEAR_READ)
  @Get(':id')
  findOneYear(@Param('id', ParseUUIDPipe) id: string) {
    return this.yearService.findOne(id);
  }

  // Update Academic Year
  @RequirePermission(PERMISSIONS.ACADEMIC_YEAR_UPDATE)
  @Patch(':id')
  updateYear(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAcademicYearDto,
  ) {
    return this.yearService.update(id, dto);
  }
}
