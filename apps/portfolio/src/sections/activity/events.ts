/** What the site records about a visit, and the sentence the page makes of it. */

export interface VisitEvent {
  /** Missing on one that the stream brings before the server has stored it. */
  event_id?: number | null;
  event_type: string;
  page_path: string | null;
  event_data: Record<string, unknown> | null;
  created_at: string;
}

export const timeOf = ({ created_at }: VisitEvent): number => new Date(created_at).getTime();

export const keyOf = ({ event_id, event_type, page_path, created_at }: VisitEvent): string =>
  String(event_id ?? `${event_type}|${page_path}|${created_at}`);

/** The kinds of event a visitor can tell apart, in the order a bar stacks them. */
export const FAMILIES = {
  nav: { label: "Navigation", icon: "compass" },
  tap: { label: "Interaction", icon: "hand-pointer" },
  pref: { label: "Preference", icon: "sliders" },
  reach: { label: "Contact", icon: "paper-plane" },
  /** What the site recorded about itself, not something the visitor did. */
  sys: { label: "System", icon: "gear" },
} as const;

export type Family = keyof typeof FAMILIES;
export const FAMILY_IDS = Object.keys(FAMILIES) as Family[];

const FAMILY_OF = new Map<string, Family>([
  ["page_view", "nav"],
  ["scroll_depth", "nav"],
  ["click", "tap"],
  ["terminal_command", "tap"],
  ["theme_change", "pref"],
  ["copy_email", "reach"],
  ["copy_phone", "reach"],
  ["contact_submission", "reach"],
  ["contact_prompt", "reach"],
  ["ai_llm_telemetry", "sys"],
  ["client_error", "sys"],
]);

export const familyOf = ({ event_type }: VisitEvent): Family => FAMILY_OF.get(event_type) ?? "nav";

/** Part of a sentence: plain, set as code, or stressed. */
export type Words = string | { code: string } | { strong: string };

interface Sentence {
  words: Words[];
  /** A short remark beside it. */
  aside?: string;
}

/** The host alone, so that an address reads as a place. */
function hostOf(address: unknown): string | null {
  try {
    return new URL(String(address)).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

const CLICKED = new Map<unknown, string>([
  ["A", "a link"],
  ["BUTTON", "a button"],
  ["INPUT", "a field"],
]);

const copied = (what: string, { success }: Record<string, unknown>): Sentence =>
  success === false
    ? { words: [`Tried to copy the ${what}`], aside: "copy blocked" }
    : { words: [`Copied the ${what}`] };

/** As text whatever the server sent, so that one odd event cannot take the whole log away. */
export const nameOf = (type: unknown): string => String(type).replace(/_/g, " ");

export function describeEvent({ event_type, page_path, event_data }: VisitEvent): Sentence {
  const data = event_data && typeof event_data === "object" ? event_data : {};
  const page: Words = page_path ? { code: page_path } : "the page";

  switch (event_type) {
    case "page_view": {
      if (data.is_reload) return { words: ["Reloaded ", page] };
      if (data.hash !== undefined) return { words: ["Moved to ", page] };
      const host = data.referrer ? hostOf(data.referrer) : null;
      return { words: ["Arrived on ", page], aside: host ? `via ${host}` : "direct" };
    }
    case "scroll_depth": {
      const percent = Number(data.percent);
      return {
        words: Number.isFinite(percent) ? ["Read ", { strong: `${percent}%` }, " of ", page] : ["Scrolled ", page],
      };
    }
    case "click": {
      const what = CLICKED.get(data.tag) ?? (data.tag ? `a ${String(data.tag).toLowerCase()}` : "something");
      const host = data.link_origin ? hostOf(data.link_origin) : null;
      const isElsewhere = host && host !== hostOf(window.location.origin);
      return { words: [`Clicked ${what} on `, page], aside: isElsewhere ? `→ ${host}` : undefined };
    }
    case "terminal_command": {
      if (!data.command) return { words: ["Used the terminal"] };
      const command = [data.command, ...(Array.isArray(data.args) ? data.args : [])].join(" ");
      return { words: ["Ran ", { code: command }, " in the terminal"] };
    }
    case "theme_change":
      return {
        words: data.theme ? ["Switched to the ", { strong: String(data.theme) }, " theme"] : ["Changed the theme"],
      };
    case "copy_email":
      return copied("email address", data);
    case "copy_phone":
      return copied("phone number", data);
    case "contact_submission":
      if (data.success !== false) return { words: ["Sent the contact form"] };
      return { words: ["Started the contact form"], aside: data.native_fallback ? "opened mail app" : "not sent" };
    case "contact_prompt":
      return { words: ["Saw the contact prompt on ", page] };
    case "ai_llm_telemetry":
      return { words: ["Used the AI assistant"], aside: "usage recorded" };
    case "client_error":
      return { words: ["Hit an error on ", page], aside: "reported to the site" };
    default:
      return { words: [`${nameOf(event_type)} on `, page] };
  }
}

export const plain = (words: Words): string =>
  typeof words === "string" ? words : "code" in words ? words.code : words.strong;
