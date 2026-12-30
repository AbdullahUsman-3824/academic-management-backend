import {
  IsUUID,
  IsString,
  IsOptional,
  IsArray,
  ArrayNotEmpty,
  ArrayUnique,
  MaxLength,
  ArrayMaxSize,
} from 'class-validator';

export class CreateSectionDto {
  @IsString()
  @IsOptional()
  @MaxLength(10)
  name?: string;

  // Optional: seed the new section with the ACTIVE allocations of an existing
  // section in the same batch. No enrollments/assessments/marks are copied.
  @IsOptional()
  @IsUUID()
  copyAllocationsFromSectionId?: string;

  // Session to copy allocations from. Defaults to the active session.
  @IsOptional()
  @IsUUID()
  academicSessionId?: string;
}

export class UpdateSectionDto {
  @IsString()
  @IsOptional()
  @MaxLength(10)
  name?: string;
}

export class MoveStudentsSectionDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  @ArrayMaxSize(1_000)
  studentIds!: string[];

  @IsUUID()
  targetSectionId!: string;

  // Defaults to the active session.
  @IsOptional()
  @IsUUID()
  academicSessionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
