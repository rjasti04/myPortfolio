/** What the visitor narrows the log to. All of it applies at once. */
import { describeEvent, type Family, familyOf, nameOf, plain, timeOf, type VisitEvent } from "./events";
import { isWithin, type Span } from "./timeline";

export interface Filter {
  query: string;
  families: ReadonlySet<Family>;
  path: string | null;
  /** The time of a bar, not its place: the bars move on as the visit goes on. */
  slice: Span | null;
}

export const ALL: Filter = { query: "", families: new Set(), path: null, slice: null };

export const isFiltering = ({ query, families, path, slice }: Filter): boolean =>
  Boolean(query.trim() || families.size || path !== null || slice);

/** What stands for an event without a path. */
export const pathOf = (path: string | null): string => path || "-";

function textOf(event: VisitEvent): string {
  const { event_type, page_path, event_data } = event;
  const sentence = describeEvent(event).words.map(plain).join("");
  return [nameOf(event_type), page_path, sentence, event_data && JSON.stringify(event_data)].join(" ");
}

export function isMatch(event: VisitEvent, { query, families, path, slice }: Filter): boolean {
  if (families.size && !families.has(familyOf(event))) return false;
  if (path !== null && pathOf(event.page_path) !== path) return false;
  if (slice && !isWithin(timeOf(event), slice)) return false;
  return textOf(event).toLowerCase().includes(query.trim().toLowerCase());
}
