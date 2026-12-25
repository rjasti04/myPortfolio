/**
 * The Logs tab's words, ported word for word from the old `admin-logs.js`, and held by
 * `tests/backend/unit/test_admin_app_labels_contract.py` (R9).
 */
import type { Tone } from "./shell";

/** `admin-logs.js`: `SERVICES`. */
export const LOG_SERVICES: readonly (readonly [string, string])[] = [
  ["all", "All"],
  ["fastapi", "FastAPI"],
  ["httpd", "httpd"],
  ["alembic", "Alembic"],
  ["worker", "Worker"],
  ["system", "System"],
];

/** `admin-logs.js`: `LEVELS`, a minimum level. */
export const LOG_LEVELS: readonly (readonly [string, string])[] = [
  ["ALL", "All"],
  ["INFO", "Info+"],
  ["WARNING", "Warn+"],
  ["ERROR", "Error+"],
];

/** `admin-logs.js`: `LEVEL_BADGE`. Colour only where it means something: warnings and worse. */
export const LEVEL_TONES: Record<string, Tone> = {
  DEBUG: "neutral",
  INFO: "neutral",
  WARNING: "warn",
  ERROR: "bad",
  CRITICAL: "bad",
};
