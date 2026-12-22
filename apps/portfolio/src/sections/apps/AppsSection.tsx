import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { APP_FILTERS, APPS, type AppTile } from "@/content/apps";

const TILE_IMAGES = import.meta.glob<string>("@site/*-tile-*.webp", { eager: true, query: "?url", import: "default" });

function tileImage(slug: string, width: 640 | 1280): string {
  const name = `/${slug}-tile-${width}.webp`;
  const path = Object.keys(TILE_IMAGES).find((key) => key.endsWith(name));
  if (!path) throw new Error(`No tile image ${name}`);
  return TILE_IMAGES[path] as string;
}

const FILTERS = [
  { id: "all", label: "All", count: APPS.length },
  ...APP_FILTERS.map((filter) => ({
    ...filter,
    count: APPS.filter((app) => app.category === filter.id).length,
  })),
];

/** The shelf of standalone pages. Each opens in its own tab, outside this app. */
export default function AppsSection() {
  return (
    <>
      <h1 className="section-title">Apps</h1>
      <div className="app-filter js-only" id="app-filter" role="group" aria-label="Filter apps by category">
        {FILTERS.map(({ id, label, count }) => (
          <button key={id} type="button" className="app-filter-chip" data-app-filter={id} aria-pressed={id === "all"}>
            {label}
            <span className="app-filter-count">{count}</span>
          </button>
        ))}
      </div>
      <p className="sr-only" id="app-filter-status" role="status" aria-live="polite" />
      <div className="app-grid">
        {APPS.map((app) => (
          <Tile key={app.slug} app={app} />
        ))}
      </div>
      <NextSection to="activity" />
    </>
  );
}

function Tile({ app }: { app: AppTile }) {
  return (
    <a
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
