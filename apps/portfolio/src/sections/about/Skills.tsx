import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  type TouchEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icon } from "@/components/Icon";
import { SKILL_CARDS } from "@/content/skills";
import { useMedia } from "@/lib/media";
import { useTrackHeight } from "./track-height";

const COUNT = SKILL_CARDS.length;
const AUTOPLAY_MS = 4500;
const SWIPE_PX = 40;

/** A grid of cards, which on a narrow screen becomes a carousel that moves on by itself. */
export function Skills() {
  const isCarousel = useMedia("narrow");
  const isStill = useMedia("reducedMotion");
  const [active, setActive] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  /** The pointer is over it, or a finger on it. */
  const [isHeld, setIsHeld] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  const [wasCarousel, setWasCarousel] = useState(false);
  if (isCarousel && !wasCarousel) setWasCarousel(true);

  const carousel = useRef<HTMLDivElement>(null);
  const isVisible = useIsVisible(carousel);
  const title = useRef<HTMLHeadingElement>(null);
  const track = useRef<HTMLDivElement>(null);
  useTrackHeight(title, track, isCarousel);
  const touchStart = useRef<{ x: number; y: number }>(null);

  const isPlaying = isCarousel && isVisible && !isStill && !isPaused && !isHeld && !hasFocus;
  useEffect(() => {
    if (!isPlaying) return;
    // Starts again with every card, so one chosen by hand stays its full time.
    const timer = window.setTimeout(() => setActive((active + 1) % COUNT), AUTOPLAY_MS);
    return () => window.clearTimeout(timer);
  }, [active, isPlaying]);

  function choose(index: number): number {
    const next = (index + COUNT) % COUNT;
    setActive(next);
    setIsHeld(false);
    return next;
  }

  /** The dots are one Tab stop; the arrow keys move between them. */
  function onDotKey(event: KeyboardEvent<HTMLDivElement>): void {
    const target = {
      ArrowRight: active + 1,
      ArrowLeft: active - 1,
      Home: 0,
      End: COUNT - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const dot = event.currentTarget.children[choose(target)];
    if (dot instanceof HTMLElement) dot.focus();
  }

  function onTouchStart({ touches }: TouchEvent): void {
    const touch = touches[0];
    if (!isCarousel || !touch || touches.length > 1) return;
    touchStart.current = { x: touch.clientX, y: touch.clientY };
    setIsHeld(true);
  }
  function onTouchEnd({ changedTouches }: TouchEvent): void {
    const start = touchStart.current;
    const touch = changedTouches[0];
    touchStart.current = null;
    if (!start || !touch) return;
    setIsHeld(false);
    const x = touch.clientX - start.x;
    if (Math.abs(x) > SWIPE_PX && Math.abs(x) > Math.abs(touch.clientY - start.y)) choose(active + (x < 0 ? 1 : -1));
  }

  function cardClass(index: number): string {
    const card = "skill-group glass-light reveal";
    // Back in the grid, a card has lost the class that revealed it.
    if (!isCarousel) return wasCarousel ? `${card} active` : card;
    if (index === active) return `${card} is-active active`;
    if (index === (active + COUNT - 1) % COUNT) return `${card} is-prev`;
    return index === (active + 1) % COUNT ? `${card} is-next` : card;
  }

  return (
    <div className="skills-section">
      <h2 className="section-title skills-title" ref={title}>
        Technical skills
      </h2>
      <div
        className={isCarousel ? "skills-carousel no-swipe carousel-initialized" : "skills-carousel no-swipe"}
        data-skills-carousel=""
        ref={carousel}
        onMouseEnter={() => setIsHeld(true)}
        onMouseLeave={() => setIsHeld(false)}
        onFocus={() => setHasFocus(true)}
        onBlur={(event) => setHasFocus(event.currentTarget.contains(event.relatedTarget))}
      >
        <div
          className="skills-grid"
          ref={track}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
        >
          {SKILL_CARDS.map((lists, index) => (
            <div
              key={lists[0]?.label}
              className={cardClass(index)}
              aria-hidden={isCarousel ? index !== active : undefined}
            >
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
            // `js-only` hides whatever the stylesheet does not bring back, and it forgets this one.
            className={isCarousel ? "skills-carousel-pause" : "skills-carousel-pause js-only"}
            id="skills-carousel-pause"
            aria-pressed={isPaused}
            hidden={!isCarousel || isStill}
            onClick={() => setIsPaused(!isPaused)}
          >
            <Icon name={isPaused ? "play" : "pause"} />
            {/* The name stays the same: `aria-pressed` says which state it is in. */}
            <span className="sr-only">Pause the skill carousel</span>
          </button>
          <div className="skills-carousel-dots" role="tablist" aria-label="Skill group navigation" onKeyDown={onDotKey}>
            {isCarousel &&
              SKILL_CARDS.map((lists, index) => (
                <button
                  key={lists[0]?.label}
                  type="button"
                  role="tab"
                  className={index === active ? "skills-carousel-dot is-active" : "skills-carousel-dot"}
                  aria-label={`Show skill group ${index + 1} of ${COUNT}`}
                  aria-selected={index === active}
                  tabIndex={index === active ? 0 : -1}
                  onClick={() => choose(index)}
                />
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function watchTab(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** Whether the element is on screen, in a tab the visitor is looking at. */
function useIsVisible(element: RefObject<HTMLElement | null>): boolean {
  const [isOnScreen, setIsOnScreen] = useState(false);
  const isTabVisible = useSyncExternalStore(
    watchTab,
    () => !document.hidden,
    () => false,
  );
  useEffect(() => {
    if (!element.current) return;
    const observer = new IntersectionObserver((entries) => setIsOnScreen(entries.at(-1)?.isIntersecting ?? false), {
      threshold: 0.1,
      rootMargin: "50px",
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element]);
  return isOnScreen && isTabVisible;
}
