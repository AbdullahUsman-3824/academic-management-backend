import type { PrismaService } from '../../database/prisma.service';
import { SETTINGS } from './settings.registry';

/** Read the public institution configuration once for a rendered document. */
export async function loadInstitutionConfig(
  prisma: Pick<PrismaService, 'systemSetting'>,
): Promise<Record<string, unknown>> {
  const rows = await prisma.systemSetting?.findMany({ where: { category: 'institution' } }) ?? [];
  const values = new Map(rows.map((row) => [row.key, row.value]));
  return Object.fromEntries(
    SETTINGS.filter((setting) => setting.category === 'institution').map((setting) => [
      setting.key.replace('institution.', ''),
      values.get(setting.key) ?? setting.defaultValue,
    ]),
  );
}

/** Date-only database values are UTC-midnight dates; compute today's matching boundary in the institution timezone. */
export async function startOfInstitutionDay(
  prisma: Pick<PrismaService, 'systemSetting'>,
  at = new Date(),
): Promise<Date> {
  const config = await loadInstitutionConfig(prisma);
  const timezone = typeof config.timezone === 'string' ? config.timezone : 'Asia/Karachi';
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(at);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(at);
  }
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(Date.UTC(value('year'), value('month') - 1, value('day')));
}
