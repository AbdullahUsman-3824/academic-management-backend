import { PartialType } from '@nestjs/mapped-types';
import { GrantScholarshipDto } from './grant-scholarship.dto';

/** Update a scholarship. The student is immutable (re-grant to change it). */
export class UpdateScholarshipDto extends PartialType(GrantScholarshipDto) {}
