import { UserResponse } from './user.js';
export interface JwtPayload {
  sub: string;
  /** The account's session version; an older one is signed out. */
  sv?: number;
}

export interface LoginResult {
  accessToken: string;
  user: UserResponse;
}
