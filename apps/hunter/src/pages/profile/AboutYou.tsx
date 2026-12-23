import { Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import {
  ABOUT_FIELDS,
  countryChoices,
  HINTS,
  LINKS_HINT,
  MAX_REGIONS,
  MAX_SKILLS,
  REGIONS_CAP,
  REGIONS_HINT,
  regionChoices,
  SKILL_LEVELS,
  SKILL_RULES,
  skillNeedsName,
  skillsCap,
} from "@/domain/profile";
import { Button } from "@/ui/Button";
import { Field, Select, TextArea, TextInput } from "@/ui/Field";
import { MultiSelect } from "@/ui/MultiSelect";
import { Panel } from "@/ui/Panel";
import { type Editing, TextControl } from "./fields";
import { newSkill, type Skill } from "./form";

/** Identity, contact, address, links, where the user applies and the skills they have. */
export function AboutYou({ editing }: { editing: Editing }) {
  const { form, problem } = editing;
  const id = useId();
  const regions = regionChoices(form.regions);

  return (
    <Panel title="About you" id="about">
      <div className="grid gap-6 px-4 pb-5 sm:px-5">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {ABOUT_FIELDS.map(([name, label, type, autoComplete]) => (
            <TextControl
              key={name}
              editing={editing}
              name={name}
              label={label}
              type={type}
              autoComplete={autoComplete}
              hint={HINTS[name]}
            />
          ))}
          <Field label="Country" problem={problem("country")}>
            {(control) => (
              <Select
                {...control}
                name="country"
                autoComplete="country"
                value={form.text.country}
                options={countryChoices(form.text.country)}
                onPick={(value) => editing.setText("country", value)}
              />
            )}
          </Field>
        </div>
        <Field label="Links" hint={LINKS_HINT} problem={problem("links")}>
          {(control) => (
            <TextArea
              {...control}
              name="links"
              rows={3}
              className="max-w-2xl"
              value={form.text.links}
              onChange={(event) => editing.setText("links", event.target.value)}
            />
          )}
        </Field>
        <fieldset className="min-w-0">
          <legend id={`${id}-regions`} className="font-bold">
            Where you apply
          </legend>
          <p id={`${id}-regions-hint`} className="mb-2 text-sm text-soft">
            {REGIONS_HINT}
          </p>
          <MultiSelect
            labelledBy={`${id}-regions`}
            describedBy={[`${id}-regions-hint`, problem("regions") && `${id}-regions-problem`]
              .filter(Boolean)
              .join(" ")}
            groups={[
              { label: "Regions", options: regions.groups },
              { label: "Countries", options: regions.countries },
            ]}
            picked={form.regions}
            onPick={(picked) => editing.edit({ regions: picked })}
            max={MAX_REGIONS}
            placeholder="Choose places"
            searchLabel="Search places by name or code"
            capHint={REGIONS_CAP}
            isInvalid={Boolean(problem("regions"))}
          />
          {problem("regions") && (
            <p id={`${id}-regions-problem`} role="alert" className="mt-1 text-sm font-semibold text-bad-text">
              {problem("regions")}
            </p>
          )}
        </fieldset>
        <Skills editing={editing} />
      </div>
    </Panel>
  );
}

/** Rows of name, years and level, at most 200. A wholly blank row is left out, not refused. */
function Skills({ editing }: { editing: Editing }) {
  const { form, edit, problem } = editing;
  const id = useId();
  const [focusOn, setFocusOn] = useState<number | "add" | null>(null);
  const isFull = form.skills.length >= MAX_SKILLS;

  useEffect(() => {
    if (focusOn === null) return;
    const target =
      focusOn === "add"
        ? document.getElementById(`${id}-add`)
        : document.querySelector<HTMLElement>(`[data-skill="${focusOn}"]`);
    target?.focus();
    setFocusOn(null);
  }, [focusOn, id]);

  const change = (key: number, patch: Partial<Skill>) =>
    edit({ skills: form.skills.map((row) => (row.key === key ? { ...row, ...patch } : row)) });

  const add = () => {
    if (isFull) return;
    const row = newSkill();
    edit({ skills: [...form.skills, row] });
    setFocusOn(row.key);
  };

  const remove = (key: number) => {
    const at = form.skills.findIndex((row) => row.key === key);
    const rest = form.skills.filter((row) => row.key !== key);
    edit({ skills: rest });
    setFocusOn((rest[at] ?? rest[at - 1])?.key ?? "add");
  };

  return (
    <fieldset className="min-w-0">
      <legend className="font-bold">Skills inventory</legend>
      <p className="text-sm text-soft">
        The skills you have, with your years and level. Hunter tailors your resume from them.
      </p>
      {form.skills.length > 0 && (
        <ul className="mt-2">
          {form.skills.map((row) => {
            const name = row.name.trim() || "this skill";
            return (
              <li
                key={row.key}
                className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-x-3 gap-y-2 border-t border-line py-3 sm:grid-cols-[minmax(0,1fr)_6rem_10rem_auto]"
              >
                <Field label="Skill" problem={problem(`skill:${row.key}:name`)} className="col-span-2 sm:col-span-1">
                  {(control) => (
                    <TextInput
                      {...control}
                      data-skill={row.key}
                      name="skill_name"
                      autoComplete="off"
                      maxLength={SKILL_RULES.name.maxLength}
                      required={skillNeedsName(row)}
                      value={row.name}
                      onChange={(event) => change(row.key, { name: event.target.value })}
                    />
                  )}
                </Field>
                <Field label="Years" problem={problem(`skill:${row.key}:years`)}>
                  {(control) => (
                    <TextInput
                      {...control}
                      type="number"
                      name="skill_years"
                      inputMode="decimal"
                      min={SKILL_RULES.years.min}
                      max={SKILL_RULES.years.max}
                      step={SKILL_RULES.years.step}
                      value={row.years}
                      onChange={(event) => change(row.key, { years: event.target.value })}
                    />
                  )}
                </Field>
                <Field label="Level">
                  {(control) => (
                    <Select
                      {...control}
                      name="skill_level"
                      value={row.level}
                      options={SKILL_LEVELS}
                      onPick={(level) => change(row.key, { level })}
                    />
                  )}
                </Field>
                <Button
                  look="quiet"
                  icon={Trash2}
                  className="justify-self-start text-bad-text hover:bg-bad-tint"
                  aria-label={`Remove ${name}`}
                  onClick={() => remove(row.key)}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button id={`${id}-add`} icon={Plus} disabled={isFull} aria-describedby={`${id}-cap`} onClick={add}>
          Add skill
        </Button>
        <p id={`${id}-cap`} className="text-sm text-soft">
          {skillsCap(form.skills.length)}
        </p>
      </div>
    </fieldset>
  );
}
