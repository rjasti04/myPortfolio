/** Made-up answers of the API, in its own shapes. No name or address here is a real one. */
import type { User } from "@shared/types/auth.ts";
import type { Permission } from "@/domain/permissions";

export const NOW = Date.parse("2026-12-24T09:00:00Z");
export const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();

export const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
export const SUPERUSER_ID = "22222222-2222-4222-8222-222222222222";

/** The admin, unless told otherwise. */
export const user = (patch: Partial<User> = {}): User => ({
  id: ADMIN_ID,
  email: "owner@example.com",
  username: "owner",
  created_at: "2026-01-01T00:00:00Z",
  is_active: true,
  is_totp_enabled: true,
  email_verified_at: "2026-01-01T00:00:00Z",
  role: "admin",
  permissions: [],
  ...patch,
});

/** A superuser holding exactly these permissions. */
export const superuser = (permissions: Permission[], patch: Partial<User> = {}): User =>
  user({ id: SUPERUSER_ID, email: "staff@example.com", username: "staff", role: "superuser", permissions, ...patch });

/** A token whose payload names the account. Nothing checks its signature on this side. */
export const tokenFor = (id: string): string => `head.${btoa(JSON.stringify({ sub: id }))}.signature`;
