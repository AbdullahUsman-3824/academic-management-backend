import type { PrismaService } from '../../database/prisma.service';
import { SETTINGS, SETTING_KEYS } from './settings.registry';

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

/** One setting read directly, for code that already runs in a transaction. */
async function textSettings(
  prisma: Pick<PrismaService, 'systemSetting'>,
  keys: string[],
): Promise<Map<string, string>> {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return new Map(
    rows.map((row) => [row.key, typeof row.value === 'string' ? row.value.trim() : '']),
  );
}

/**
 * The college account printed on challans. It comes only from the admin-only
 * System Settings: nobody issuing a challan can redirect the student's money.
 */
export async function loadPaymentAccount(
  prisma: Pick<PrismaService, 'systemSetting'>,
) {
  const values = await textSettings(prisma, [
    SETTING_KEYS.bankName,
    SETTING_KEYS.bankBranch,
    SETTING_KEYS.bankAccount,
    SETTING_KEYS.paymentChannel,
  ]);
  return {
    name: values.get(SETTING_KEYS.bankName) || null,
    branch: values.get(SETTING_KEYS.bankBranch) || null,
    iban: values.get(SETTING_KEYS.bankAccount) || null,
    channel: values.get(SETTING_KEYS.paymentChannel) || null,
  };
}

/** Last closed accounting day as YYYY-MM-DD, or null while no period is closed. */
export async function loadBooksClosedThrough(
  prisma: Pick<PrismaService, 'systemSetting'>,
): Promise<string | null> {
  const values = await textSettings(prisma, [SETTING_KEYS.booksClosedThrough]);
  return values.get(SETTING_KEYS.booksClosedThrough) || null;
}
