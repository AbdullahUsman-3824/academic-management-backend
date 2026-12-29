export const SETTING_KEYS = {
  studentPassword: 'student.defaultPassword',
  facultyPassword: 'faculty.defaultPassword',
  programDuration: 'academic.defaultProgramDuration',
  sectionCapacity: 'academic.defaultSectionCapacity',
  allocationLimit: 'allocation.maxPerFacultyPerSession',
  extraEnrollment: 'enrollment.allowExtraCourseEnrollment',
  reappearEnrollment: 'enrollment.allowReappearEnrollment',
  maxLoginAttempts: 'security.maximumLoginAttempts',
  lockoutMinutes: 'security.accountLockoutDurationMinutes',
  sessionMinutes: 'security.sessionExpiryMinutes',
  firstPasswordChange: 'security.requirePasswordChangeOnFirstLogin',
  passwordLength: 'security.minimumPasswordLength',
  selfServiceReset: 'security.allowSelfServicePasswordReset',
  institutionName: 'institution.name',
  institutionLogo: 'institution.logo',
  institutionAddress: 'institution.address',
  contactEmail: 'institution.contactEmail',
  contactPhone: 'institution.contactPhone',
  websiteUrl: 'institution.websiteUrl',
  timezone: 'institution.timezone',
  dateFormat: 'institution.dateFormat',
  currency: 'institution.currency',
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];
export type SettingDefinition = { key: SettingKey; category: string; description: string; defaultValue: unknown; type: 'string' | 'number' | 'boolean'; secret?: boolean; min?: number; max?: number };

export const SETTINGS: SettingDefinition[] = [
  { key: SETTING_KEYS.studentPassword, category: 'student', description: 'Initial password for newly created student accounts', defaultValue: '', type: 'string', secret: true },
  { key: SETTING_KEYS.facultyPassword, category: 'faculty', description: 'Initial password for newly created faculty accounts', defaultValue: '', type: 'string', secret: true },
  { key: SETTING_KEYS.programDuration, category: 'academic', description: 'Default program duration in years', defaultValue: 5, type: 'number', min: 1, max: 10 },
  { key: SETTING_KEYS.sectionCapacity, category: 'academic', description: 'Default batch section capacity', defaultValue: 100, type: 'number', min: 1, max: 1000 },
  { key: SETTING_KEYS.allocationLimit, category: 'allocation', description: 'Maximum active regular allocations per faculty per session', defaultValue: 8, type: 'number', min: 1, max: 100 },
  { key: SETTING_KEYS.extraEnrollment, category: 'enrollment', description: 'Allow administrative extra course enrollment', defaultValue: true, type: 'boolean' },
  { key: SETTING_KEYS.reappearEnrollment, category: 'enrollment', description: 'Allow administrative reappear course enrollment', defaultValue: true, type: 'boolean' },
  { key: SETTING_KEYS.maxLoginAttempts, category: 'security', description: 'Failed consecutive logins before a temporary lockout', defaultValue: 5, type: 'number', min: 1, max: 20 },
  { key: SETTING_KEYS.lockoutMinutes, category: 'security', description: 'Account lockout duration in minutes', defaultValue: 15, type: 'number', min: 1, max: 1440 },
  { key: SETTING_KEYS.sessionMinutes, category: 'security', description: 'Authentication session duration in minutes', defaultValue: 60, type: 'number', min: 1, max: 10080 },
  { key: SETTING_KEYS.firstPasswordChange, category: 'security', description: 'Require initial password replacement before using the portal', defaultValue: true, type: 'boolean' },
  { key: SETTING_KEYS.passwordLength, category: 'security', description: 'Minimum password length for account creation and password changes', defaultValue: 8, type: 'number', min: 8, max: 64 },
  { key: SETTING_KEYS.selfServiceReset, category: 'security', description: 'Allow users to change their own password', defaultValue: true, type: 'boolean' },
  { key: SETTING_KEYS.institutionName, category: 'institution', description: 'Institution display name', defaultValue: 'Muhammadan Law College', type: 'string' },
  { key: SETTING_KEYS.institutionLogo, category: 'institution', description: 'Institution logo URL or storage path', defaultValue: '', type: 'string' },
  { key: SETTING_KEYS.institutionAddress, category: 'institution', description: 'Institution address', defaultValue: '', type: 'string' },
  { key: SETTING_KEYS.contactEmail, category: 'institution', description: 'Institution contact email', defaultValue: '', type: 'string' },
  { key: SETTING_KEYS.contactPhone, category: 'institution', description: 'Institution contact phone', defaultValue: '', type: 'string' },
  { key: SETTING_KEYS.websiteUrl, category: 'institution', description: 'Institution website URL', defaultValue: '', type: 'string' },
  { key: SETTING_KEYS.timezone, category: 'institution', description: 'Institution timezone', defaultValue: 'Asia/Karachi', type: 'string' },
  { key: SETTING_KEYS.dateFormat, category: 'institution', description: 'Date display format', defaultValue: 'DD-MM-YYYY', type: 'string' },
  { key: SETTING_KEYS.currency, category: 'institution', description: 'Institution currency code', defaultValue: 'PKR', type: 'string' },
];

export const settingDefinition = (key: string) => SETTINGS.find((setting) => setting.key === key);
