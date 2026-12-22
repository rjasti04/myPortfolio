import { Fragment } from "react";
import { Icon } from "@/components/Icon";
import { SKILL_CARDS } from "@/content/skills";

export function Skills() {
  return (
    <div className="skills-section">
      <h2 className="section-title skills-title">Technical skills</h2>
      <div className="skills-carousel no-swipe" data-skills-carousel="">
        <div className="skills-grid">
          {SKILL_CARDS.map((lists) => (
            <div key={lists[0]?.label} className="skill-group glass-light reveal">
              {lists.map(({ icon, label, skills }) => (
                <Fragment key={label}>
                  <h3 className="skill-group-label">
                    <Icon name={icon} /> {label}
                  </h3>
                  <div className="skill-tags">
                    {skills.map((skill) => (
                      <span key={skill} className="skill-tag">
                        {skill}
                      </span>
                    ))}
                  </div>
                </Fragment>
              ))}
            </div>
          ))}
        </div>
        {/* The pause button is not a tab, so it sits outside the tablist. */}
        <div className="skills-carousel-controls">
          <button
            type="button"
            className="skills-carousel-pause js-only"
            id="skills-carousel-pause"
            aria-pressed="false"
            hidden
          >
            <Icon name="pause" />
            <span className="sr-only">Pause the skill carousel</span>
          </button>
          <div className="skills-carousel-dots" role="tablist" aria-label="Skill group navigation" />
        </div>
      </div>
    </div>
  );
}
