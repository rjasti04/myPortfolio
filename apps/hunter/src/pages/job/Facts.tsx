import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { sponsorsQuery } from "@/api/queries";
import type { FitDetail, JobDetail } from "@/api/types";
import { payOf, sponsorText, viaLabel } from "@/domain/detail";
import { employerLabel, humanize, label, SPONSOR_MATCHES, vendorLabel, WORKPLACE_TYPES } from "@/domain/labels";
import { Tag } from "@/ui/Tag";

const PARTS = [
  ["title", "Title"],
  ["skills", "Skills"],
  ["seniority", "Seniority"],
  ["location", "Location"],
] as const satisfies [keyof FitDetail, string][];

/** What is known about the job. What is not known is left out. */
export function Facts({ id, detail: { application, posting } }: { id: string; detail: JobDetail }) {
  // Only a help: without it, the page says nothing about sponsorship.
  const { data } = useQuery(sponsorsQuery(id));
  const sponsors = data?.data_loaded ? data : null;
  const pay = payOf(posting);
  const fit = application.fit_score;
  const parts = PARTS.flatMap(([key, name]) => {
    const part = posting.fit_detail?.[key];
    return part ? [{ name, ...part }] : [];
  });
  const missing = posting.fit_detail?.skills?.missing ?? [];
  const facts: [string, ReactNode][] = [
    ["Location", posting.locations.join("; ")],
    ["Workplace", posting.workplace_type && label(WORKPLACE_TYPES, posting.workplace_type)],
    ["Type", posting.employment_type && humanize(posting.employment_type.toLowerCase())],
    ["Pay", pay],
    [
      "Source",
      <>
        {[viaLabel(posting), application.target && vendorLabel(application.target)].filter(Boolean).join(" · ")}
        <span className="block text-soft">{employerLabel(posting) || employerLabel(application)}</span>
      </>,
    ],
    ["Fit", fit !== null && `${Math.round(fit)} of 100`],
    ["H-1B record", sponsors && label(SPONSOR_MATCHES, sponsors.match)],
  ];
  const known = facts.filter(([, value]) => value);

  return (
    <>
      <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3">
        {known.map(([name, value]) => (
          <div key={name} className="min-w-0 max-w-full">
            <dt className="text-xs text-faint">{name}</dt>
            <dd className="text-sm font-medium [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {(parts.length > 0 || sponsors) && (
        <details className="mt-3 text-sm">
          <summary className="w-fit rounded font-semibold text-brand-text">
            {!sponsors
              ? "Why this fit"
              : parts.length
                ? "Why this fit, and what the H-1B record says"
                : "What the H-1B record says"}
          </summary>
          <div className="mt-3 grid max-w-4xl gap-5 rounded-lg bg-panel p-4 sm:p-5 md:grid-cols-2">
            {parts.length > 0 && (
              <div>
                <h2 className="mb-2 text-base font-bold">Fit score</h2>
                <ul className="space-y-1.5">
                  {parts.map(({ name, points, max }) => (
                    <li key={name} className="grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-3">
                      {name}
                      <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-line">
                        <span className="block h-full bg-brand" style={{ width: `${(points / max) * 100}%` }} />
                      </span>
                      <span className="text-right tabular-nums">
                        {points} <span className="text-faint">of {max}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {missing.length > 0 && (
                  <>
                    <p className="mt-3 mb-1.5">It asks for these, and your skills do not list them:</p>
                    <ul className="flex flex-wrap gap-1.5">
                      {missing.map((skill) => (
                        <li key={skill}>
                          <Tag>{skill}</Tag>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            {sponsors && (
              <div>
                <h2 className="mb-2 text-base font-bold">H-1B sponsorship</h2>
                <p>
                  {label(SPONSOR_MATCHES, sponsors.match)}. {sponsorText(sponsors)}
                </p>
                <p className="mt-2 text-xs text-soft">{sponsors.disclaimer}</p>
              </div>
            )}
          </div>
        </details>
      )}
    </>
  );
}
