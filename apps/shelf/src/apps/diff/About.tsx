/** How the page works and where it stops. The limits are the page's of before this one, word for word where they still hold. */
export function About() {
  return (
    <>
      <p>
        Everything happens in this tab. The page declares <code>connect-src &apos;none&apos;</code>, so it cannot make a
        network request even if something in it tried to: no upload, no URL fetch, no analytics. That is the point of
        it. People diff production configs and proprietary source, and pasting either into someone else&apos;s server is
        a poor trade.
      </p>

      <h3>Reading the threads</h3>
      <p>
        A thread joins the lines that belong together. A reworked line has one straight across to what it became. New
        lines start from the point where they were put in, and lines that are gone end in the point where they were.
        Unchanged parts are folded away, and open on a click.
      </p>

      <h3>The engine</h3>
      <p>
        Line differences come from Myers&apos; O(ND) algorithm in its linear-space divide-and-conquer form, written from
        scratch. Before it runs, the shared prefix and suffix are stripped, which collapses the common case (a few
        changed lines in a large file) to a problem of a few lines. Inside a changed pair, the same algorithm runs again
        over tokens to highlight what actually moved. Text to read is compared by whole words.
      </p>
      <p>
        Myers is O(ND) in the <em>edit distance</em>, not the file size, so two large files with little in common are
        expensive. The search is metered; when the meter trips, a histogram diff takes over, anchoring on the rarest
        line the two sides share. That result is good rather than provably minimal, and the page says so when it
        happens. A diff that quietly stopped being minimal is a diff you cannot calibrate against.
      </p>

      <h3>Patches</h3>
      <p>
        The patch this page copies out is a standard unified diff and applies with <code>git apply</code>. The{" "}
        <strong>Patch</strong> view reads the same format: paste <code>git diff</code> output and it is drawn like a
        comparison, one file at a time. A patch that fits the original in Compare can be applied to it there.
      </p>

      <h3>Syntax colour</h3>
      <p>
        One generic lexer handles strings, comments, numbers and a pooled keyword set, rather than a grammar per
        language. It reads well for the C family, JavaScript, Python, Go, Java, SQL, JSON and YAML, and it is knowingly
        wrong about <code>#</code> in a language where that is not a comment. Diff colour always wins over syntax
        colour: the difference is the signal.
      </p>

      <h3>Limits</h3>
      <ul>
        <li>5 MB per side. Larger input is refused rather than silently truncated.</li>
        <li>No three-way merge, no folder or archive comparison.</li>
        <li>
          Text comparison only: two JSON documents that differ just in key order are reported as different. The compare
          step of the <a href="/json">JSON Workbench</a> reads them as data.
        </li>
        <li>
          Nothing is stored unless you turn on <strong>Remember both texts</strong>, and turning it back off deletes
          what was kept.
        </li>
      </ul>
    </>
  );
}
