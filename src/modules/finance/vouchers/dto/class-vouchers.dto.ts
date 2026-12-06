import { IsBoolean, IsOptional, IsString, IsUUID } from 'class-validator';

/**
 * A "class" for challan purposes = one section of a batch, or the whole batch
 * when no section is given. Finance issues, stops and dates the student-facing
 * challans for a class in one action.
 */
export class ClassScopeDto {
  @IsUUID()
  batchId!: string;

  @IsOptional()
  @IsUUID()
  sectionId?: string;
}

export class ClassVisibilityDto extends ClassScopeDto {
  /** Challans are visible to students from this date… */
  @IsString()
  validFrom!: string;

  /** …until this date ("show challan till date"). */
  @IsString()
  validUntil!: string;
}

export class ClassBlockDto extends ClassScopeDto {
  /** true = stop the class's challans (hidden, reopenable); false = reopen. */
  @IsBoolean()
  blocked!: boolean;
}
