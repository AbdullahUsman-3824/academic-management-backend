import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { SignOptions } from 'jsonwebtoken';
import { DatabaseModule } from '../../database/database.module';
import { UserModule } from '../user/user.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { TurnstileService } from './turnstile.service';
import { requireJwtSecret } from '../../common/security/jwt-secret';
import { SystemSettingsModule } from '../system-settings/system-settings.module';

@Module({
  imports: [
    UserModule,
    DatabaseModule,
    SystemSettingsModule,
    PassportModule,
    JwtModule.registerAsync({
      useFactory: () => {
        return {
          secret: requireJwtSecret(),
          signOptions: {
            expiresIn: (process.env.JWT_EXPIRES_IN ??
              '1d') as SignOptions['expiresIn'],
          },
        };
      },
    }),
  ],
  providers: [AuthService, JwtStrategy, TurnstileService],
  controllers: [AuthController],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
