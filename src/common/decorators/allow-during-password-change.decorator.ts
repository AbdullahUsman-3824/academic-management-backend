import { SetMetadata } from '@nestjs/common';

export const ALLOW_DURING_PASSWORD_CHANGE_KEY = 'allowDuringPasswordChange';

/**
 * Keeps a route reachable for an account that must still replace its initial
 * or reset password. Everything without this marker is blocked until then.
 */
export const AllowDuringPasswordChange = (): MethodDecorator =>
  SetMetadata(ALLOW_DURING_PASSWORD_CHANGE_KEY, true);
