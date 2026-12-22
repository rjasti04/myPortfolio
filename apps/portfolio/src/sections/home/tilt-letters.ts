const TILT_DEG = 26;
/** How much of the tilt the letters beside the one under the pointer take. */
const NEIGHBOUR_SHARE = 0.4;
const RECOVERY_MS = 450;

const transform = (x: number, y: number, z: number, scale: number) =>
  `perspective(600px) rotateX(${x}deg) rotateY(${y}deg) translateZ(${z}px) scale(${scale})`;

const isHovered = (letter: HTMLElement) => letter.classList.contains("is-hovered");

/** Lets each letter lean towards the pointer, once it has come in, and pull the ones beside it along. */
export function tiltLetters(letters: HTMLElement[]): () => void {
  const stop = new AbortController();
  const { signal } = stop;
  const neighbours = (index: number) =>
    [letters[index - 1], letters[index + 1]].filter((letter) => letter && !isHovered(letter)) as HTMLElement[];

  letters.forEach((letter, index) => {
    let frame = 0;
    letter.addEventListener(
      "pointermove",
      ({ clientX, clientY }) => {
        if (!letter.classList.contains("kinetic-settled")) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const { left, top, width, height } = letter.getBoundingClientRect();
          if (!width || !height) return;
          const x = (0.5 - (clientY - top) / height) * TILT_DEG;
          const y = ((clientX - left) / width - 0.5) * TILT_DEG;
          letter.classList.remove("is-recovering");
          letter.classList.add("is-hovered");
          letter.style.transform = transform(x, y, 14, 1.12);
          for (const neighbour of neighbours(index)) {
            if (!neighbour.classList.contains("kinetic-settled")) continue;
            neighbour.style.transform = transform(x * NEIGHBOUR_SHARE, y * NEIGHBOUR_SHARE, 6, 1.04);
          }
        });
      },
      { signal },
    );
    letter.addEventListener(
      "pointerleave",
      () => {
        cancelAnimationFrame(frame);
        letter.classList.remove("is-hovered");
        for (const released of [letter, ...neighbours(index)]) recover(released);
      },
      { signal },
    );
  });

  return () => stop.abort();
}

function recover(letter: HTMLElement): void {
  letter.classList.add("is-recovering");
  letter.style.transform = transform(0, 0, 0, 1);
  window.setTimeout(() => {
    letter.classList.remove("is-recovering");
    if (!isHovered(letter)) letter.style.transform = "";
  }, RECOVERY_MS);
}
