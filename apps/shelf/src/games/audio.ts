/**
 * A small Web Audio synth: the arcade ships no sound files. The context is made
 * on the first note rather than at once, so it is born inside the key press or
 * tap that asked for it; one made earlier starts suspended and stays silent.
 */
import { readMuted, writeMuted } from "./scores.ts";

/** A major pentatonic scale, the steps that cannot sound wrong together. */
const PENTATONIC = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];

const midiToHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

interface Tone {
  duration?: number;
  type?: OscillatorType;
  gain?: number;
  delay?: number;
}

export interface Audio {
  readonly isMuted: boolean;
  /** Turns sound off or on, keeps the choice, and returns whether it is now off. */
  toggleMuted(): boolean;
  /** A short confirmation: a piece locking, a tile merging. */
  blip(semitone?: number): void;
  /** A perfect Stack drop. A streak walks up the scale. */
  perfect(step?: number): void;
  /** Lines cleared, a milestone. */
  fanfare(): void;
  /** Falling, so it reads as a loss without a harsh buzz. */
  gameOver(): void;
}

export function createAudio(): Audio {
  let context: AudioContext | null = null;
  let isMuted = readMuted();

  function ready(): AudioContext | null {
    if (isMuted) return null;
    if (context) {
      // The browser can suspend a context that was fine a moment ago, when the tab went to the background.
      if (context.state === "suspended") context.resume().catch(() => {});
      return context;
    }
    const Context =
      window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return null;
    try {
      context = new Context();
    } catch {
      return null;
    }
    return context;
  }

  /** One tone with a short ramp at each end: a bare oscillator clicks. */
  function tone(hz: number, { duration = 0.16, type = "square", gain = 0.06, delay = 0 }: Tone = {}) {
    const audio = ready();
    if (!audio) return;
    const startAt = audio.currentTime + delay;
    const oscillator = audio.createOscillator();
    const amplitude = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(hz, startAt);
    amplitude.gain.setValueAtTime(0, startAt);
    amplitude.gain.linearRampToValueAtTime(gain, startAt + 0.012);
    amplitude.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
    oscillator.connect(amplitude).connect(audio.destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + duration + 0.02);
  }

  return {
    get isMuted() {
      return isMuted;
    },
    toggleMuted() {
      isMuted = !isMuted;
      writeMuted(isMuted);
      if (isMuted && context) context.suspend().catch(() => {});
      return isMuted;
    },
    blip(semitone = 0) {
      tone(midiToHz(69 + semitone), { duration: 0.1, gain: 0.05 });
    },
    perfect(step = 0) {
      const root = 60 + PENTATONIC[Math.min(step, PENTATONIC.length - 1)]!;
      tone(midiToHz(root), { duration: 0.22, type: "triangle", gain: 0.07 });
      tone(midiToHz(root + 7), { duration: 0.26, type: "triangle", gain: 0.045, delay: 0.045 });
    },
    fanfare() {
      [0, 4, 7, 12].forEach((offset, i) => {
        tone(midiToHz(72 + offset), { duration: 0.2, type: "triangle", gain: 0.05, delay: i * 0.06 });
      });
    },
    gameOver() {
      [12, 7, 3, 0].forEach((offset, i) => {
        tone(midiToHz(60 + offset), { duration: 0.28, type: "sawtooth", gain: 0.045, delay: i * 0.1 });
      });
    },
  };
}
