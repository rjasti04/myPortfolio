import { experience } from "@content/resume.json";
import { Fragment } from "react";
import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { RESUME_FILENAME, RESUME_PDF } from "@/content/profile";

type Job = (typeof experience)[number];

/** The command palette links to these ids, so they follow the résumé's own headings. */
const groupId = (heading: string) =>
  `exp-${heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}`;

export default function ExperienceSection() {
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
      </p>
      <div className="item reveal">
        {experience.map((job) => (
          <JobHistory key={job.company} job={job} />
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

function JobHistory({ job }: { job: Job }) {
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
      {/* Only the first is open: enough to show what is behind the closed ones. */}
      {job.groups.map(({ heading, bullets }, index) => (
        <details key={heading} className="exp-group" id={groupId(heading)} open={index === 0}>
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
      ))}
    </Fragment>
  );
}
