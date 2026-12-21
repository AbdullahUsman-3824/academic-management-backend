import { IsDateString, Matches } from 'class-validator';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar days in the institution timezone, both ends included. */
export class CollectionsReportDto {
  @IsDateString()
  @Matches(DATE_ONLY, { message: 'from must be a date in YYYY-MM-DD format' })
  from!: string;

  @IsDateString()
  @Matches(DATE_ONLY, { message: 'to must be a date in YYYY-MM-DD format' })
  to!: string;
}
