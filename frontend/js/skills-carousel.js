import { prefersReducedMotion } from "./config.js";

// Carousel configuration constants
const MOBILE_QUERY = "(max-width: 640px)";
const AUTOPLAY_MS = 4500;
const SWIPE_THRESHOLD = 40;

export function initSkillsCarousel() {
  const carousel = document.querySelector("[data-skills-carousel]");
  if (!carousel) return;

  const track = carousel.querySelector(".skills-grid");
  const slides = Array.from(track.querySelectorAll(".skill-group"));
  if (!slides.length) return;

  // Wait for next frame to ensure DOM is fully rendered and painted
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      initCarouselLogic(carousel, track, slides);
    });
  });
}

function initCarouselLogic(carousel, track, slides) {
  const dotsContainer = carousel.querySelector(".skills-carousel-dots");
  const pauseBtn = carousel.querySelector(".skills-carousel-pause");
  const mq = window.matchMedia(MOBILE_QUERY);

  let activeIdx = 0;
  let autoplayTimer = null;
  let visible = false;
  let isMobile = mq.matches;
  let reduceMotion = prefersReducedMotion.matches;
  // Latched by the visitor, not by a transient hover. Autoplay only ever
  // paused while the pointer was over the carousel or focus was inside it -
  // and this runs ONLY on the phone layout, where there is no hover to give.
  // A reader had no way to stop the slide moving under them (WCAG 2.2.2).
  let userPaused = false;

  const dots = slides.map((_, i) => {
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "skills-carousel-dot";
    dot.setAttribute("role", "tab");
    dot.setAttribute("aria-label", `Show skill group ${i + 1} of ${slides.length}`);
    // Roving tabindex: the tablist is one Tab stop, and the arrow keys below
    // move within it. Set here as well as in render() because render() only
    // runs on the phone layout.
    dot.tabIndex = i === activeIdx ? 0 : -1;
    dot.addEventListener("click", () => {
      goTo(i);
      restartAutoplay();
    });
    dotsContainer.appendChild(dot);
    return dot;
  });

  // The tablist keyboard pattern: Left/Right step and wrap, Home/End jump. Each
  // selects like a click does (restarting autoplay) and focuses the new tab.
  dotsContainer.addEventListener("keydown", (e) => {
    const n = slides.length;
    let target;
    if (e.key === "ArrowRight") target = activeIdx + 1;
    else if (e.key === "ArrowLeft") target = activeIdx - 1;
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = n - 1;
    else return;
    e.preventDefault();
    goTo(target);
    restartAutoplay();
    dots[activeIdx].focus();
  });

  function render() {
    const n = slides.length;
    const prevI = (activeIdx - 1 + n) % n;
    const nextI = (activeIdx + 1) % n;
    slides.forEach((slide, i) => {
      slide.classList.remove("is-active", "is-prev", "is-next", "active");
      if (i === activeIdx) {
        slide.classList.add("is-active", "active");
      } else if (i === prevI) {
        slide.classList.add("is-prev");
      } else if (i === nextI) {
        slide.classList.add("is-next");
      }
      slide.setAttribute("aria-hidden", i === activeIdx ? "false" : "true");
    });
    dots.forEach((d, i) => {
      const active = i === activeIdx;
      d.classList.toggle("is-active", active);
      d.setAttribute("aria-selected", active ? "true" : "false");
      d.tabIndex = active ? 0 : -1;
    });
  }

  function resetClasses() {
    slides.forEach((slide) => {
      slide.classList.remove("is-active", "is-prev", "is-next", "active");
      slide.removeAttribute("aria-hidden");
    });
    dots.forEach((d) => d.classList.remove("is-active"));
    track.style.height = "";
    track.style.minHeight = "";
  }

  function updateTrackHeight() {
    if (!isMobile) {
      track.style.height = "";
      track.style.minHeight = "";
      return;
    }
    let maxHeight = 0;
    slides.forEach((slide) => {
      const label = slide.querySelector(".skill-group-label");
      const tags = slide.querySelector(".skill-tags");
      const labelH = label ? label.offsetHeight : 28;
      const tagsH = tags ? tags.scrollHeight : 100;
      // padding-top (14px) + label + label-margin (10px) + tags + padding-bottom (56px) + borders/buffer (12px)
      const totalH = labelH + tagsH + 92;
      if (totalH > maxHeight) maxHeight = totalH;
    });
    maxHeight = Math.max(maxHeight, 320);
    track.style.height = `${maxHeight}px`;
    track.style.minHeight = `${maxHeight}px`;
  }

  function goTo(idx) {
    const n = slides.length;
    activeIdx = ((idx % n) + n) % n;
    render();
  }

  function startAutoplay() {
    stopAutoplay();
    if (userPaused) return;
    if (!isMobile || !visible || reduceMotion || carousel.matches(":focus-within")) return;
    autoplayTimer = window.setInterval(() => goTo(activeIdx + 1), AUTOPLAY_MS);
  }

  /** Shows the control only where autoplay can actually run, and reflects state. */
  function syncPauseBtn() {
    if (!pauseBtn) return;
    pauseBtn.hidden = !isMobile || reduceMotion;
    // A toggle button states its state once: the name stays "Pause the skill
    // carousel" and aria-pressed says whether it is paused. Changing the name
    // too made a screen reader announce "Resume ..., pressed" - the action
    // and the state contradicting each other (weekly audit 20261122-U3).
    // Only the glyph swaps, for sighted users.
    pauseBtn.setAttribute("aria-pressed", String(userPaused));
    const icon = pauseBtn.querySelector("i");
    if (icon) icon.className = userPaused ? "fas fa-play" : "fas fa-pause";
  }

  if (pauseBtn) {
    pauseBtn.addEventListener("click", () => {
      userPaused = !userPaused;
      syncPauseBtn();
      if (userPaused) stopAutoplay();
      else startAutoplay();
    });
  }

  function stopAutoplay() {
    if (autoplayTimer !== null) {
      window.clearInterval(autoplayTimer);
      autoplayTimer = null;
    }
  }

  function restartAutoplay() {
    if (!isMobile) return;
    startAutoplay();
  }

  let startX = null;
  let startY = null;
  let deltaX = 0;
  let horizontal = false;

  track.addEventListener(
    "touchstart",
    (e) => {
      if (!isMobile || e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      deltaX = 0;
      horizontal = false;
      stopAutoplay();
    },
    { passive: true },
  );

  track.addEventListener(
    "touchmove",
    (e) => {
      if (startX === null) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!horizontal && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) {
        horizontal = true;
      }
      deltaX = dx;
    },
    { passive: true },
  );

  track.addEventListener("touchend", () => {
    if (startX === null) return;
    if (horizontal && Math.abs(deltaX) > SWIPE_THRESHOLD) {
      if (deltaX < 0) goTo(activeIdx + 1);
      else goTo(activeIdx - 1);
    }
    startX = null;
    startY = null;
    deltaX = 0;
    horizontal = false;
    startAutoplay();
  });

  carousel.addEventListener("mouseenter", stopAutoplay);
  carousel.addEventListener("mouseleave", startAutoplay);
  carousel.addEventListener("focusin", stopAutoplay);
  carousel.addEventListener("focusout", startAutoplay);

  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          visible = entry.isIntersecting;
          if (visible && isMobile) {
            // Ensure carousel is initialized when becoming visible
            if (!carousel.classList.contains("carousel-initialized")) {
              carousel.classList.add("carousel-initialized");
              // Force reflow to ensure CSS is applied
              void carousel.offsetHeight;
              render();
            }
            startAutoplay();
          } else {
            stopAutoplay();
          }
        });
      },
      { threshold: 0.1, rootMargin: "50px" },
    );
    io.observe(carousel);
  } else {
    visible = true;
    if (isMobile) startAutoplay();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopAutoplay();
    else startAutoplay();
  });

  function onMqChange(e) {
    isMobile = e.matches;
    syncPauseBtn();
    if (isMobile) {
      carousel.classList.add("carousel-initialized");
      void carousel.offsetHeight;
      goTo(activeIdx);
      updateTrackHeight();
      startAutoplay();
    } else {
      stopAutoplay();
      resetClasses();
      carousel.classList.remove("carousel-initialized");
    }
  }

  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onMqChange);
  } else if (typeof mq.addListener === "function") {
    mq.addListener(onMqChange);
  }

  function onMotionChange(e) {
    reduceMotion = e.matches;
    syncPauseBtn();
    if (reduceMotion) stopAutoplay();
    else startAutoplay();
  }

  if (typeof prefersReducedMotion.addEventListener === "function") {
    prefersReducedMotion.addEventListener("change", onMotionChange);
  } else if (typeof prefersReducedMotion.addListener === "function") {
    prefersReducedMotion.addListener(onMotionChange);
  }

  window.addEventListener(
    "resize",
    () => {
      if (isMobile) updateTrackHeight();
    },
    { passive: true },
  );

  syncPauseBtn();

  if (isMobile) {
    carousel.classList.add("carousel-initialized");
    // Force reflow to ensure CSS classes are applied before render
    void carousel.offsetHeight;
    render();
    updateTrackHeight();
    startAutoplay();
  }
}
