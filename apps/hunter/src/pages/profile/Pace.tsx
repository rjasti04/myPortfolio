import { useId } from "react";
import type { AutomationStatus, Profile } from "@/api/types";
import { pacePreview } from "@/domain/automation";
import { DAYS, ghostHint, isActiveDay, NO_ACTIVE_DAY, NUMBER_RULES, timeZones, withDay } from "@/domain/profile";
import { Check } from "@/ui/Check";
import { Panel } from "@/ui/Panel";
import { ChoiceControl, type Editing, SubHead, TextControl } from "./fields";

export const FIRST_DAY = "pace-day-0";

interface PaceProps {
  editing: Editing;
  profile: Profile;
  status: AutomationStatus | null;
  /** No day is ticked, and Save was pressed. */
  hasNoDay: boolean;
}

/** The no-reply and follow-up windows, the pace and the per-company limits, and the next slot. */
export function Pace({ editing, profile, status, hasNoDay }: PaceProps) {
  const { form, edit } = editing;
  const id = useId();
  const zones = timeZones(form.text.pace_timezone);
  const number = (name: keyof typeof NUMBER_RULES, label: string, hint?: string) => (
    <TextControl editing={editing} name={name} label={label} type="number" rule={NUMBER_RULES[name]} hint={hint} />
  );

  return (
    <Panel title="Pace & budget" id="pace">
      <div className="grid gap-6 px-4 pb-5 sm:px-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {number("ghost_after_days", "Mark as no reply after (days)", ghostHint(profile))}
          {number(
            "follow_up_after_days",
            "Suggest a follow-up after (days)",
            "Home lists a follow-up draft this many days after you apply. 1 to 60.",
          )}
        </div>
        <section aria-labelledby={`${id}-limits`} className="grid gap-4">
          <SubHead id={`${id}-limits`}>Pace and limits</SubHead>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {number("pace_max_per_day", "Applications per day")}
            {number("pace_min_interval_minutes", "Minutes between applications")}
            <TextControl editing={editing} name="pace_active_start_min" label="Active from" type="time" />
            <TextControl editing={editing} name="pace_active_end_min" label="Active until" type="time" />
            {zones ? (
              <ChoiceControl
                editing={editing}
                name="pace_timezone"
                label="Time zone"
                options={zones.map((zone): [string, string] => [zone, zone])}
              />
            ) : (
              <TextControl
                editing={editing}
                name="pace_timezone"
                label="Time zone"
                hint='An IANA time zone, e.g. "America/New_York".'
              />
            )}
            {number("per_company_cap_30d", "Applications per company in 30 days")}
            {number("max_open_per_company", "Open applications per company")}
            {number("max_ready_backlog", "Ready-to-submit backlog")}
          </div>
          <fieldset className="min-w-0" aria-describedby={hasNoDay ? `${id}-days-problem` : undefined}>
            <legend className="mb-1 text-sm font-semibold">Active days</legend>
            <div className="flex flex-wrap gap-x-5">
              {DAYS.map((day, bit) => (
                <Check
                  key={day}
                  id={bit === 0 ? FIRST_DAY : undefined}
                  name="pace_active_days"
                  value={String(1 << bit)}
                  checked={isActiveDay(form.pace_active_days, bit)}
                  aria-invalid={(hasNoDay && bit === 0) || undefined}
                  onChange={(event) =>
                    edit({ pace_active_days: withDay(form.pace_active_days, bit, event.target.checked) })
                  }
                  label={day}
                />
              ))}
            </div>
            {hasNoDay && (
              <p id={`${id}-days-problem`} role="alert" className="mt-1 text-sm font-semibold text-bad-text">
                {NO_ACTIVE_DAY}
              </p>
            )}
          </fieldset>
          <div id="pace-preview" className="grid gap-0.5 text-sm text-soft">
            {pacePreview(status, profile).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </section>
      </div>
    </Panel>
  );
}
