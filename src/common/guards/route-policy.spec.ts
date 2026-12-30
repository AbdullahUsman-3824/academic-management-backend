import { PATH_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ALLOW_DURING_PASSWORD_CHANGE_KEY } from '../decorators/allow-during-password-change.decorator';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { PERMISSIONS } from '../constants/permissions';
import { ROLE_PERMISSION_MAP } from '../constants/role-permission-map';
import { ROLES } from '../constants/roles';

// StudentsController imports FileInterceptor from @nestjs/platform-express, which
// pulls in express/proxy-addr and fails to resolve under this jest config. This
// spec only reads decorator metadata, so stub the module to avoid loading it.
jest.mock('@nestjs/platform-express', () => ({
  FileInterceptor: () => () => {},
}));

import { AppController } from '../../app.controller';
import { AuthController } from '../../modules/auth/auth.controller';
import { UserController } from '../../modules/user/user.controller';
import { StudentsController } from '../../modules/people/students/controllers/students.controller';
import { FacultyController } from '../../modules/people/faculty/controllers/faculty.controller';
import { AcademicController } from '../../modules/academic/controllers/academic.controller';
import { AcademicYearController } from '../../modules/academic/controllers/academic-years.controller';
import { AcademicSessionController } from '../../modules/academic/controllers/academic-sessions.controller';
import { AcademicBatchController } from '../../modules/academic/controllers/academic-batches.controller';
import { SectionController } from '../../modules/academic/controllers/batch-sections.controller';
import { AcademicProgressionController } from '../../modules/academic/controllers/academic-progression.controller';
import { CoursesController } from '../../modules/courses-management/courses/controllers/courses.controller';
import { BatchCurriculumController } from '../../modules/courses-management/batch-curriculum/batch-curriculum.controller';
import { AllocationsController } from '../../modules/courses-management/allocations/controllers/allocations.controller';
import { CourseEnrollmentsController } from '../../modules/courses-management/enrollments/controllers/enrollments.controller';
import { AssessmentController } from '../../modules/courses-management/assessments/assessment.controller';
import { FeePlansController } from '../../modules/finance/fee-plans/fee-plans.controller';
import { FeeRecordsController } from '../../modules/finance/fee-records/fee-records.controller';
import { ScholarshipsController } from '../../modules/finance/scholarships/scholarships.controller';
import { VouchersController } from '../../modules/finance/vouchers/vouchers.controller';
import { PaymentsController } from '../../modules/finance/payments/payments.controller';
import { StudentFeesController } from '../../modules/finance/student-fees/student-fees.controller';
import { ReportsController } from '../../modules/finance/reports/reports.controller';
import { AuditLogController } from '../../modules/finance/audit-log/audit-log.controller';
import { InitializationController } from '../../modules/initialization/controllers/initialization.controller';
import { AdminDashboardController } from '../../modules/academic/controllers/admin-dashboard.controller';
import { ResultsController } from '../../modules/courses-management/results/results.controller';
import { SystemSettingsController } from '../../modules/system-settings/system-settings.controller';
import { RoleController } from '../../modules/user/role/role.controller';
import { AnnouncementsController } from '../../modules/announcements/announcements.controller';

const CONTROLLERS = [
  AppController,
  AuthController,
  UserController,
  StudentsController,
  FacultyController,
  AcademicController,
  AcademicYearController,
  AcademicSessionController,
  AcademicBatchController,
  SectionController,
  AcademicProgressionController,
  CoursesController,
  BatchCurriculumController,
  AllocationsController,
  CourseEnrollmentsController,
  AssessmentController,
  FeePlansController,
  FeeRecordsController,
  ScholarshipsController,
  VouchersController,
  PaymentsController,
  StudentFeesController,
  ReportsController,
  AuditLogController,
  InitializationController,
  AdminDashboardController,
  ResultsController,
  SystemSettingsController,
  RoleController,
  AnnouncementsController,
] as const;

/**
 * The ONLY routes allowed to bypass authentication. Anything else marked
 * `@Public()` is a regression.
 */
const PUBLIC_ALLOWLIST = new Set([
  'AuthController.login',
  'AppController.getHello',
  // Says only whether the API and its database answer, for uptime monitors.
  'AppController.getHealth',
  // Institution name/logo for the login screen and printed documents.
  'SystemSettingsController.institutionConfig',
]);

/**
 * Routes that require authentication but deliberately no specific permission
 * (a logged-in user acting on their own session/profile).
 */
const AUTH_ONLY_ALLOWLIST = new Set([
  'AuthController.logout',
  'AuthController.getMe',
  'AuthController.updatePassword',
]);

type Handler = {
  id: string;
  isPublic: boolean;
  allowedDuringPasswordChange: boolean;
  permissions: unknown[];
};

function collectHandlers(): Handler[] {
  const handlers: Handler[] = [];
  for (const controller of CONTROLLERS) {
    const classPublic = Reflect.getMetadata(IS_PUBLIC_KEY, controller) === true;
    const classPerms =
      (Reflect.getMetadata(PERMISSIONS_KEY, controller) as
        unknown[] | undefined) ?? [];
    for (const key of Object.getOwnPropertyNames(controller.prototype)) {
      if (key === 'constructor') continue;
      const descriptor = Object.getOwnPropertyDescriptor(
        controller.prototype,
        key,
      );
      const method = descriptor?.value as
        ((...args: unknown[]) => unknown) | undefined;
      if (typeof method !== 'function') continue;
      // A method is a route handler only if a @Get/@Post/... set PATH_METADATA.
      if (Reflect.getMetadata(PATH_METADATA, method) === undefined) continue;
      const isPublic =
        classPublic || Reflect.getMetadata(IS_PUBLIC_KEY, method) === true;
      const perms =
        (Reflect.getMetadata(PERMISSIONS_KEY, method) as
          unknown[] | undefined) ?? classPerms;
      handlers.push({
        id: `${controller.name}.${key}`,
        isPublic,
        allowedDuringPasswordChange:
          Reflect.getMetadata(ALLOW_DURING_PASSWORD_CHANGE_KEY, method) ===
          true,
        permissions: perms,
      });
    }
  }
  return handlers;
}

