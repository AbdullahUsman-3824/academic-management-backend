import { PrismaClient } from '../../src/generated/prisma/client';
import { SETTINGS } from '../../src/modules/system-settings/settings.registry';

export async function seedSystemSettings(prisma: PrismaClient) {
  for (const setting of SETTINGS) {
    const legacyEnvironmentKey: Record<string, string> = {
      'academic.defaultProgramDuration': 'DEFAULT_PROGRAM_DURATION',
      'academic.defaultSectionCapacity': 'DEFAULT_SECTION_CAPACITY',
      'allocation.maxPerFacultyPerSession': 'MAX_ALLOCATIONS_PER_FACULTY_PER_SESSION',
    };
    const envValue = setting.secret
      ? process.env[setting.key === 'student.defaultPassword' ? 'DEFAULT_STUDENT_PASSWORD' : 'DEFAULT_FACULTY_PASSWORD']
      : process.env[legacyEnvironmentKey[setting.key]];
    const value = setting.secret
      ? (envValue ?? '')
      : envValue && setting.type === 'number' && Number.isInteger(Number(envValue))
        ? Number(envValue)
        : setting.defaultValue;
    await prisma.systemSetting.upsert({
      where: { key: setting.key },
      update: {},
      create: {
        key: setting.key,
        category: setting.category,
        description: setting.description,
        value: value as never,
      },
    });
  }
}
