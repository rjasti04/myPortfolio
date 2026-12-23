/**
 * Turns the Markdown of a reply into nodes for the page. The text comes from a model
 * that repeats what visitors paste into it, so it is treated as hostile.
 */
import { copyText } from "@shared/utils/clipboard.ts";
import createPurifier, { type Config } from "dompurify";
import { Marked } from "marked";
import { highlight } from "./highlight";

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const markdown = new Marked({
  renderer: {
    // Plain. The colours and the Copy button are added to what the sanitiser leaves.
    code({ text, lang }) {
      if (!text) return "<pre></pre>";
      const language = escapeHtml((lang ?? "").toLowerCase().trim());
      return `<pre><code class="language-${language}">${escapeHtml(text)}</code></pre>`;
    },
    // The page would fetch an image from wherever the reply names, and the address
    // could carry the conversation out. A link asks first.
    image({ href, text }) {
      return `<a href="${escapeHtml(href)}" rel="noopener noreferrer nofollow">${escapeHtml(text || href || "image")}</a>`;
    },
  },
});

/**
 * What a reply may hold: what Markdown makes, and the little HTML that models write. Of
 * anything else the text stays. So there is nothing that the page would fetch, for the
 * reason above, no form or dialog that looks like the page's own, and no name or role
 * that reaches a part of the page. Even a label does: a click on it presses the button it names.
 */
const RULES = {
  ALLOWED_TAGS: [
    ...["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "div", "span", "details", "summary"],
    ...["ul", "ol", "li", "dl", "dt", "dd", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td"],
    ...["a", "strong", "b", "em", "i", "u", "s", "del", "ins", "mark", "small", "sub", "sup"],
    ...["pre", "code", "kbd", "samp", "var", "abbr", "cite", "q", "time"],
  ],
  // The hook below decides about a class.
  ALLOWED_ATTR: ["href", "rel", "title", "class", "start", "align", "colspan", "rowspan", "open", "lang"],
  ALLOW_ARIA_ATTR: false,
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true as const,
} satisfies Config;

let purifier: ReturnType<typeof createPurifier> | undefined;

/** One of its own, because hooks apply to everything an instance cleans. */
function purify(html: string): DocumentFragment {
  if (!purifier) {
    purifier = createPurifier(window);
    purifier.addHook("uponSanitizeAttribute", (_node, data) => {
      if (data.attrName !== "class") return;
      // The language of code is the only class a reply may have. Any other could be one of the page's.
      const names = data.attrValue.split(/\s+/).filter(Boolean);
      if (!names.every((name) => /^(language-|hljs)/.test(name))) data.keepAttr = false;
    });
  }
  return purifier.sanitize(html, RULES) ?? new DocumentFragment();
}

const COPIED_MS = 1500;

function copyButton(code: HTMLElement): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-copy-btn";
  button.title = "Copy code";
  const icon = document.createElement("i");
  icon.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  const show = (isCopied: boolean) => {
    button.classList.toggle("copied", isCopied);
    icon.className = isCopied ? "fas fa-check" : "fas fa-copy";
    label.textContent = isCopied ? "Copied" : "Copy";
  };
  show(false);
  button.append(icon, " ", label);
  button.addEventListener("click", async () => {
    try {
      await copyText(code.textContent ?? "");
      show(true);
      window.setTimeout(show, COPIED_MS, false);
    } catch (error) {
      console.error("Failed to copy code", error);
    }
  });
  return button;
}

/**
 * Only a block that holds one piece of code and nothing else is finished, so that
 * the button copies what is on screen.
 */
function finishCodeBlock(block: HTMLPreElement): void {
  const given = block.firstElementChild;
  if (block.children.length !== 1 || !(given instanceof HTMLElement) || given.tagName !== "CODE") return;
  // As text: what a browser hides, such as closed <details>, would be copied but not seen.
  const text = given.textContent ?? "";
  const language = [...given.classList].find((name) => name.startsWith("language-"))?.slice("language-".length);
  const code = document.createElement("code");
  if (text && language !== undefined && /^[a-z0-9+#-]{0,20}$/.test(language)) {
    code.className = `highlighted-code lang-${language}`;
    code.append(...highlight(text, language));
  } else {
    code.className = given.className;
    code.textContent = text;
  }
  given.replaceWith(code);
  block.prepend(copyButton(code));
}

export function renderReply(text: string): DocumentFragment {
  try {
    const fragment = purify(markdown.parse(text, { async: false }));
    fragment.querySelectorAll("pre").forEach(finishCodeBlock);
    return fragment;
  } catch (error) {
    // Such as quotes nested a thousand deep. It is stored, so it must not break the page on every visit.
    console.error("A reply could not be rendered:", error);
    const fragment = new DocumentFragment();
    fragment.append(text);
    return fragment;
  }
}
