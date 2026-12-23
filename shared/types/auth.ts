/** Wire types for `/auth/*`. Source: `server/schemas/auth.py`. */

export type Role = "user" | "superuser" | "admin";

export interface User {
  id: string;
  email: string;
  username: string | null;
  created_at: string;
  is_active: boolean;
  is_totp_enabled: boolean;
  email_verified_at: string | null;
  role: Role;
  permissions: string[];
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: string;
}

/** Login, 2FA and magic-link answers: a token pair, or a request for a code. */
export interface SignInResult {
  requires_2fa: boolean;
  pre_auth_token: string | null;
  access_token: string | null;
  refresh_token: string | null;
  token_type: string;
}

export interface Message {
  message: string;
}

export interface TwoFactorSetup {
  secret: string;
  qr_code: string;
}

export interface RecoveryCodes {
  recovery_codes: string[];
}

export interface UsernameAvailability {
  available: boolean;
  reason?: string | null;
}

export interface UserSession {
  session_id: string;
  ip_address: string;
  user_agent: string | null;
  device_type: string | null;
  started_at: string;
  last_active_at: string;
  is_current: boolean;
}
