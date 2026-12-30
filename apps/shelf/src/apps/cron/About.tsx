/** What the page does and where it stops. The limits are the ones it has always stated. */
export function About() {
  return (
    <>
      <p>
        Both tools run in this tab. The page declares <code>connect-src 'none'</code>, so it cannot make a network
        request even if something in it tried to. Nothing you paste — a crontab line from a production box, a pattern
        you are debugging against real log text — leaves the browser.
      </p>

      <h3>The schedule</h3>
      <p>
        Written from scratch against the POSIX crontab format: five fields, with ranges (<code>1-5</code>), steps (
        <code>*/15</code>), lists (<code>1,15,30</code>) and the three-letter names for months and weekdays (
        <code>JAN</code>, <code>MON</code>). The standard macros — <code>@yearly</code>, <code>@annually</code>,{" "}
        <code>@monthly</code>, <code>@weekly</code>, <code>@daily</code>, <code>@midnight</code>, <code>@hourly</code> —
        expand to their five-field forms before anything else looks at them.
      </p>
      <p>
        One rule surprises people: when <em>both</em> day of month and weekday are set to something other than{" "}
        <code>*</code>, POSIX cron runs when <strong>either</strong> matches, not both. That is why{" "}
        <code>0 0 13 * 5</code> means “the 13th, and every Friday”, not “Friday the 13th”.
      </p>

      <h3>The next runs</h3>
      <p>
        The list walks forward from now and stops after five years, which is what bounds an expression like{" "}
        <code>0 0 31 2 *</code> that can never run. A cron expression is <em>wall clock</em>, so the zone is not a
        display setting: changing it reads the schedule against that clock, daylight saving included. That is what makes
        “when does this run on a server in UTC” answerable.
      </p>
      <p>
        On the day the clocks change, a time can be skipped or come twice. Those runs are marked, because schedulers
        differ on them. What is listed is what the common Linux cron does: a job for a set time runs once, and one that
        repeats through the day follows the clock.
      </p>

      <h3>The pattern</h3>
      <p>
        Patterns run through the browser’s own <code>RegExp</code>, so the dialect is exactly JavaScript’s — not PCRE,
        not RE2, not Python’s <code>re</code>. A pattern that works here may still need adjusting for the language you
        are pasting it into, and one that is stopped for taking more than a second is a catastrophic-backtracking
        problem in the pattern rather than in this tool.
      </p>

      <h3>Limits</h3>
      <ul>
        <li>
          Five fields only. A six- or seven-field Quartz expression is named as such rather than rejected with a field
          count, but it is not evaluated.
        </li>
        <li>
          No <code>@reboot</code>: it has no schedule, so there is nothing to show.
        </li>
        <li>
          None of the non-standard extensions — <code>L</code>, <code>W</code>, <code>#</code>, <code>?</code> — which
          Quartz and some cloud schedulers accept but a POSIX crontab does not.
        </li>
        <li>
          The expression with its time zone, and the pattern with its text, are kept in this browser’s storage so the
          page survives a reload. Nothing else is stored, and a share link carries only what is in the fields.
        </li>
      </ul>
    </>
  );
}
