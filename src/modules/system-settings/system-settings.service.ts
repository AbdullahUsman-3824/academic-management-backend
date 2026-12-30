import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { ROLES } from '../../common/constants/roles';
import { PrismaService } from '../../database/prisma.service';
import { Prisma } from '../../generated/prisma/client.js';
import { SETTING_KEYS, SETTINGS, settingDefinition } from './settings.registry';
import { loadInstitutionConfig } from './institution-config.util';

const MASK = '••••••••';
const LEGACY_DEFAULTS: Record<string, string> = {
  'academic.defaultProgramDuration': 'DEFAULT_PROGRAM_DURATION',
  'academic.defaultSectionCapacity': 'DEFAULT_SECTION_CAPACITY',
  'allocation.maxPerFacultyPerSession': 'MAX_ALLOCATIONS_PER_FACULTY_PER_SESSION',
};

@Injectable()
export class SystemSettingsService {
  private cache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /system-settings
  // GET /system-settings/category/:category
  async list(category?: string, includeSensitive = false) {
    const rows = await this.prisma.systemSetting.findMany({ where: category ? { category } : undefined });
    const rowByKey = new Map(rows.map((row) => [row.key, row]));
    const settings = SETTINGS.filter((d) => !category || d.category === category).map((definition) => {
      const row = rowByKey.get(definition.key);
      const configured = definition.secret ? Boolean(row) : true;
      const existingValue = row?.value;
      const isLegacyEncrypted = typeof existingValue === 'string' && existingValue.startsWith('enc:');
      return { key: definition.key, category: definition.category, description: definition.description, value: definition.secret ? (includeSensitive && !isLegacyEncrypted ? (row?.value ?? '') : null) : (row?.value ?? definition.defaultValue), sensitive: Boolean(definition.secret), configured: isLegacyEncrypted ? false : configured };
    });
    if (category && settings.length === 0) throw new NotFoundException(`Unknown system settings category: ${category}`);
    if (category) return settings;
    return settings.reduce<Record<string, typeof settings>>((grouped, setting) => {
      (grouped[setting.category] ??= []).push(setting);
      return grouped;
    }, {});
  }

  // GET /system-settings/:key
  async getPublic(key: string) {
    const definition = settingDefinition(key);
    if (!definition) throw new NotFoundException(`Unknown system setting: ${key}`);
    if (definition.secret) throw new BadRequestException('Sensitive settings cannot be retrieved');
    return { key, category: definition.category, value: await this.getValue(key), description: definition.description };
  }

  // GET /system-settings/:key
  async getAdminValue(key: string) {
    const definition = settingDefinition(key);
    if (!definition) throw new NotFoundException(`Unknown system setting: ${key}`);
    return { key, category: definition.category, value: await this.getValue(key), description: definition.description, sensitive: Boolean(definition.secret) };
  }

  // PATCH /system-settings/:key
  async update(key: string, input: unknown, actorId?: string, tx: Prisma.TransactionClient = this.prisma) {
    const definition = this.validate(key, input);
    const stored = input as Prisma.InputJsonValue;
    const existing = await tx.systemSetting.findUnique({ where: { key } });
    if (key === SETTING_KEYS.studentPassword && existing?.value !== input) await this.applyStudentPassword(input as string, tx);
    const oldValue = definition.secret ? (existing ? MASK : null) : (existing?.value ?? definition.defaultValue);
    const newValue = definition.secret ? MASK : input;
    await tx.systemSetting.upsert({ where: { key }, create: { key, category: definition.category, description: definition.description, value: stored, updatedBy: actorId }, update: { value: stored, updatedBy: actorId, category: definition.category, description: definition.description } });
    await tx.systemSettingAudit.create({ data: { key, oldValue: oldValue === null ? Prisma.DbNull : (oldValue as Prisma.InputJsonValue), newValue: newValue as Prisma.InputJsonValue, changedBy: actorId } });
    this.cache.delete(key);
    return { key, value: definition.secret ? null : input, configured: true };
  }

  // GET /system-settings/public/institution
  async getInstitutionConfig() {
    return loadInstitutionConfig(this.prisma);
  }

  // PATCH /system-settings/bulk
  async bulkUpdate(settings: Array<{ key: string; value: unknown }>, actorId?: string) {
    const keys = new Set<string>();
    for (const item of settings) { if (keys.has(item.key)) throw new BadRequestException(`Duplicate setting key: ${item.key}`); keys.add(item.key); this.validate(item.key, item.value); }
    return this.prisma.$transaction(
      async (tx) => Promise.all(settings.map((item) => this.update(item.key, item.value, actorId, tx))),
      { maxWait: 10_000, timeout: 30_000 },
    );
  }

