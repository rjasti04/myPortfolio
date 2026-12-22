import { matches } from "@/lib/media";

const DURATION_MS = 3000;
const FADE_MS = 500;
const PIECES = 100;
const SPREAD_DEGREES = 60;
const COLORS = ["--accent-fill", "--secondary-fill", "--data-fill"];
const FALLBACK_COLOR = "#ef4444";

/** A burst from the middle of the window, over everything and out of the way of the pointer. */
export function throwConfetti(): void {
  if (matches("reducedMotion")) return;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return;
  Object.assign(canvas.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    zIndex: "10001",
  });
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  document.body.append(canvas);

  const pieces = Array.from({ length: PIECES }, () => {
    const angle = (Math.random() - 0.5) * SPREAD_DEGREES * (Math.PI / 180);
    const speed = 5 + Math.random() * 10;
    return {
      x: canvas.width / 2,
      y: canvas.height / 2,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - Math.random() * 5,
      rotation: Math.random() * 360,
      spin: (Math.random() - 0.5) * 10,
      size: 8 + Math.random() * 8,
      color: Math.floor(Math.random() * COLORS.length),
      gravity: 0.3 + Math.random() * 0.2,
    };
  });
  const start = Date.now();

  function draw(): void {
    const elapsed = Date.now() - start;
    if (elapsed > DURATION_MS || !context) {
      canvas.remove();
      return;
    }
    context.clearRect(0, 0, canvas.width, canvas.height);
    // Read on every frame: the theme can change while the pieces fall.
    const theme = getComputedStyle(document.body);
    const colors = COLORS.map((name) => theme.getPropertyValue(name).trim() || FALLBACK_COLOR);
    context.globalAlpha = Math.min(1, (DURATION_MS - elapsed) / FADE_MS);
    for (const piece of pieces) {
      piece.vy = (piece.vy + piece.gravity) * 0.98;
      piece.vx *= 0.98;
      piece.x += piece.vx;
      piece.y += piece.vy;
      piece.rotation += piece.spin;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate((piece.rotation * Math.PI) / 180);
      context.fillStyle = colors[piece.color] ?? FALLBACK_COLOR;
      context.fillRect(-piece.size / 2, -piece.size / 2, piece.size, piece.size / 2);
      context.restore();
    }
    requestAnimationFrame(draw);
  }
  draw();
}
