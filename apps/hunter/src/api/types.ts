/** Wire types for `/hunter/*`. Source: `server/schemas/hunter*.py`. */

export interface Application {
  id: string;
  posting_id: string;
  status: string;
  status_changed_at: string | null;
  block_reason: string | null;
  target: string;
  title: string | null;
  company: string | null;
  company_key: string | null;
  source: string | null;
  source_kind: string | null;
  employer_match_state: string | null;
  employer_target: string | null;
  found_on: string | null;
  apply_url: string | null;
  fit_score: number | null;
  rewrite_level: number | null;
  apply_mode_at_decision: string | null;
  submitted_at: string | null;
  /** Sent long ago without a reply. */
  ghosted: boolean;
  /** Goes back with a change, so that nobody overwrites a newer one. */
  version: number;
  allowed_moves: string[];
}

export interface Applications {
  /** The 500 that changed last. */
  items: Application[];
  /** Per status, of all of them. */
  counts: Record<string, number>;
}

/** What a move answers. The job page has the rest of it. */
export interface MovedApplication {
  application: Application;
  allowed_actions: string[];
}

export interface Suggestion {
  id: string;
  application_id: string;
  title: string | null;
  company: string | null;
  source: string;
  from_state: string | null;
  to_state: string;
  /** 0 to 1. The API sends a decimal as text. */
  confidence: string | number | null;
  status: string;
}

export interface Setup {
  profile_ready: boolean;
  profile_missing: string[];
  active_resume: { id: string; name: string } | null;
  resumes: number;
  core_answers: { answered: number; total: number; missing: string[] };
  mail: { connected: boolean; state: string | null; provider: string | null };
  applications: number;
  complete: boolean;
}

export interface FollowUp {
  application_id: string;
  title: string | null;
  company: string | null;
  submitted_at: string | null;
  follow_up_count: number;
  draft: { subject: string; body: string; mailto: string };
}

export interface NewLink {
  url: string;
  via: "paste" | "share_target" | "bookmarklet" | "extension";
  title?: string;
  text?: string;
  apply_href?: string;
}

export interface LinkResult {
  created: boolean;
  application_id: string;
  status: string;
  block_reason: string | null;
}

export interface EnrichResult {
  processed: number;
  enriched: number;
  failed: number;
  message: string;
  throttled: boolean;
}