  // GET /system-settings/audit-logs
  auditLogs() { return this.prisma.systemSettingAudit.findMany({ orderBy: { changedAt: 'desc' }, take: 200 }); }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async getValue<T = unknown>(key: string, client: Prisma.TransactionClient = this.prisma): Promise<T> {
    const definition = settingDefinition(key);
    if (!definition) throw new NotFoundException(`Unknown system setting: ${key}`);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value as T;
    const row = await client.systemSetting.findUnique({ where: { key } });
    let value: unknown = row?.value ?? definition.defaultValue;
    if (!row && LEGACY_DEFAULTS[key] && process.env[LEGACY_DEFAULTS[key]]) {
      const legacyValue = Number(process.env[LEGACY_DEFAULTS[key]]);
      if (Number.isInteger(legacyValue) && legacyValue >= (definition.min ?? 0)) value = legacyValue;
    }
    if (definition.secret && typeof value === 'string' && value.startsWith('enc:')) {
      throw new BadRequestException('Enter the default student password again in System Settings');
    }
    if (!definition.secret) this.cache.set(key, { value, expiresAt: Date.now() + 30_000 });
    return value as T;
  }

  /** The hash every new student account starts with. Read fresh, never cached. */
  async studentPasswordHash(): Promise<string> {
    const password = await this.getValue<string>(SETTING_KEYS.studentPassword);
    if (!password) throw new BadRequestException('Set the default student password in System Settings first');
    return argon2.hash(password);
  }

  /** Whether a chosen password is the one every student knows. */
  async isStudentPassword(password: string): Promise<boolean> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: SETTING_KEYS.studentPassword } });
    return row?.value === password;
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  /**
   * Students still on a first password always share the current default, so a
   * new one replaces theirs and ends any session opened with the old one.
   */
  private async applyStudentPassword(password: string, tx: Prisma.TransactionClient) {
    const minimumLength = await this.getValue<number>(SETTING_KEYS.passwordLength, tx);
    if (password.length < minimumLength) throw new BadRequestException(`The default student password must be at least ${minimumLength} characters`);
    await tx.user.updateMany({
      where: { mustChangePassword: true, role: { name: ROLES.STUDENT } },
      data: { passwordHash: await argon2.hash(password), failedLoginAttempts: 0, lockedUntil: null, sessionVersion: { increment: 1 } },
    });
  }

  private validate(key: string, value: unknown) {
    const definition = settingDefinition(key);
    if (!definition) throw new NotFoundException(`Unknown system setting: ${key}`);
    if (definition.type === 'boolean' && typeof value !== 'boolean') throw new BadRequestException(`${key} must be a boolean`);
    if (definition.type === 'number' && (typeof value !== 'number' || !Number.isInteger(value) || value < (definition.min ?? 0))) throw new BadRequestException(`${key} must be an integer of at least ${definition.min ?? 0}`);
    if (definition.max !== undefined && (value as number) > definition.max) throw new BadRequestException(`${key} must be at most ${definition.max}`);
    if (definition.type === 'string' && typeof value !== 'string') throw new BadRequestException(`${key} must be a string`);
    if (typeof value === 'string' && value.length > (definition.secret ? 128 : 500)) throw new BadRequestException(`${key} is too long`);
    if (definition.secret && value !== (value as string).trim()) throw new BadRequestException('The default student password cannot start or end with a space');
    if (key === 'institution.contactEmail' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value as string)) throw new BadRequestException('Contact email is invalid');
    if (key === 'institution.websiteUrl' && value) { try { const url = new URL(value as string); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); } catch { throw new BadRequestException('Website URL must be a valid HTTP or HTTPS URL'); } }
    if (key === 'institution.timezone') { try { new Intl.DateTimeFormat('en', { timeZone: value as string }); } catch { throw new BadRequestException('Timezone must be a valid IANA timezone'); } }
    if (key === 'institution.dateFormat' && !['DD-MM-YYYY', 'MM-DD-YYYY', 'YYYY-MM-DD'].includes(value as string)) throw new BadRequestException('Date format must be DD-MM-YYYY, MM-DD-YYYY or YYYY-MM-DD');
    if (key === 'institution.currency' && !/^[A-Z]{3}$/.test(value as string)) throw new BadRequestException('Currency must be a three-letter ISO currency code');
    if (key === 'institution.logo') throw new BadRequestException('Institution logo cannot be changed until shared file storage is available');
    if (key === SETTING_KEYS.booksClosedThrough && value && (!/^\d{4}-\d{2}-\d{2}$/.test(value as string) || Number.isNaN(Date.parse(value as string)) || Date.parse(value as string) > Date.now())) throw new BadRequestException('The last closed day must be a past date written as YYYY-MM-DD');
    if ((key === SETTING_KEYS.bankAccount) && value && !/^[A-Za-z0-9][A-Za-z0-9 -]{4,63}$/.test(value as string)) throw new BadRequestException('The account number may contain only letters, digits, spaces and dashes');
    return definition;
  }
}
