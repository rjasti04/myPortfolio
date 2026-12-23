import { type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { navigate } from "@/app/route";
import { Icon } from "@/components/Icon";
import { WIDGET_STARTERS } from "@/content/prompts";
import { useIsHydrated } from "@/lib/hydrated";
import { isTopLayer, pushLayer, removeLayer } from "@/lib/layers";
import { MicButton, SendButton, useAfterTurn } from "./Controls";
import { useDictation } from "./dictation";
import { widgetDraft } from "./draft";
import { activeChat, startNewChat, useHistory } from "./history";
import { loadMessages, startHistory } from "./saved";
import { useStatus } from "./status";
import { Transcript } from "./Transcript";
import { canAsk, isBusy, sendQuestion, useReply } from "./turn";
import { VoiceBar } from "./VoiceBar";
import { closeWidget, openWidget, useIsWidgetOpen } from "./widget";

/** The chat in the corner of every section but the AI page, which shows the same one. */
export default function ChatWidget() {
  const widget = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const isOpen = useIsWidgetOpen();
  const drag = useDrag(widget);

  useSavedChats();
  useEffect(() => {
    const element = widget.current;
    if (!isOpen || !element) return;
    const close = () => {
      closeWidget();
      toggle.current?.focus();
    };
    // The whole widget is what covers the page, so its round button can be reached. Tab stays in the dialog.
    pushLayer(element, close, dialog.current ?? element);
    document.body.classList.add("chat-open");
    input.current?.focus();

    // A dialog on top of the chat, and a click in one that has closed by now, have nothing to do with it.
    const onClick = (event: MouseEvent) => {
      const isElsewhere = !event
        .composedPath()
        .some(
          (target) =>
            target === element ||
            (target instanceof Element && target.matches('[role="dialog"], [role="alertdialog"]')),
        );
      if (isElsewhere && isTopLayer(element)) closeWidget();
    };
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("click", onClick);
      document.body.classList.remove("chat-open");
      removeLayer(element);
    };
  }, [isOpen]);

  return (
    <div className="chat-widget js-only" ref={widget}>
      <div
        className={isOpen ? "chat-dialog" : "chat-dialog hidden"}
        id="chat-dialog"
        role="dialog"
        aria-label="Chat with Rajeev's AI"
        aria-hidden={!isOpen}
        aria-modal={isOpen || undefined}
        ref={dialog}
      >
        <Heading
          onClose={() => {
            closeWidget();
            toggle.current?.focus();
          }}
        />
        <Conversation isOpen={isOpen} />
        <Composer isOpen={isOpen} input={input} />
      </div>
      <button
        type="button"
        className="chat-toggle-btn"
        id="chat-toggle-btn"
        aria-label="Open chat"
        aria-expanded={isOpen}
        ref={toggle}
        onClick={() => {
          if (drag.hasJustEnded()) return;
          if (isOpen) closeWidget();
          else openWidget();
        }}
        {...drag.handlers}
      >
        <Icon name="robot" />
      </button>
    </div>
  );
}

/** This part is on every page, so it is the one that keeps the saved chats up to date. */
function useSavedChats(): void {
  const shown = useHistory()?.view.key;
  useEffect(startHistory, []);
  useEffect(() => {
    if (shown !== undefined) void loadMessages();
  }, [shown]);
}

function Heading({ onClose }: { onClose: () => void }) {
  const status = useStatus();
  const expand = () => {
    closeWidget();
    navigate("ai", () => document.getElementById("ai-page-input")?.focus({ preventScroll: true }));
  };
  return (
    <div className="chat-header">
      <div className="chat-title-group">
        <div className="chat-avatar">
          <Icon name="robot" />
        </div>
        <div className="chat-title">
          <span className="chat-name">Rajeev's AI</span>
          <span className="chat-status" id="chat-status" data-state={status.toLowerCase()}>
            {status}
          </span>
        </div>
      </div>
      <div className="chat-header-actions">
        <button
          type="button"
          className="chat-header-btn"
          id="widget-expand-ai-btn"
          title="Open full AI workspace"
          aria-label="Open full AI workspace"
          onClick={expand}
        >
          <Icon name="arrow-up-right-from-square" />
        </button>
        <button
          type="button"
          className="chat-header-btn"
          id="widget-new-chat-btn"
          title="New chat"
          aria-label="New chat"
          onClick={() => {
            if (!isBusy()) startNewChat();
          }}
        >
          <Icon name="plus" />
        </button>
        <button type="button" className="chat-close-btn" id="chat-close-btn" aria-label="Close chat" onClick={onClose}>
          <Icon name="times" />
        </button>
      </div>
    </div>
  );
}

