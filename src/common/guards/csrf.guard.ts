import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

    // The API authenticates with an ambient cookie. Require a same-origin allowlist
    // match on every unsafe request so cross-site forms cannot ride the session.
    const cookies = request.cookies as Record<string, string> | undefined;
    if (!cookies?.access_token) return true;

    const origin = request.headers.origin?.replace(/\/$/, '');
    const allowedOrigins = (process.env.CORS_ORIGIN ?? '')
      .split(',')
      .map((value) => value.trim().replace(/\/$/, ''))
      .filter(Boolean);
    if (!origin || !allowedOrigins.includes(origin)) {
      throw new ForbiddenException('Cross-site request rejected');
    }
    return true;
  }
}
