
export interface JwtPayload {
  sub: string;
  sid: string;
  type: 'access';
  iat?: number;
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  sessionId: string;
  email: string;
  name: string;
}
