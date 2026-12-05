import { IsDateString, IsUUID } from 'class-validator';

/**
 * Set (or update) the payment due date for one semester. Fee plans are
 * degree-wide templates, so the due date lives per semester instead.
 */
export class SetSemesterDueDateDto {
  @IsUUID()
  semesterId!: string;

  @IsDateString()
  dueDate!: string;
}
