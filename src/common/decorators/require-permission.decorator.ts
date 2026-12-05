import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../constants/permissions';

/**
 * Metadata key used by {@link PermissionsGuard} to read the permissions a
 * route requires.
 */
export const PERMISSIONS_KEY = 'permissions';

/**
 * Declares the permission(s) required to access a route.
 *
 * The global {@link PermissionsGuard} enforces these. The `admin` role always
 * passes; every other role must own every listed permission. Routes without
 * this decorator only require authentication (no specific permission).
 *
 * Usage:
 * ```ts
 * @RequirePermission(PERMISSIONS.FEE_VOUCHER_ISSUE)
 * @Post('vouchers/issue')
 * issue() {}
 * ```
 */
export const RequirePermission = (
  ...permissions: Permission[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSIONS_KEY, permissions);
