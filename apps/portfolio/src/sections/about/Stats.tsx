import { useEffect, useRef, useState } from "react";
import { STATS, type Stat } from "@/content/stats";
import { matches } from "@/lib/media";
import { animateSpring } from "@/lib/spring";

const COUNT_MS = 900;

export function Stats() {
  return (
    <div className="stats-grid">
      {STATS.map((stat) => (
        <div key={stat.label} className="stat-card glass-light reveal">
          <Counter {...stat} />
          <div className="stat-label">{stat.label}</div>
        </div>
      ))}
    </div>
  );
}

/** Counts up from zero the first time it is scrolled to. */
function Counter({ value, suffix }: Stat) {
  const element = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(value);

  useEffect(() => {
    const counter = element.current;
    if (!counter || matches("reducedMotion")) return;
    const target = Number(value);
    const isWhole = Number.isInteger(target);
    let stop = () => {};

    const pop = () =>
      animateSpring({
        from: 1.15,
        to: 1,
        damping: 18,
        onUpdate: (scale) => {
          counter.style.transform = `scale(${scale})`;
        },
        onDone: () => {
          counter.style.transform = "";
        },
      });

    const count = (start: number) => (now: number) => {
      const progress = Math.min((now - start) / COUNT_MS, 1);
      if (progress === 1) {
        setShown(value);
        stop = pop();
        return;
      }
      const current = target * (1 - (1 - progress) ** 3);
      setShown(isWhole ? String(Math.floor(current)) : current.toFixed(1));
      next(count(start));
    };
    const next = (step: (now: number) => void) => {
      const frame = requestAnimationFrame(step);
      stop = () => cancelAnimationFrame(frame);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        observer.disconnect();
        next((now) => count(now)(now));
      },
      { threshold: 0.45 },
    );
    observer.observe(counter);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [value]);

  return (
    <div className="stat-number" data-target={value} data-suffix={suffix} ref={element}>
      {shown + suffix}
    </div>
  );
}
