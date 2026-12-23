/** Colours code in a reply. It builds text nodes, so nothing in the code can become markup. */

type Kind = "comment" | "string" | "keyword" | "function" | "number";

const JAVASCRIPT =
  /\b(function|const|let|var|return|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|import|export|from|default|class|extends|new|this|async|await|yield|null|undefined|true|false|typeof|instanceof)\b/g;

const KEYWORDS: Record<string, RegExp> = {
  python:
    /\b(def|class|return|import|from|as|if|elif|else|for|while|try|except|finally|raise|with|lambda|yield|async|await|None|True|False|and|or|not|is|in|pass|break|continue)\b/g,
  sql: /\b(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|ON|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|INDEX|PRIMARY|KEY|FOREIGN|REFERENCES|AND|OR|NOT|IN|EXISTS|LIKE|BETWEEN|IS|NULL|AS|COUNT|SUM|AVG|MIN|MAX|CASE|WHEN|THEN|ELSE|END|UNION|ALL|WITH)\b/gi,
  bash: /\b(echo|export|cd|ls|mkdir|rm|chmod|chown|git|curl|wget|python|python3|npm|npx|pip|systemctl|sudo|grep|find|sed|awk|docker|kubectl)\b/g,
  json: /\b(true|false|null)\b/g,
};

const HASH_COMMENT = /#.*$/gm;
const COMMENTS: Record<string, RegExp> = {
  python: HASH_COMMENT,
  bash: HASH_COMMENT,
  sql: /--.*$|\/\*[\s\S]*?\*\//gm,
};

/** In this order: a keyword in a comment is part of the comment. */
const patternsFor = (language: string): [Kind, RegExp][] => [
  ["comment", COMMENTS[language] ?? /\/\/.*$|\/\*[\s\S]*?\*\//gm],
  ["string", /(["'`])(?:(?=(\\?))\2[\s\S])*?\1/g],
  ["keyword", KEYWORDS[language] ?? JAVASCRIPT],
  ["function", /\b[a-zA-Z_]\w*(?=\()/g],
  ["number", /\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g],
];

export function highlight(code: string, language: string): Node[] {
  // Code about this very function, which could not be told from what it writes.
  if (code.includes("___TOKEN_")) return [document.createTextNode(code)];
  const found: { kind: Kind; text: string }[] = [];
  let rest = code;
  for (const [kind, pattern] of patternsFor(language)) {
    // What was found is replaced by a word that no later pattern takes apart.
    rest = rest.replace(pattern, (text) => `___TOKEN_${found.push({ kind, text }) - 1}___`);
  }

  /** A part can hold others that were found before it, such as a string in which a comment seems to begin. */
  const nodesFor = (text: string): Node[] =>
    text.split(/___TOKEN_(\d+)___/).map((part, index) => {
      // Every second one is the number between two pieces of text.
      const token = index % 2 ? found[Number(part)] : undefined;
      if (!token) return document.createTextNode(part);
      const span = document.createElement("span");
      span.className = `token-${token.kind}`;
      span.append(...nodesFor(token.text));
      return span;
    });
  return nodesFor(rest);
}
