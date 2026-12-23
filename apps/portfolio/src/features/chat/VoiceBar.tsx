import { type CSSProperties, type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import type { Dictation } from "./dictation";

/** A bar of the wave and the gap after it, as the stylesheet has them. */
const BAR_PITCH_PX = 7;
const MIN_BARS = 12;
const MAX_BARS = 96;

/** Its place delays a bar's pulse, and its height keeps the row from looking like a comb. */
const barStyle = (index: number) =>
  ({
    "--i": index,
    "--h": (0.775 + 0.225 * Math.sin(index * 0.9) * Math.cos(index * 0.35)).toFixed(3),
  }) as CSSProperties;

/** Stands in for a composer's controls while the visitor is dictating. */
export function VoiceBar({ id, dictation }: { id: string; dictation: Dictation }) {
  const { isListening, finish } = dictation;
  const wave = useRef<HTMLDivElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const [bars, setBars] = useState(0);

  useLayoutEffect(() => {
    if (!isListening) return;
    const fitting = Math.floor((wave.current?.clientWidth ?? 0) / BAR_PITCH_PX);
    setBars(Math.max(MIN_BARS, Math.min(MAX_BARS, fitting)));
    // The bar covers the button that had the focus.
    stop.current?.focus();
  }, [isListening]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    finish("cancel");
  };
  return (
    <div className="voice-bar" id={id} hidden={!isListening} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="voice-btn voice-cancel-btn"
        data-voice="cancel"
        aria-label="Cancel voice input"
        title="Cancel"
        onClick={() => finish("cancel")}
      >
        <Icon name="times" />
      </button>
      <div className="voice-wave" aria-hidden="true" ref={wave}>
        {Array.from({ length: bars }, (_, index) => (
          <span key={index} style={barStyle(index)} />
        ))}
      </div>
      <button
        type="button"
        className="voice-btn voice-stop-btn"
        data-voice="stop"
        aria-label="Stop recording"
        title="Stop"
        ref={stop}
        onClick={() => finish("insert")}
      >
        <Icon name="square" />
      </button>
      <button
        type="button"
        className="voice-btn voice-send-btn"
        data-voice="send"
        aria-label="Stop recording and send"
        title="Send"
        onClick={() => finish("send")}
      >
        <Icon name="arrow-up" />
      </button>
    </div>
  );
}
