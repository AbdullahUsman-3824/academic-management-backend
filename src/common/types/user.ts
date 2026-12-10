import { User } from '../../generated/prisma/client';

export type SafeUser = Omit<
  User,
  'passwordHash' | 'failedLoginAttempts' | 'lockedUntil'
>;

export interface UserResponse {
  id: string;
  username: string;
  portal: string;
  permissions: string[];
  mustChangePassword: boolean;
}
