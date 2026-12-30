import { IsOptional, IsUUID, IsString, MaxLength } from 'class-validator';

export class QueryStudentMarksDto {
  @IsOptional()
  @IsUUID()
  courseId?: string;

  @IsOptional()
  @MaxLength(100)
  @IsString()
  category?: string; // e.g., 'Midterm Exam', 'Quiz', etc.
}
