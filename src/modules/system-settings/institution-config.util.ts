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

/** Returns a function giving the YYYY-MM-DD calendar day of a moment in the institution timezone. */
export async function institutionDayFormatter(
  prisma: Pick<PrismaService, 'systemSetting'>,
): Promise<(at: Date) => string> {
  const config = await loadInstitutionConfig(prisma);
  const timezone = typeof config.timezone === 'string' ? config.timezone : 'Asia/Karachi';
  const build = (timeZone: string) => new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  let format: Intl.DateTimeFormat;
  try {
    format = build(timezone);
  } catch {
    format = build('Asia/Karachi');
  }
  return (at) => {
    const parts = format.formatToParts(at);
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  };
}

/** Date-only database values are UTC-midnight dates; compute today's matching boundary in the institution timezone. */
export async function startOfInstitutionDay(
  prisma: Pick<PrismaService, 'systemSetting'>,
  at = new Date(),
): Promise<Date> {
  const dayOf = await institutionDayFormatter(prisma);
  return new Date(`${dayOf(at)}T00:00:00.000Z`);
}
