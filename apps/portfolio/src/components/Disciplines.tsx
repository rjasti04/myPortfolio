import { Fragment } from "react";
import { DISCIPLINES } from "@/content/profile";

/** The line of disciplines Home and About share. */
export function Disciplines({ className }: { className?: string }) {
  return (
    <div className={className ? `hero-kicker ${className}` : "hero-kicker"}>
      {DISCIPLINES.map((name, index) => (
        <Fragment key={name}>
          {index > 0 && (
            <span className="kicker-separator" aria-hidden="true">
              •
            </span>
          )}
          <span>{name}</span>
        </Fragment>
      ))}
    </div>
  );
}