describe('Route security policy', () => {
  const handlers = collectHandlers();

  it('discovers route handlers across every controller', () => {
    // Sanity: the reflection actually found handlers (guards against a bad
    // metadata key silently yielding an empty list and a false green).
    expect(handlers.length).toBeGreaterThan(60);
  });

  it('has NO endpoint that is left open (neither public, permissioned, nor auth-only)', () => {
    const open = handlers.filter(
      (h) =>
        !h.isPublic &&
        h.permissions.length === 0 &&
        !AUTH_ONLY_ALLOWLIST.has(h.id),
    );
    expect(open.map((h) => h.id)).toEqual([]);
  });

  it('covers every controller in the application', () => {
    // A controller missing from CONTROLLERS would silently escape the checks
    // above, so discover them from disk and require each one to be listed.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const root = path.resolve(__dirname, '../..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'generated') walk(full);
        } else if (entry.name.endsWith('.controller.ts')) {
          files.push(full);
        }
      }
    };
    walk(root);

    const declared = files.flatMap((file) =>
      [...fs.readFileSync(file, 'utf8').matchAll(
        /@Controller\([^)]*\)[\s\S]*?export class (\w+)/g,
      )].map((match) => match[1]),
    );
    const registered = new Set<string>(CONTROLLERS.map((c) => c.name));
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((name) => !registered.has(name))).toEqual([]);
  });

  it('opens only session routes while a password change is pending', () => {
    const open = handlers.filter((h) => h.allowedDuringPasswordChange);
    expect(open.map((h) => h.id).sort()).toEqual([
      'AuthController.getMe',
      'AuthController.logout',
      'AuthController.updatePassword',
    ]);
  });

  it('marks @Public() ONLY on the approved allowlist', () => {
    const publicHandlers = handlers.filter((h) => h.isPublic).map((h) => h.id);
    expect(publicHandlers.sort()).toEqual([...PUBLIC_ALLOWLIST].sort());
  });

  it('protects every user-management route with a user permission', () => {
    const userRoutes = handlers.filter((h) =>
      h.id.startsWith('UserController.'),
    );
    expect(userRoutes.length).toBeGreaterThan(0);
    for (const h of userRoutes) {
      expect(h.permissions.length).toBeGreaterThan(0);
      expect(h.isPublic).toBe(false);
    }
  });

  it('keeps student self-service distinct from reading any student', () => {
    const me = handlers.find((h) => h.id === 'StudentsController.getMe');
    const findOne = handlers.find((h) => h.id === 'StudentsController.findOne');
    expect(me?.permissions).toContain(PERMISSIONS.STUDENT_SELF_READ);
    expect(findOne?.permissions).toContain(PERMISSIONS.STUDENT_READ);
  });

  it('lets every role read its own session and log out', () => {
    const session = handlers.filter((h) =>
      ['AuthController.getMe', 'AuthController.logout'].includes(h.id),
    );
    expect(session).toHaveLength(2);
    // Admin is not in the map: the guard lets it through every check.
    for (const permissions of Object.values(ROLE_PERMISSION_MAP)) {
      for (const h of session) {
        expect(permissions).toEqual(expect.arrayContaining(h.permissions));
      }
    }
  });

  it('lets finance manage fee structures and scholarships but not reverse payments', () => {
    const finance = ROLE_PERMISSION_MAP[ROLES.FINANCE];
    const allowed = handlers.filter(
      (h) =>
        h.id.startsWith('FeePlansController.') ||
        h.id.startsWith('ScholarshipsController.'),
    );
    expect(allowed.length).toBeGreaterThan(0);
    for (const h of allowed) {
      expect(finance).toEqual(expect.arrayContaining(h.permissions));
    }
    expect(finance).not.toContain(PERMISSIONS.FEE_PAYMENT_REVERSE);
  });

  it('lets students and faculty read their announcements but only admin manage them', () => {
    const routes = handlers.filter((h) =>
      h.id.startsWith('AnnouncementsController.'),
    );
    expect(routes.length).toBeGreaterThan(1);
    for (const role of [ROLES.STUDENT, ROLES.FACULTY]) {
      const allowed = routes
        .filter((h) =>
          h.permissions.every((p) =>
            ROLE_PERMISSION_MAP[role].includes(p as string),
          ),
        )
        .map((h) => h.id);
      expect(allowed).toEqual(['AnnouncementsController.feed']);
    }
  });

  it('grants students the permission required for their fee self-service routes', () => {
    const feeStatus = handlers.find(
      (h) => h.id === 'StudentFeesController.feeStatus',
    );
    expect(feeStatus?.permissions).toContain(PERMISSIONS.STUDENT_SELF_READ);
    expect(ROLE_PERMISSION_MAP[ROLES.STUDENT]).toContain(
      PERMISSIONS.STUDENT_SELF_READ,
    );
  });
});
