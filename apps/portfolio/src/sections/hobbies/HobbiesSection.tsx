import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { HOBBIES } from "@/content/hobbies";

export default function HobbiesSection() {
  return (
    <>
      <h1 className="section-title">Hobbies</h1>
      <div className="hobbies-grid">
        {HOBBIES.map(({ title, icon, wide, text, facts }) => (
          <article key={title} className={`hobby-card tilt-card reveal${wide ? " hobby-card--wide" : ""}`}>
            <span className="hobby-glyph" aria-hidden="true">
              <Icon name={icon} />
            </span>
            <h2 className="hobby-title">{title}</h2>
            <p className="hobby-text">{text}</p>
            <ul className="hobby-facts">
              {facts.map((fact) => (
                <li key={fact}>{fact}</li>
              ))}
            </ul>
            <Icon name={icon} className="hobby-watermark" />
          </article>
        ))}
      </div>
      <NextSection to="apps" />
    </>
  );
}
