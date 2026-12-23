import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { APP_FILTERS, APPS, type AppCategory, type AppTile } from "@/content/apps";

const TILE_IMAGES = import.meta.glob<string>("@site/*-tile-*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

function tileImage(slug: string, width: 640 | 1280): string {
  const name = `/${slug}-tile-${width}.webp`;
  const path = Object.keys(TILE_IMAGES).find((key) => key.endsWith(name));
  if (!path) throw new Error(`No tile image ${name}`);
  return TILE_IMAGES[path] as string;
}

type Filter = "all" | AppCategory;

const FILTERS: { id: Filter; label: string; count: number }[] = [
  { id: "all", label: "All", count: APPS.length },
  ...APP_FILTERS.map((filter) => ({
    ...filter,
    count: APPS.filter((app) => app.category === filter.id).length,
  })),
];

/** The filter an address asks for ("#apps/dev-tools"). An unknown one shows everything, not an empty shelf. */
function filterFromHash(): Filter {
  const slug = /^#apps\/(.+)$/.exec(window.location.hash)?.[1]?.trim();
  return APP_FILTERS.find(({ id }) => id === slug)?.id ?? "all";
}

function describe(filter: Filter): string {
  if (filter === "all") return `Showing all ${APPS.length} apps.`;
  const { label, count } = FILTERS.find(({ id }) => id === filter) as (typeof FILTERS)[number];
  return `Showing ${count} ${count === 1 ? "app" : "apps"} in ${label}.`;
}

/** The shelf of standalone pages. Each opens in its own tab, outside this app. */
export default function AppsSection() {
  /** Null until the address has been read, which the prerendered page cannot do. */
  const [chosen, setChosen] = useState<Filter | null>(null);
  const filter = chosen ?? "all";

  useEffect(() => {
    const follow = () => setChosen(filterFromHash());
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  function choose(id: Filter): void {
    // There is no "clear" button, so pressing the chosen one again clears it.
    const next = id === filter ? "all" : id;
    setChosen(next);
    // Replaced, not added: Back should leave the shelf, not undo each press.
    window.history.replaceState(null, "", next === "all" ? "#apps" : `#apps/${next}`);
  }

  return (
    <>
      <h1 className="section-title">Apps</h1>
      <div className="app-filter js-only" id="app-filter" role="group" aria-label="Filter apps by category">
        {FILTERS.map(({ id, label, count }) => (
          <button
            key={id}
            type="button"
            className="app-filter-chip"
            data-app-filter={id}
            aria-pressed={id === filter}
            onClick={() => choose(id)}
          >
            {label}
            <span className="app-filter-count">{count}</span>
          </button>
        ))}
      </div>
      {/* Tiles vanishing is something a screen reader cannot notice. */}
      <p className="sr-only" id="app-filter-status" role="status" aria-live="polite">
        {chosen && describe(chosen)}
      </p>
      <div className="app-grid">
        {APPS.map((app) => (
          <Tile key={app.slug} app={app} isShown={filter === "all" || filter === app.category} />
        ))}
      </div>
      <NextSection to="activity" />
    </>
  );
}

function Tile({ app, isShown }: { app: AppTile; isShown: boolean }) {
  const tile = useRef<HTMLAnchorElement>(null);
  // Not in `className`: the reveal adds a class of its own there, which a new value would wipe.
  // The class takes the tile out of the layout, `hidden` out of the accessibility tree.
  useLayoutEffect(() => {
    tile.current?.classList.toggle("is-filtered-out", !isShown);
  }, [isShown]);
  return (
    <a
      ref={tile}
      hidden={!isShown}
      className="app-tile reveal"
      data-app-category={app.category}
      href={`/${app.slug}`}
      target="_blank"
      rel="noopener"
      aria-label={app.openLabel}
    >
      <span className="app-tile-media">
        <picture>
          <source
            type="image/webp"
            srcSet={`${tileImage(app.slug, 640)} 640w, ${tileImage(app.slug, 1280)} 1280w`}
            sizes="(min-width: 1100px) 360px, (min-width: 700px) 45vw, 92vw"
          />
          <img src={tileImage(app.slug, 640)} alt="" width={1200} height={630} loading="lazy" decoding="async" />
        </picture>
      </span>
      <span className="app-tile-body">
        <span className="app-tile-eyebrow">
          <Icon name={app.icon} />
          {app.eyebrow}
        </span>
        <h2 className="app-tile-title">{app.title}</h2>
        <p className="app-tile-text">{app.text}</p>
        <span className="app-tile-traits">
          {app.traits.map((trait) => (
            <span key={trait} className="app-tile-trait">
              {trait}
            </span>
          ))}
        </span>
        <span className="app-tile-cta">
          Open
          <Icon name="arrow-up-right-from-square" />
        </span>
      </span>
    </a>
  );
}
