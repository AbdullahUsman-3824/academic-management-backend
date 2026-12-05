import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../constants/permissions';

export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';

/** All listed permissions are required. Routes without a policy are denied. */
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
