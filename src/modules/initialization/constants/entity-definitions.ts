export const ENTITY_KEYS = ['faculty', 'students', 'courses'] as const;

export type EntityKey = (typeof ENTITY_KEYS)[number];

export type InitializationStepKey = 'academic' | 'people' | 'courses';

export const ACADEMIC_YEAR_STATUSES = [
  'ACTIVE',
  'INACTIVE',
  'COMPLETED',
] as const;
export const ACADEMIC_SESSION_STATUSES = [
  'UPCOMING',
  'ACTIVE',
  'COMPLETED',
  'CANCELLED',
  'INACTIVE',
] as const;
export const ACADEMIC_BATCH_STATUSES = [
  'ACTIVE',
  'COMPLETED',
  'CANCELLED',
] as const;
export const ACADEMIC_DEFAULT_SECTION = 'A';

export type FieldType = 'string' | 'date' | 'int' | 'boolean' | 'enum';

export interface FieldDefinition {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  aliases?: string[];
  enumValues?: readonly string[];
  enumCase?: 'upper' | 'lower';
  min?: number;
  max?: number;
  hint?: string;
}

export interface EntityDefinition {
  key: EntityKey;
  label: string;
  step: InitializationStepKey;
  singular: string;
  purpose: string;
  fields: FieldDefinition[];
}

const FACULTY_STATUS = ['active', 'inactive'] as const;
const COURSE_STATUS = ['active', 'inactive'] as const;
const GENDERS = ['male', 'female', 'other'] as const;

export const ENTITY_DEFINITIONS: Record<EntityKey, EntityDefinition> = {
  faculty: {
    key: 'faculty',
    label: 'Faculty',
    singular: 'faculty member',
    step: 'people',
    purpose:
      'Import existing faculty profiles. Login usernames are generated from each faculty member’s first and last name.',
    fields: [
      {
        key: 'firstName',
        label: 'First Name',
        type: 'string',
        required: true,
        aliases: ['firstname'],
      },
      {
        key: 'middleName',
        label: 'Middle Name',
        type: 'string',
        aliases: ['middlename'],
      },
      {
        key: 'lastName',
        label: 'Last Name',
        type: 'string',
        aliases: ['lastname'],
      },
      { key: 'email', label: 'Email', type: 'string' },
      { key: 'dateOfBirth', label: 'Date of Birth', type: 'date' },
      {
        key: 'gender',
        label: 'Gender',
        type: 'enum',
        enumCase: 'lower',
        enumValues: GENDERS,
      },
      { key: 'cnic', label: 'CNIC', type: 'string' },
      { key: 'phone', label: 'Phone', type: 'string' },
      { key: 'address', label: 'Address', type: 'string' },
      { key: 'city', label: 'City', type: 'string' },
      { key: 'designation', label: 'Designation', type: 'string' },
      { key: 'qualification', label: 'Qualification', type: 'string' },
      { key: 'joiningDate', label: 'Joining Date', type: 'date' },
      {
        key: 'status',
        label: 'Status',
        type: 'enum',
        enumCase: 'lower',
        enumValues: FACULTY_STATUS,
      },
    ],
  },

  students: {
    key: 'students',
    label: 'Students',
    singular: 'student',
    step: 'people',
    purpose:
      'Import students from the Excel template: one sheet per batch. Each student is enrolled in the current session of their batch and placed into sections automatically. The registration number becomes the login username.',
    fields: [
      {
        key: 'regNumber',
        label: 'Registration Number',
        type: 'string',
        required: true,
        aliases: [
          'registration no',
          'reg no',
          'reg number',
          'roll number',
          'roll no',
          'student id',
          'std reg number',
        ],
      },
      {
        key: 'firstName',
        label: 'First Name',
        type: 'string',
        required: true,
        aliases: ['firstname'],
      },
      {
        key: 'middleName',
        label: 'Middle Name',
        type: 'string',
        aliases: ['middlename'],
      },
      {
        key: 'lastName',
        label: 'Last Name',
        type: 'string',
        aliases: ['lastname'],
      },
      { key: 'email', label: 'Email', type: 'string' },
      {
        key: 'dateOfBirth',
        label: 'Date of Birth',
        type: 'date',
        aliases: ['date of birth dd-mm-yy', 'date of birth dd-mm-yyyy'],
      },
      {
        key: 'gender',
        label: 'Gender',
        type: 'enum',
        enumCase: 'lower',
        enumValues: GENDERS,
      },
      { key: 'cnic', label: 'CNIC', type: 'string' },
      { key: 'phone', label: 'Phone', type: 'string' },
      { key: 'address', label: 'Address', type: 'string' },
      { key: 'city', label: 'City', type: 'string' },
      { key: 'guardianName', label: 'Guardian Name', type: 'string' },
      { key: 'guardianRelation', label: 'Guardian Relation', type: 'string' },
      { key: 'guardianPhone', label: 'Guardian Phone', type: 'string' },
      { key: 'guardianCnic', label: 'Guardian CNIC', type: 'string' },
      {
        key: 'admissionDate',
        label: 'Admission Date',
        type: 'date',
        aliases: ['admission date dd-mm-yy', 'admission date dd-mm-yyyy'],
      },
      {
        key: 'semester',
        label: 'Semester',
        type: 'int',
        required: true,
        min: 1,
        max: 12,
        aliases: ['current semester', 'semester number', 'sem'],
        hint: "Prefilled with the batch's current semester; change it for students who are behind or ahead.",
      },
      {
        key: 'batch',
        label: 'Batch',
        type: 'string',
        required: true,
        aliases: ['batch name'],
        hint: 'Taken from the sheet name; one sheet per batch.',
      },
    ],
  },

  courses: {
    key: 'courses',
    label: 'Courses',
    singular: 'course',
    step: 'courses',
    purpose:
      'Optionally import the existing course catalog. Courses can also be added later through Course Management.',
    fields: [
      {
        key: 'code',
        label: 'Course Code',
        type: 'string',
        required: true,
        aliases: ['course code', 'code'],
      },
      {
        key: 'name',
        label: 'Course Name',
        type: 'string',
        required: true,
        aliases: ['course name', 'title'],
      },
      {
        key: 'description',
        label: 'Description',
        type: 'string',
      },
      {
        key: 'creditHours',
        label: 'Credit Hours',
        type: 'int',
        required: true,
        min: 1,
        max: 12,
        aliases: ['credit hours', 'credits'],
      },
      {
        key: 'status',
        label: 'Status',
        type: 'enum',
        enumCase: 'lower',
        enumValues: COURSE_STATUS,
      },
    ],
  },
};

export const ENTITY_ORDER: EntityKey[] = ['faculty', 'courses', 'students'];

export const STEP_ENTITIES: Record<InitializationStepKey, EntityKey[]> = {
  academic: [],
  people: ['faculty', 'students'],
  courses: ['courses'],
};

export const STEP_LABELS: Record<InitializationStepKey, string> = {
  academic: 'Academic Structure',
  people: 'Faculty & Students',
  courses: 'Courses (Optional)',
};

/** Field filled from the worksheet name, never a column in the template. */
export const STUDENT_SHEET_FIELD = 'batch';
export const INSTRUCTIONS_SHEET = 'Instructions';

/** Excel sheet names: at most 31 characters, no backslash or / ? * [ ] : */
export function sheetNameFor(batchName: string): string {
  const cleaned = batchName
    .replace(/[\\/?*[\]:]/g, '-')
    .replace(/^'+|'+$/g, '')
    .trim();
  return (cleaned || 'Batch').slice(0, 31);
}
