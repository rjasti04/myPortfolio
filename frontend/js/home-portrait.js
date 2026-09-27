// The landing portrait is a two-sided card. It rests on the studio shot at
// every width; clicking it rotates the outdoor shot into view, and clicking
// again turns it back. Everything about the turn itself is CSS - this module
// owns the state bit and the two things CSS cannot do: enabling a control that
// must not exist without JS, and saying out loud what changed.

// What #home-portrait-status announces after each flip. The two faces are both
// `alt=""` in the markup, because neither photograph carries information the
// name beside it does not, so this is the only place a screen reader is told
// that anything happened at all. Same pattern as the theme shuffle's status
// line two columns over.
const FACE_ANNOUNCEMENTS = {
  front: "Showing the outdoor photo.",
  back: "Showing the studio photo.",
};

export function initHomePortrait() {
  const flipButton = document.getElementById("home-portrait-flip");
  if (!flipButton) return;

  const status = document.getElementById("home-portrait-status");
  // The face behind the turn. The card rests on the studio (`--back`) face -
  // see "The card rests on the STUDIO face" in styles.css - so the outdoor
  // (`--front`) one is what a click brings round.
  const hiddenImage = flipButton.querySelector(".home-portrait-face--front img");

  // The markup ships this button `disabled`, so a page without JS never offers
  // a control that cannot work - it is not focusable and screen readers do not
  // announce it as actionable. This line is the whole of the upgrade.
  flipButton.disabled = false;

  // The hidden face is `fetchpriority="low"` so it queues behind the LCP,
  // which is right until someone actually reaches for it. The first hover or
  // focus is the earliest honest signal that a click is coming, and
  // re-prioritising there is the difference between a turn that lands on a
  // photograph and one that lands on nothing. Costs a property write, and only
  // if the image has not already arrived on its own.
  let warmed = false;
  const warmHiddenFace = () => {
    if (warmed) return;
    warmed = true;
    if (hiddenImage && !hiddenImage.complete) hiddenImage.fetchPriority = "high";
  };

  flipButton.addEventListener("pointerenter", warmHiddenFace, { once: true });
  flipButton.addEventListener("focus", warmHiddenFace, { once: true });

  flipButton.addEventListener("click", () => {
    warmHiddenFace();

    // `aria-pressed` is the state, not a mirror of it: the CSS selector that
    // rotates the card reads this same attribute, so there is one source of
    // truth and no class to fall out of step with it. It means "turned from
    // rest", and rest is the studio face, so pressed shows the outdoor one.
    const turned = flipButton.getAttribute("aria-pressed") !== "true";
    flipButton.setAttribute("aria-pressed", String(turned));

    if (status) {
      status.textContent = turned
        ? FACE_ANNOUNCEMENTS.front
        : FACE_ANNOUNCEMENTS.back;
    }
  });
}
