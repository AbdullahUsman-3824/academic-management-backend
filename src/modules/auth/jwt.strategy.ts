import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UserService } from '../user/user.service';
import { JwtPayload } from '../../common/types/auth';
import { requireJwtSecret } from '../../common/security/jwt-secret';
import { SafeUser } from '../../common/types/user';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly userService: UserService) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request): string | null => {
          const token = (req.cookies as Record<string, string> | undefined)?.[
            'access_token'
          ];
          return token ?? null;
        },
      ]),
      ignoreExpiration: false,
      secretOrKey: requireJwtSecret(),
    });
  }

  async validate(payload: JwtPayload): Promise<SafeUser> {
    try {
      const user = await this.userService.findForAuthentication(payload.sub);
      if ((payload.sv ?? 0) !== user.sessionVersion) {
        throw new UnauthorizedException();
      }
      return user;
    } catch (err) {
      if (err instanceof NotFoundException) {
        throw new UnauthorizedException();
      }
      throw err;
    }
  }
}
