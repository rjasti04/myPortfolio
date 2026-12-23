/** Made-up answers of the API, in its own shapes. No name here is of a real person or job. */
import type { Application, Applications, FollowUp, Setup, Suggestion } from "@/api/types";
import type { User } from "@shared/types/auth.ts";

export const NOW = Date.parse("2026-12-23T09:00:00Z");
export const daysAgo = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();

export const user = (patch: Partial<User> = {}): User => ({
  id: "11111111-1111-4111-8111-111111111111",
  email: "sam@example.com",
  username: "sam",
  created_at: "2026-01-01T00:00:00Z",
  is_active: true,
  is_totp_enabled: false,
  email_verified_at: "2026-01-01T00:00:00Z",
  role: "admin",
  permissions: [],
  ...patch,
});

/** A token whose payload names the account. Nothing checks its signature on this side. */
export const tokenFor = (id: string): string => `head.${btoa(JSON.stringify({ sub: id }))}.signature`;

/** What the server lets a user do from each status (`services/hunter/applications.py`). */
const MOVES: Record<string, string[]> = {
  discovered: ["skipped"],
  queued: ["skipped"],
  needs_input: ["queued", "skipped"],
  ready_for_review: ["queued", "skipped"],
  awaiting_submission: ["skipped", "ready_for_review"],
  submit_uncertain: ["submitted", "skipped", "ready_for_review"],
  submitted: ["responded", "interviewing", "offer", "rejected", "withdrawn", "awaiting_submission"],
  responded: ["interviewing", "offer", "rejected", "withdrawn", "submitted"],
  interviewing: ["offer", "rejected", "withdrawn", "submitted", "responded"],
  offer: ["rejected", "withdrawn", "interviewing"],
  rejected: ["submitted", "responded", "interviewing"],
  skipped: ["queued"],
};

let made = 0;
export function job(patch: Partial<Application> = {}): Application {
  made += 1;
  const status = patch.status ?? "queued";
  return {
    id: `job-${made}`,
    posting_id: `posting-${made}`,
    status,
    status_changed_at: daysAgo(3),
    block_reason: null,
    target: "greenhouse",
    title: "Data Engineer",
    company: "Northwind",
    company_key: null,
    source: "link",
    source_kind: "paste",
    employer_match_state: null,
    employer_target: null,
    found_on: null,
    apply_url: "https://boards.greenhouse.io/northwind/jobs/1",
    fit_score: null,
    rewrite_level: null,
    apply_mode_at_decision: null,
    submitted_at: null,
    ghosted: false,
    version: 1,
    allowed_moves: MOVES[status] ?? [],
    ...patch,
  };
}

export function applications(items: Application[], counts?: Record<string, number>): Applications {
  const counted: Record<string, number> = {};
  for (const { status } of items) counted[status] = (counted[status] ?? 0) + 1;
  return { items, counts: counts ?? counted };
}

export const suggestion = (patch: Partial<Suggestion> = {}): Suggestion => ({
  id: "suggestion-1",
  application_id: "job-9",
  title: "Platform Engineer",
  company: "Fabrikam",
  source: "mail",
  from_state: "submitted",
  to_state: "interviewing",
  confidence: "0.92",
  status: "pending",
  ...patch,
});

export const followUp = (patch: Partial<FollowUp> = {}): FollowUp => ({
  application_id: "job-8",
  title: "Analytics Engineer",
  company: "Contoso",
  submitted_at: daysAgo(12),
  follow_up_count: 0,
  draft: {
    subject: "Following up on the Analytics Engineer role",
    body: "Hello,\n\nI applied for the Analytics Engineer role two weeks ago and am still very interested.\n\nKind regards\nSam",
    mailto: "mailto:?subject=Following%20up&body=Hello",
  },
  ...patch,
});

export const setup = (patch: Partial<Setup> = {}): Setup => ({
  profile_ready: true,
  profile_missing: [],
  active_resume: { id: "resume-1", name: "Data roles 2026" },
  resumes: 2,
  core_answers: { answered: 9, total: 12, missing: ["notice_period"] },
  mail: { connected: false, state: null, provider: null },
  applications: 20,
  complete: false,
  ...patch,
});

const ROLES: [title: string, company: string, target: string, status: string, patch?: Partial<Application>][] = [
  ["Senior Data Engineer", "Northwind Logistics", "greenhouse", "submit_uncertain", { fit_score: 84 }],
  ["Data Platform Engineer", "Fabrikam", "lever", "needs_input", { block_reason: "captcha_present", fit_score: 77 }],
  ["Analytics Engineer", "Contoso Retail", "linkedin", "needs_input", { block_reason: "jd_text_required" }],
  ["Staff Data Engineer", "Tailspin Energy", "ashby", "ready_for_review", { fit_score: 88, rewrite_level: 1 }],
  ["Machine Learning Engineer", "Wide World Importers", "greenhouse", "ready_for_review", { fit_score: 71 }],
  ["Data Engineer, Payments", "Woodgrove Bank", "workday", "awaiting_submission", { fit_score: 66 }],
  ["Backend Engineer, Python", "Adventure Works", "greenhouse", "queued", { fit_score: 58 }],
  ["Data Architect", "Proseware", "lever", "tailoring", { fit_score: 63 }],
  ["Senior Analytics Engineer", "Litware", "ashby", "discovered", { source: "search", source_kind: null }],
  ["Data Engineer II", "Lucerne Publishing", "greenhouse", "submitted", { fit_score: 74, ghosted: true }],
  ["Data Engineer, Growth", "Alpine Ski House", "lever", "submitted", { fit_score: 69 }],
  ["Business Intelligence Engineer", "Trey Research", "greenhouse", "responded", { fit_score: 52 }],
  ["Principal Data Engineer", "Graphic Design Institute", "ashby", "interviewing", { fit_score: 81 }],
  ["Data Engineering Lead", "Coho Winery", "lever", "interviewing", { fit_score: 79 }],
  ["Senior Data Engineer, Remote", "VanArsdel", "greenhouse", "offer", { fit_score: 90 }],
  ["ETL Developer", "Humongous Insurance", "workday", "rejected", { fit_score: 41 }],
  ["Database Administrator", "Blue Yonder Airlines", "greenhouse", "skipped", { fit_score: 28 }],
  ["Junior Data Analyst", "Margie's Travel", "linkedin", "skipped", { fit_score: 22 }],
];

/** A search that is well on its way. */
export const manyJobs = (): Application[] =>
  ROLES.map(([title, company, target, status, patch], at) => {
    const isOut = ["submitted", "responded", "interviewing", "offer", "rejected"].includes(status);
    return job({
      id: `job-${at + 1}`,
      title,
      company,
      target,
      status,
      status_changed_at: daysAgo((at * 7) % 23),
      submitted_at: isOut ? daysAgo(24 + at) : null,
      ...patch,
    });
  });