function send(question: string): void {
  if (!canAsk() || !question.trim()) return;
  widgetDraft.set("");
  void sendQuestion(question.trim());
}

function Conversation({ isOpen }: { isOpen: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const isAnswering = useReply() !== null;
  const history = useHistory();
  const chat = history && activeChat(history);
  const isNew = chat !== null && !chat.messages.length && !chat.remote;
  return (
    <>
      <div
        className="chat-messages"
        id="chat-messages"
        aria-live="polite"
        aria-busy={isAnswering || undefined}
        ref={scroller}
      >
        {/* It is the same chat as on the AI page, so it is only drawn twice while both could be seen. */}
        {isOpen && <Transcript place="widget" scroller={scroller} isOnShow />}
      </div>
      <div
        className="chat-widget-starters"
        id="chat-widget-starters"
        role="group"
        aria-label="Suggested questions"
        hidden={!isNew}
      >
        {WIDGET_STARTERS.map(({ label, prompt }) => (
          <button
            key={label}
            type="button"
            className="chat-widget-starter-chip"
            data-prompt={prompt}
            onClick={() => send(prompt)}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

function Composer({ isOpen, input }: { isOpen: boolean; input: RefObject<HTMLInputElement | null> }) {
  const text = widgetDraft.useValue();
  const isAnswering = useReply() !== null;
  const mic = useRef<HTMLButtonElement>(null);
  const dictation = useDictation((words, isSent) => {
    if (words === null) {
      mic.current?.focus();
      return;
    }
    widgetDraft.set(words);
    input.current?.focus();
    if (isSent) send(words);
  });
  useAfterTurn(() => {
    if (isOpen) input.current?.focus();
  });
  return (
    <form
      className={dictation.isListening ? "chat-input-area is-recording" : "chat-input-area"}
      id="chat-form"
      onSubmit={(event) => {
        event.preventDefault();
        send(text);
      }}
    >
      <input
        type="text"
        id="chat-input"
        className="chat-input"
        placeholder="Ask anything…"
        autoComplete="off"
        aria-label="Message Rajeev's AI"
        required
        readOnly={isAnswering}
        ref={input}
        value={text}
        onChange={(event) => widgetDraft.set(event.target.value)}
      />
      <MicButton id="chat-mic-btn" className="chat-mic-btn" button={mic} dictation={dictation} />
      <SendButton className="chat-send-btn" />
      <VoiceBar id="chat-voice-bar" dictation={dictation} />
    </form>
  );
}

/** A press that moves further than this is a drag, not a click. */
const DRAG_PX = 5;

/** Lets the visitor move the widget out of the way by its button. */
function useDrag(widget: RefObject<HTMLElement | null>) {
  const isHydrated = useIsHydrated();
  const drag = useRef({ x: 0, y: 0, dx: 0, dy: 0, startX: 0, startY: 0, isPressed: false, hasMoved: false }).current;

  const end = (event: PointerEvent<HTMLElement>) => {
    if (!drag.isPressed) return;
    drag.isPressed = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
    event.currentTarget.style.cursor = "";
    if (!drag.hasMoved) return;
    drag.x += drag.dx;
    drag.y += drag.dy;
  };
  return {
    /** The click that ends a drag opens nothing. */
    hasJustEnded: () => {
      const { hasMoved } = drag;
      drag.hasMoved = false;
      return hasMoved;
    },
    handlers: {
      // Without this a finger would scroll the page instead.
      style: isHydrated ? { touchAction: "none" } : undefined,
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        Object.assign(drag, { startX: event.clientX, startY: event.clientY, isPressed: true, hasMoved: false });
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.style.cursor = "grabbing";
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        if (!drag.isPressed || !widget.current) return;
        drag.dx = event.clientX - drag.startX;
        drag.dy = event.clientY - drag.startY;
        drag.hasMoved ||= Math.abs(drag.dx) > DRAG_PX || Math.abs(drag.dy) > DRAG_PX;
        if (!drag.hasMoved) return;
        widget.current.style.transform = `translate(${drag.x + drag.dx}px, ${drag.y + drag.dy}px)`;
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}
