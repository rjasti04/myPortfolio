import { lazy, Suspense, useState } from "react";
import { Disciplines } from "@/components/Disciplines";
import { Icon } from "@/components/Icon";
import { SectionLink } from "@/components/SectionLink";
import { GITHUB_URL, LINKEDIN_URL, RESUME_FILENAME, RESUME_PDF } from "@/content/profile";

// Prerendered, so the first paint waits for neither. Their code can come after it.
const HeroName = lazy(() => import("./HeroName"));
const Portrait = lazy(() => import("./Portrait"));

/** Stateless, like App: rendering it again before those two have loaded would drop their markup. */
export function HomeSection() {
  return (
    <>
      <div className="home-hero">
        <div className="home-hero-ambient" aria-hidden="true" />
        <div className="home-hero-beam" aria-hidden="true" />
        <div className="home-hero-shimmer" aria-hidden="true" />
        <Suspense fallback={null}>
          <Portrait />
        </Suspense>
        <div className="home-intro">
          <p className="home-greeting">Hello, I'm</p>
          <Suspense fallback={null}>
            <HeroName />
          </Suspense>
          <p className="home-role">Principal Data Engineer</p>
          <Disciplines className="home-kicker" />
          <div className="home-actions">
            <SectionLink to="about" className="nav-cta home-btn home-btn--outline" data-spring-hover="">
              About me
            </SectionLink>
            <span className="home-resume">
              <SectionLink to="resume" id="home-resume-section" className="nav-cta home-resume-view">
                Résumé
              </SectionLink>
              <a
                href={RESUME_PDF}
                download={RESUME_FILENAME}
                id="home-resume-download"
                className="home-resume-download"
                aria-label="Download résumé (PDF)"
                title="Download résumé (PDF)"
              >
                <Icon name="arrow-down" />
              </a>
            </span>
          </div>
          <HomeIcons />
        </div>
      </div>
    </>
  );
}

/** Grouped by where each one goes: inside the site, away from it, and nowhere. */
function HomeIcons() {
  const [status, setStatus] = useState("");

  async function shuffle() {
    const { shuffleColors } = await import("@/lib/theme/shuffle");
    const { primary, secondary, accent } = shuffleColors();
    setStatus(
      `Theme randomized. Primary ${primary}, secondary ${secondary}, highlight ${accent}. ` +
        "Open the palette panel and press Apply to keep it, or reload the page to restore the saved theme.",
    );
  }

  return (
    <>
      <div className="home-socials">
        <SectionLink
          to="contact"
          className="home-social nav-cta"
          title="Contact"
          aria-label="Go to the contact section"
        >
          <Icon name="envelope" />
        </SectionLink>
        <SectionLink to="ai" className="home-social nav-cta" title="Ask my AI" aria-label="Ask my AI">
          <Icon name="robot" />
        </SectionLink>
        <span className="home-socials-divider" aria-hidden="true" />
        <ProfileLink name="LinkedIn" icon="linkedin-in" href={LINKEDIN_URL} />
        <ProfileLink name="GitHub" icon="github" href={GITHUB_URL} />
        <span className="home-socials-divider js-only" aria-hidden="true" />
        <button
          type="button"
          className="home-social home-social--action js-only"
          id="home-theme-shuffle"
          title="Randomize colors"
          aria-label="Randomize colors"
          onClick={() => void shuffle()}
        >
          <Icon name="wand-magic-sparkles" />
        </button>
      </div>
      <p className="sr-only" role="status" id="home-theme-status">
        {status}
      </p>
    </>
  );
}

function ProfileLink({ name, icon, href }: { name: string; icon: string; href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="home-social"
      title={`${name} (opens in a new tab)`}
      aria-label={`${name} profile (opens in a new tab)`}
    >
      <Icon name={icon} set="fab" />
    </a>
  );
}
