import { diffLines } from "@/engines/diff/lines.ts";
import { writePatch } from "@/engines/diff/patch.ts";

/** From this site's own code: the change that gave its tabs their keyboard manners. */
export const SAMPLE_LEFT = `function switchTab(tabId) {
  tabButtons.forEach((btn) => {
    const isTarget = btn.dataset.tab === tabId;
    btn.classList.toggle("active", isTarget);
  });

  panels.forEach((panel, name) => {
    panel.hidden = name !== tabId;
  });
}
`;

export const SAMPLE_RIGHT = `function switchTab(tabId, shouldScroll = false) {
  tabButtons.forEach((btn) => {
    const isTarget = btn.dataset.tab === tabId;
    btn.classList.toggle("active", isTarget);
    btn.setAttribute("aria-selected", String(isTarget));
    // One Tab stop for the set. Arrows move within it.
    btn.tabIndex = isTarget ? 0 : -1;
  });

  panels.forEach((panel, name) => {
    panel.hidden = name !== tabId;
  });

  if (shouldScroll) scrollToActivePanel(tabId);
}
`;

/** Two files, as `git diff` writes them. The first one fits the original above. */
export const SAMPLE_PATCH = `diff --git a/src/tabs.js b/src/tabs.js
${writePatch(diffLines(SAMPLE_LEFT, SAMPLE_RIGHT), { leftLabel: "a/src/tabs.js", rightLabel: "b/src/tabs.js" })}diff --git a/src/tabs.css b/src/tabs.css
--- a/src/tabs.css
+++ b/src/tabs.css
@@ -12,8 +12,7 @@ .tab-btn {
   padding: 0 12px;
   border: 0;
   background: none;
-  outline: none;
 }
 
-.tab-btn.active {
+.tab-btn[aria-selected="true"] {
   font-weight: 600;
`;
