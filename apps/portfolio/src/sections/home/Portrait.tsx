import front380Png from "@site/profile-cutout-380.png";
import front380 from "@site/profile-cutout-380.webp";
import front570Png from "@site/profile-cutout-570.png";
import front570 from "@site/profile-cutout-570.webp";
import back380Png from "@site/profile-cutout-back-380.png";
import back380 from "@site/profile-cutout-back-380.webp";
import back497Png from "@site/profile-cutout-back.png";
import back497 from "@site/profile-cutout-back.webp";
import front900Png from "@site/profile-cutout.png";
import front900 from "@site/profile-cutout.webp";
import { useState } from "react";
import { useIsHydrated } from "@/lib/hydrated";

/** The preload in index.html repeats this. */
const SIZES = "(width <= 900px) min(72vw, 450px), clamp(375px, 40.5vw, 450px)";

/**
 * A photo that turns over. The studio shot (`--back`) is the resting face at
 * every width and the page's largest paint, so it loads first; the outdoor shot
 * waits. Neither photo adds anything to the name beside it, hence the empty alt,
 * and a status line for what a turn shows.
 */
export default function Portrait() {
  const isHydrated = useIsHydrated();
  /** Null until the first turn. */
  const [isTurned, setIsTurned] = useState<boolean | null>(null);
  const [isWanted, setIsWanted] = useState(false);
  return (
    <div className="home-portrait">
      <button
        type="button"
        id="home-portrait-flip"
        className="home-portrait-flip"
        aria-pressed={isTurned === true}
        aria-label="Show a different photo of Rajeev Jasti"
        disabled={!isHydrated}
        onPointerEnter={() => setIsWanted(true)}
        onFocus={() => setIsWanted(true)}
        onClick={() => setIsTurned(!isTurned)}
      >
        <span className="home-portrait-card">
          <span className="home-portrait-face home-portrait-face--front">
            <picture>
              <source srcSet={`${front380} 380w, ${front570} 570w, ${front900} 900w`} sizes={SIZES} type="image/webp" />
              <img
                src={front380Png}
                srcSet={`${front380Png} 380w, ${front570Png} 570w, ${front900Png} 900w`}
                sizes={SIZES}
                alt=""
                className="home-portrait-img"
                width={900}
                height={931}
                fetchPriority={isWanted ? "high" : "low"}
                loading="lazy"
                decoding="async"
              />
            </picture>
          </span>
          <span className="home-portrait-face home-portrait-face--back">
            <picture>
              <source srcSet={`${back380} 380w, ${back497} 497w`} sizes={SIZES} type="image/webp" />
              <img
                src={back380Png}
                srcSet={`${back380Png} 380w, ${back497Png} 497w`}
                sizes={SIZES}
                alt=""
                className="home-portrait-img"
                width={497}
                height={513}
                fetchPriority="high"
                loading="eager"
              />
            </picture>
          </span>
        </span>
      </button>
      <p className="sr-only" role="status" id="home-portrait-status">
        {isTurned !== null && (isTurned ? "Showing the outdoor photo." : "Showing the studio photo.")}
      </p>
    </div>
  );
}
