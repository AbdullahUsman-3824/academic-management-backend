import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  IsEmail,
  IsDateString,
  IsEnum,
  MaxLength,
  Max,
  Min,
  IsInt,
  IsNumber,
} from 'class-validator';
import { Gender } from '../enums/student-status.enum';
import { ScholarshipType } from '../../../../generated/prisma/enums';

export class CreateStudentDto {
  @IsUUID()
  batchId!: string;

  @IsOptional()
  @IsUUID()
  academicSessionId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  semesterNumber?: number;

  @IsOptional()
  @IsUUID()
  sectionId?: string | null;

  @IsString()
  @IsNotEmpty()
  stdRegNumber!: string;

  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsOptional()
  @IsString()
  middleName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string;

  @IsOptional()
  @IsEnum(Gender)
  gender?: Gender;

  @IsOptional()
  @IsString()
  cnic?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  profileImageUrl?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  guardianName?: string;

  @IsOptional()
  @IsString()
  guardianRelation?: string;

  @IsOptional()
  @IsString()
  guardianPhone?: string;

  @IsOptional()
  @IsString()
  guardianCnic?: string;

  @IsOptional()
  @IsDateString()
  admissionDate?: string;

  // ── Optional concession granted at registration ──────────────────────────
  // Recurring by default: it is auto-applied to every fee assignment for this
  // student. The admin can revoke it later from Scholarships.
  @IsOptional()
  @IsEnum(ScholarshipType)
  scholarshipType?: ScholarshipType;

  @IsOptional()
  @IsNumber()
  @Min(0)
  scholarshipValue?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  scholarshipTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  scholarshipReason?: string;
}
