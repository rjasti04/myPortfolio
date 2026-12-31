import styles from "./bracket.module.css";

interface Piece {
  x: number;
  y: number;
  size: number;
  colour: string;
  across: number;
  down: number;
  angle: number;
  turn: number;
}

const PIECES = 150;
const FRAMES = 130;
let running = 0;

/** Rains over the page for two seconds, unless the visitor asked for less motion. */
export function confetti(colours: readonly string[]): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  window.cancelAnimationFrame(running);
  document.querySelector("[data-confetti]")?.remove();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return;
  canvas.dataset.confetti = "";
  canvas.className = styles.confetti!;
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  document.body.append(canvas);

  const spread = (most: number, least = 0) => least + Math.random() * (most - least);
  const pieces = Array.from(
    { length: PIECES },
    (): Piece => ({
      x: spread(canvas.width),
      y: spread(0, -canvas.height),
      size: spread(14, 6),
      colour: colours[Math.floor(Math.random() * colours.length)]!,
      across: spread(2, -2),
      down: spread(9, 4),
      angle: spread(360),
      turn: spread(2, -2),
    }),
  );

  let left = FRAMES;
  const draw = () => {
    if (!left) return canvas.remove();
    left -= 1;
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const piece of pieces) {
      piece.x += piece.across;
      piece.y += piece.down;
      piece.angle += piece.turn;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate((piece.angle * Math.PI) / 180);
      context.fillStyle = piece.colour;
      context.fillRect(-piece.size / 2, -piece.size / 2, piece.size, piece.size / 2);
      context.restore();
    }
    running = window.requestAnimationFrame(draw);
  };
  draw();
}
