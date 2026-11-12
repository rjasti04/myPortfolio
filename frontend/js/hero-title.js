import { prefersReducedMotion, supportsHover } from "./config.js";

// The landing view's name. The treatment opened the About hero until #home
// became the landing section and took the identity with it; the CSS class
// names below (`.hero-word`, `.hero-char`) still carry the original prefix and
// are shared, so a second title can opt in by extending this selector.
const HERO_TITLE_SELECTOR = ".home-name";
const STAGGER_STEP_MS = 42;
const ENTRANCE_DURATION_MS = 780;

// How long the entrance will wait on document.fonts.ready before starting
// anyway. Kept well under the CSS failsafe reveal so the animated path wins
// the race in every case where this module is still running.
const FONT_WAIT_CEILING_MS = 300;

/**
 * Concept 2: Kinetic Optical Split & 3D Spring Lock
 * - Semantic structural tokenization (words & characters, preserving wrapping)
 * - 3D Perspective Roll-up with optical de-quantization and spring settling
 * - Interactive 3D Magnetic Tilt with specular accent and elastic proximity pull
 * - Accessible and reduced-motion compliant
 */
export function initHeroTitle() {
  const element = document.querySelector(HERO_TITLE_SELECTOR);
  if (!element) return;

  // `.is-split` is what lifts the CSS hold on the name (`.home-name:not(.is-split)`):
  // until this runs the plain <h1> would paint, then be blanked by the
  // tokenising below and roll in again - the name appearing twice. Every path
  // out of here sets it; a throw in between is covered by the CSS deadline.
  const originalText = element.textContent.trim();
  if (!originalText) {
    element.classList.add("is-split");
    return;
  }

  // Immediate accessible label
  element.setAttribute("aria-label", originalText);

  // If reduced motion is preferred, keep simple layout without transforms
  if (prefersReducedMotion.matches) {
    element.classList.add("is-split");
    return;
  }

  // Tokenize DOM into words and character spans
  element.textContent = "";
  const words = originalText.split(/\s+/);
  const charSpans = [];
  let globalCharIndex = 0;

  words.forEach((word, wordIndex) => {
    if (wordIndex > 0) {
      const spaceSpan = document.createElement("span");
      spaceSpan.className = "hero-word-space";
      spaceSpan.textContent = "\u00A0";
      spaceSpan.setAttribute("aria-hidden", "true");
      element.appendChild(spaceSpan);
    }

    const wordContainer = document.createElement("span");
    wordContainer.className = "hero-word";

    for (const char of word) {
      const charSpan = document.createElement("span");
      charSpan.className = "hero-char";
      charSpan.textContent = char;
      charSpan.setAttribute("aria-hidden", "true");

      const delayMs = globalCharIndex * STAGGER_STEP_MS;
      charSpan.style.setProperty("--stagger-delay", `${delayMs}ms`);

      wordContainer.appendChild(charSpan);
      charSpans.push({
        span: charSpan,
        index: globalCharIndex,
        delayMs,
      });

      globalCharIndex++;
    }

    element.appendChild(wordContainer);
  });

  // The characters now stand in for the plain text, and start at opacity 0.
  element.classList.add("is-split");

  // Start kinetic entrance animation once font rendering is ready
  const startKineticEntrance = () => {
    charSpans.forEach(({ span, delayMs }) => {
      span.classList.add("kinetic-entering");

      const totalTime = delayMs + ENTRANCE_DURATION_MS;
      setTimeout(() => {
        span.classList.remove("kinetic-entering");
        span.classList.add("kinetic-settled");
      }, totalTime);
    });
  };

  // Waiting on fonts.ready alone left the page's only <h1> - and its strongest
  // LCP text candidate - at `opacity: 0` for as long as that promise took to
  // settle, with no ceiling: a cold cache or a font request that never
  // resolves held the name invisible indefinitely. Race it. The fonts are
  // preloaded and `font-display: swap`, so the promise almost always wins and
  // the entrance still starts on settled metrics; when it does not, the name
  // rolls up in a fallback face and reflows, which beats a blank hero.
  //
  // This is the fast path only. The hard backstop is `hero-char-failsafe` in
  // the HERO & TERMINAL PANEL region, which reveals the characters from CSS
  // alone if this function throws between tokenising and here.
  const fontsReady =
    document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  const deadline = new Promise((resolve) => setTimeout(resolve, FONT_WAIT_CEILING_MS));
  Promise.race([fontsReady, deadline]).then(() => {
    setTimeout(startKineticEntrance, 100);
  });

  // Interactive 3D Magnetic Elastic Tilt on Hover
  if (supportsHover.matches) {
    charSpans.forEach(({ span, index }) => {
      let rafId = null;

      const handlePointerMove = (e) => {
        if (!span.classList.contains("kinetic-settled")) return;

        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          const rect = span.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return;

          const relX = (e.clientX - rect.left) / rect.width - 0.5;
          const relY = (e.clientY - rect.top) / rect.height - 0.5;

          const rotX = (-relY * 26).toFixed(2);
          const rotY = (relX * 26).toFixed(2);

          span.classList.remove("is-recovering");
          span.classList.add("is-hovered");
          span.style.transform = `perspective(600px) rotateX(${rotX}deg) rotateY(${rotY}deg) translateZ(14px) scale(1.12)`;

          // Proximity elastic pull on immediate adjacent characters
          if (index > 0) {
            const prev = charSpans[index - 1].span;
            if (prev && prev.classList.contains("kinetic-settled") && !prev.classList.contains("is-hovered")) {
              prev.style.transform = `perspective(600px) rotateX(${rotX * 0.4}deg) rotateY(${rotY * 0.4}deg) translateZ(6px) scale(1.04)`;
            }
          }
          if (index < charSpans.length - 1) {
            const next = charSpans[index + 1].span;
            if (next && next.classList.contains("kinetic-settled") && !next.classList.contains("is-hovered")) {
              next.style.transform = `perspective(600px) rotateX(${rotX * 0.4}deg) rotateY(${rotY * 0.4}deg) translateZ(6px) scale(1.04)`;
            }
          }
        });
      };

      const handlePointerLeave = () => {
        if (rafId) cancelAnimationFrame(rafId);

        span.classList.remove("is-hovered");
        span.classList.add("is-recovering");
        span.style.transform = "perspective(600px) rotateX(0deg) rotateY(0deg) translateZ(0) scale(1)";

        // Reset adjacent characters
        if (index > 0) {
          const prev = charSpans[index - 1].span;
          if (prev && !prev.classList.contains("is-hovered")) {
            prev.classList.add("is-recovering");
            prev.style.transform = "perspective(600px) rotateX(0deg) rotateY(0deg) translateZ(0) scale(1)";
            setTimeout(() => {
              prev.classList.remove("is-recovering");
              if (!prev.classList.contains("is-hovered")) prev.style.transform = "";
            }, 450);
          }
        }
        if (index < charSpans.length - 1) {
          const next = charSpans[index + 1].span;
          if (next && !next.classList.contains("is-hovered")) {
            next.classList.add("is-recovering");
            next.style.transform = "perspective(600px) rotateX(0deg) rotateY(0deg) translateZ(0) scale(1)";
            setTimeout(() => {
              next.classList.remove("is-recovering");
              if (!next.classList.contains("is-hovered")) next.style.transform = "";
            }, 450);
          }
        }

        setTimeout(() => {
          span.classList.remove("is-recovering");
          if (!span.classList.contains("is-hovered")) {
            span.style.transform = "";
          }
        }, 450);
      };

      span.addEventListener("pointermove", handlePointerMove);
      span.addEventListener("pointerleave", handlePointerLeave);
    });
  }
}
