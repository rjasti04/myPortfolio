import { useId } from "react";
import type { AutomationStatus, Profile } from "@/api/types";
import { LATER_TITLE, type ModeChoice, modeChoices } from "@/domain/automation";
import { REWRITE_LEVELS, rewriteLevelLabel } from "@/domain/labels";
import { COVER_LETTERS, FORMATS, NUMBER_RULES } from "@/domain/profile";
import { Check } from "@/ui/Check";
import { Panel } from "@/ui/Panel";
import { Tag } from "@/ui/Tag";
import { Automation } from "./Automation";
import { ChoiceControl, type Editing, SubHead, TextControl } from "./fields";

export const modeId = (mode: string) => `mode-${mode}`;

const LEVELS = Object.keys(REWRITE_LEVELS).map((level): [string, string] => [level, rewriteLevelLabel(level)]);

interface HowProps {
  editing: Editing;
  profile: Profile;
  status: AutomationStatus | null;
  onMode: (mode: string) => void;
  askTerms: (mode: string | null, isAgain?: boolean) => Promise<boolean>;
}

/**
 * The master switch, automatic submission, the mode, the rewrite level, cover letters and the
 * fit score, and how many jobs come in. The mode and the settings are saved with the form.
 */
export function HowHunterWorks({ editing, profile, status, onMode, askTerms }: HowProps) {
  const { form, edit } = editing;
  const id = useId();
  const { now, later } = modeChoices(profile.available_modes, Boolean(status?.worker_enabled));

  const row = (choice: ModeChoice) => (
    <Check
      key={choice.mode}
      type="radio"
      id={modeId(choice.mode)}
      name="apply_mode"
      value={choice.mode}
      checked={form.apply_mode === choice.mode}
      disabled={choice.isDisabled}
      onChange={() => onMode(choice.mode)}
      label={
        <span className="inline-flex flex-wrap items-center gap-2 font-semibold">
          {choice.label}
          {choice.mark && <Tag>{choice.mark}</Tag>}
        </span>
      }
      hint={choice.description}
    />
  );

  return (
    <Panel title="How Hunter works" id="automation">
      <div className="grid gap-6 px-4 pb-5 sm:px-5">
        <Check
          id="job-checking"
          name="job_checking_enabled"
          checked={form.job_checking_enabled}
          onChange={(event) => edit({ job_checking_enabled: event.target.checked })}
          label={<strong>Check for new jobs (Master switch)</strong>}
          hint="When ON, Hunter monitors email alerts and searches for new postings. When OFF, automatic job checking is stopped."
        />
        <Automation status={status} profile={profile} askTerms={askTerms} />
        <fieldset className="min-w-0">
          <legend className="font-bold">Mode</legend>
          <div className="mt-1 grid gap-1">{now.map(row)}</div>
          {later.length > 0 && (
            <div role="group" aria-labelledby={`${id}-later`} className="mt-3 rounded-md bg-inset px-3 py-2">
              <p id={`${id}-later`} className="text-sm font-semibold text-soft">
                {LATER_TITLE}
              </p>
              <div className="grid gap-1">{later.map(row)}</div>
            </div>
          )}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <ChoiceControl
            editing={editing}
            name="default_rewrite_level"
            label="Rewrite level"
            options={LEVELS}
            hint="How far Hunter may change your resume for a posting."
          />
          <ChoiceControl
            editing={editing}
            name="preferred_format"
            label="Preferred resume format"
            options={FORMATS}
            hint="Default format when generating tailored resumes."
          />
          <ChoiceControl editing={editing} name="cover_letter_mode" label="Cover letters" options={COVER_LETTERS} />
          <TextControl
            editing={editing}
            name="auto_min_fit_score"
            label="Minimum fit score for Auto (strong fits)"
            type="number"
            rule={NUMBER_RULES.auto_min_fit_score}
            hint="0 to 100. Auto (strong fits) submits only jobs that score at least this."
          />
        </div>
        <section aria-labelledby={`${id}-intake`} className="grid gap-3">
          <SubHead id={`${id}-intake`}>Job intake</SubHead>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <TextControl
              editing={editing}
              name="jobs_per_day_searches"
              label="Jobs per day from searches"
              type="number"
              rule={NUMBER_RULES.jobs_per_day_searches}
              hint="Max new postings captured per day from board searches (1 to 50)."
            />
            <TextControl
              editing={editing}
              name="jobs_per_day_alerts"
              label="Jobs per day from email alerts"
              type="number"
              rule={NUMBER_RULES.jobs_per_day_alerts}
              hint="0 to 50; 0 turns alert capture off."
            />
            <TextControl
              editing={editing}
              name="enrich_batch_size"
              label="Auto-fill batch size"
              type="number"
              rule={NUMBER_RULES.enrich_batch_size}
              hint="How many applications the manual Auto-fill button processes per click."
            />
          </div>
          <Check
            name="auto_enrich_enabled"
            checked={form.auto_enrich_enabled}
            onChange={(event) => edit({ auto_enrich_enabled: event.target.checked })}
            label={<strong>Auto-fill details automatically</strong>}
            hint="When ON, Hunter automatically queries LinkedIn for missing details right after capturing new postings, with periodic retries."
          />
        </section>
      </div>
    </Panel>
  );
}
