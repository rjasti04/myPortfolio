/** How the page works and where it stops. The limits are the page's of before this one, word for word where they still hold. */
export function About() {
  return (
    <>
      <p>
        A document goes in at the top. Each step works on what the step above hands it, and the last one holds the
        result. The page declares <code>connect-src &apos;none&apos;</code>, so it cannot make a network request even if
        something in it tried to: no upload, no fetch, no analytics.
      </p>

      <h3>Recipes</h3>
      <p>
        A recipe is the list of steps and their settings, never the document. Save one under a name, or copy a link to
        it. A query or a name you typed into a step is part of the recipe, and so of the link.
      </p>

      <h3>Reading</h3>
      <p>
        Pasted JSON, YAML and CSV are recognised. JSON is checked by the browser&apos;s own <code>JSON.parse</code>, so
        what this page calls valid is exactly what your runtime will. A fault is named by its line and column. The
        repair step fixes only unambiguous things (trailing commas, single quotes, unquoted keys, comments) and reports
        each change it made. It says so when a repair loses something, as with <code>NaN</code>, which JSON cannot hold.
      </p>

      <h3>Query</h3>
      <p>
        Dotted paths with bracket indexing (<code>items[0].id</code>), and a small JSONPath subset including the
        recursive descent <code>$..price</code>. <code>filter(price &gt; 50)</code> is a deliberately narrow comparison
        form, not an expression language, and never <code>eval</code>. A path to one place hands on what is there.
        Anything wider hands on a list.
      </p>

      <h3>Compare</h3>
      <p>
        Both documents are written the same way first, with their keys in order at every depth, and then go through the
        engine of <a href="/diff">the diff checker</a>. <code>{'{"a":1,"b":2}'}</code> and{" "}
        <code>{'{"b":2,"a":1}'}</code> are the same document. The order of a list is left alone, because in JSON it
        means something.
      </p>

      <h3>Limits</h3>
      <ul>
        <li>5 MB per file. A larger one is refused rather than silently cut short.</li>
        <li>
          YAML covers what JSON can express. Anchors, merge keys, tags and multi-document streams are refused, with
          their line. Strings that YAML would read as a boolean, null or number are quoted, so &ldquo;no&rdquo; stays
          the text &ldquo;no&rdquo;.
        </li>
        <li>
          CSV needs a list of objects. Nested objects flatten to dotted columns, and the header is the union of every
          row&apos;s keys. CSV cannot tell null from an empty string. Cells are written as they are, and a spreadsheet
          reads one that starts with <code>=</code>, <code>+</code>, <code>-</code> or <code>@</code> as a formula.
        </li>
        <li>
          TypeScript is inferred from one sample document. A key missing from some items of a list becomes optional. One
          missing from all of them is not there at all.
        </li>
        <li>
          Nothing you paste is stored unless <strong>Remember my document</strong> is on, and turning it off deletes
          what was kept.
        </li>
      </ul>
    </>
  );
}
