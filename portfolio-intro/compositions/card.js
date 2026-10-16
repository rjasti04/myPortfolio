(function () {
  window.__timelines = window.__timelines || {};
  const cardTl = gsap.timeline({ paused: true });

  // Initial States
  gsap.set("#cardWrapper", {
    opacity: 0,
    scale: 0.86,
    y: 65,
    rotateX: 10,
    transformOrigin: "center center"
  });
  gsap.set("#cardAmbient", { opacity: 0, scale: 0.9 });
  gsap.set("#beamPath", { strokeDashoffset: 3200, opacity: 0 });
  gsap.set("#badgeSystem", { opacity: 0, y: -16 });
  gsap.set("#badgeEdition", { opacity: 0, y: -16 });
  gsap.set("#kicker", { opacity: 0, x: -24 });
  gsap.set("#titleName", { opacity: 0, y: 35, scale: 0.96 });
  gsap.set("#roleText", { opacity: 0, y: 20 });
  gsap.set(".tech-pill", { opacity: 0, scale: 0.88, y: 15 });
  gsap.set("#footerUrl", { opacity: 0, x: -16 });
  gsap.set("#footerMetrics", { opacity: 0, x: 16 });
  gsap.set("#shimmer", { x: 0 });

  // Sequence (0.0s - 7.0s)

  // Card Smooth Entrance Animation
  cardTl.to(
    "#cardWrapper",
    {
      opacity: 1,
      scale: 1,
      y: 0,
      rotateX: 0,
      duration: 1.6,
      ease: "power3.out"
    },
    0.3
  );

  // Ambient Shadow Bloom
  cardTl.to(
    "#cardAmbient",
    {
      opacity: 1,
      scale: 1,
      duration: 1.8,
      ease: "power2.out"
    },
    0.5
  );

  // Glowing Border Beam Circuit Animation
  cardTl.to(
    "#beamPath",
    {
      opacity: 1,
      duration: 0.4,
      ease: "power1.in"
    },
    0.6
  );
  cardTl.to(
    "#beamPath",
    {
      strokeDashoffset: 0,
      duration: 3.2,
      ease: "power2.inOut"
    },
    0.6
  );

  // Shimmer light sweep across glass surface
  cardTl.to(
    "#shimmer",
    {
      x: 2120,
      duration: 2.0,
      ease: "power2.inOut"
    },
    1.0
  );

  // Header Badges Reveal
  cardTl.to(
    ["#badgeSystem", "#badgeEdition"],
    {
      opacity: 1,
      y: 0,
      duration: 0.7,
      stagger: 0.12,
      ease: "back.out(1.4)"
    },
    0.9
  );

  // Kicker Reveal
  cardTl.to(
    "#kicker",
    {
      opacity: 1,
      x: 0,
      duration: 0.6,
      ease: "power3.out"
    },
    1.1
  );

  // Main Title Reveal (Name)
  cardTl.to(
    "#titleName",
    {
      opacity: 1,
      y: 0,
      scale: 1,
      duration: 1.0,
      ease: "power4.out"
    },
    1.3
  );

  // Role Text Reveal
  cardTl.to(
    "#roleText",
    {
      opacity: 1,
      y: 0,
      duration: 0.8,
      ease: "power3.out"
    },
    1.7
  );

  // Staggered Tech Tags Reveal
  cardTl.to(
    ".tech-pill",
    {
      opacity: 1,
      scale: 1,
      y: 0,
      duration: 0.6,
      stagger: 0.08,
      ease: "back.out(1.5)"
    },
    2.0
  );

  // Footer Elements Reveal
  cardTl.to(
    ["#footerUrl", "#footerMetrics"],
    {
      opacity: 1,
      x: 0,
      duration: 0.8,
      stagger: 0.1,
      ease: "power2.out"
    },
    2.4
  );

  // Subtle Cinematic Drift & Pulsing during hold (2.5s - 7.0s)
  cardTl.to(
    "#cardWrapper",
    {
      scale: 1.018,
      y: -8,
      duration: 4.5,
      ease: "sine.inOut"
    },
    2.5
  );

  cardTl.to(
    "#cardAmbient",
    {
      opacity: 0.85,
      scale: 1.05,
      duration: 3.5,
      yoyo: true,
      repeat: 1,
      ease: "sine.inOut"
    },
    2.8
  );

  window.__timelines["card"] = cardTl;
  cardTl.seek(0);
})();
