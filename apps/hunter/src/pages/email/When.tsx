import { momentOf } from "@/lib/dates";
import { NOT_YET } from "@/domain/mail";

/** A date and time the reader can read, or "Not yet". */
export function When({ iso }: { iso: string | null }) {
  const text = momentOf(iso);
  if (!text || !iso) return <span className="text-soft">{NOT_YET}</span>;
  return <time dateTime={new Date(iso).toISOString()}>{text}</time>;
}
