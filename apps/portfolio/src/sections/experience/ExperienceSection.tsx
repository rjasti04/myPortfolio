import { experience } from "@content/resume.json";
import { Fragment, useCallback, useEffect, useState } from "react";
import { previewResume } from "@/app/resume";
import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { RESUME_FILENAME, RESUME_PDF } from "@/content/profile";
import { useIsHydrated } from "@/lib/hydrated";

type Job = (typeof experience)[number];

/** The command palette links to these ids, so they follow the résumé's own headings. */
const groupId = (heading: string) =>
  `exp-${heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}`;

const GROUP_IDS = experience.flatMap((job) => job.groups.map(({ heading }) => groupId(heading)));

interface GroupState {
  open: ReadonlySet<string>;
  setOpen: (id: string, isOpen: boolean) => void;
}

/** Which groups are open. Only the first is at the start: enough to show what is behind the closed ones. */
function useGroups() {
  const [open, setOpenIds] = useState<ReadonlySet<string>>(() => new Set(GROUP_IDS.slice(0, 1)));
  const setOpen = useCallback((id: string, isOpen: boolean) => {
    setOpenIds((ids) => new Set(GROUP_IDS.filter((other) => (other === id ? isOpen : ids.has(other)))));
  }, []);
  const setAll = (isOpen: boolean) => setOpenIds(new Set(isOpen ? GROUP_IDS : []));

  // An address can name a group ("#exp-devops-infrastructure").
  useEffect(() => {
    const follow = () => setOpen(window.location.hash.slice(1), true);
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [setOpen]);

  return { open, setOpen, setAll };
}

export default function ExperienceSection() {
  const isHydrated = useIsHydrated();
  const { open, setOpen, setAll } = useGroups();
  const isAllOpen = open.size === GROUP_IDS.length;
  const toggleLabel = isAllOpen ? "Collapse all" : "Expand all";

  return (
    <>
      <h1 className="section-title">Experience</h1>
      <p className="section-actions">
        <a
          href={RESUME_PDF}
          target="_blank"
          rel="noopener noreferrer"
          className="btn"
          id="resume-pdf-view"
          data-spring-hover=""
          onClick={previewResume}
        >
          <Icon name="file-lines" />
          View resume
        </a>
        <a
          href={RESUME_PDF}
          download={RESUME_FILENAME}
          target="_blank"
          rel="noopener noreferrer"
          className="link-action"
          id="resume-pdf-download"
        >
          <Icon name="download" />
          Download PDF
        </a>
        {isHydrated && (
          <button
            type="button"
            className="exp-toggle-all"
            aria-label={toggleLabel}
            title={toggleLabel}
            aria-expanded={isAllOpen}
            onClick={() => setAll(!isAllOpen)}
          >
            <Icon name="chevron-down" />
          </button>
        )}
      </p>
      <div className="item reveal">
        {experience.map((job) => (
          <JobHistory key={job.company} job={job} groups={{ open, setOpen }} />
        ))}
        <dl className="item-tags">
          {experience
            .flatMap((job) => job.tagGroups)
            .map(({ label, tags }) => (
              <div key={label} className="tag-group">
                <dt>{label}</dt>
                <dd>
                  {tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </dd>
              </div>
            ))}
        </dl>
      </div>
      <NextSection to="hobbies" />
    </>
  );
}

function JobHistory({ job, groups }: { job: Job; groups: GroupState }) {
  return (
    <Fragment>
      <div className="item-header">
        <span className="item-date">{job.dateRange}</span>
        <span className="item-badge">{job.location}</span>
      </div>
      <h2>{job.company}</h2>
      <div className="experience-roles">
        {job.roles.map(({ title, period }) => (
          <div key={title} className="role-entry">
            <span className="role-title">{title}</span>
            <span className="role-period">({period})</span>
          </div>
        ))}
      </div>
      {job.groups.map(({ heading, bullets }) => (
        <Group key={heading} heading={heading} bullets={bullets} groups={groups} />
      ))}
    </Fragment>
  );
}

function Group({ heading, bullets, groups }: { heading: string; bullets: string[]; groups: GroupState }) {
  const id = groupId(heading);
  return (
    <details
      className="exp-group"
      id={id}
      open={groups.open.has(id)}
      onToggle={(event) => groups.setOpen(id, event.currentTarget.open)}
      onFocus={(event) => {
        // The Tab key opens a group when it reaches the heading, and the command
        // palette focuses the group itself. A press focuses the heading as well, but
        // is left to the browser: it would close a group that this had just opened.
        const isPress = event.target !== event.currentTarget && !event.target.matches(":focus-visible");
        if (!isPress) groups.setOpen(id, true);
      }}
    >
      <summary className="exp-group-summary">
        <h3 className="item-bullets-group">{heading}</h3>
        <span className="exp-group-count">{bullets.length}</span>
      </summary>
      <ul className="item-bullets">
        {bullets.map((bullet) => (
          <li key={bullet}>{bullet}</li>
        ))}
      </ul>
    </details>
  );
}
