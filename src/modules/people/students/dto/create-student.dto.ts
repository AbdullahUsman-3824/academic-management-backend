import { IsProfileImage } from '../../../../common/validators/is-profile-image.decorator';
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
  @MaxLength(50)
  stdRegNumber!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  middleName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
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
  @MaxLength(20)
  cnic?: string;

  @IsOptional()
  @IsProfileImage()
  profileImageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  guardianName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  guardianRelation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  guardianPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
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
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999.99)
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
