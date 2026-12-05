import { SetMetadata } from '@nestjs/common';

/**
 * Metadata key used by {@link JwtAuthGuard} to detect routes that should
 * bypass authentication.
 */
export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marks a route handler (or an entire controller) as publicly accessible,
 * i.e. it skips the global JWT authentication guard.
 *
 * Usage:
 * ```ts
 * @Public()
 * @Post('login')
 * login() {}
 * ```
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_PUBLIC_KEY, true);
