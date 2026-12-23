import { Fragment, type RefObject, useEffect } from "react";
import { matches, useMedia } from "@/lib/media";
import { type Conversation, isStub } from "./conversation";
import { activeChat, type ChatView, isBlank, openChat, useHistory } from "./history";
import { BotMessage, LoadingNotice, MessageActions, NoteMessage, Notice } from "./Messages";
import { countQuestions, useReply } from "./turn";

interface TranscriptProps {
  /** The two show the same chat. The one in the corner has no room for the controls below a reply. */
  place: "page" | "widget";
  scroller: RefObject<HTMLElement | null>;
  isOnShow: boolean;
}

export function Transcript({ place, scroller, isOnShow }: TranscriptProps) {
  const history = useHistory();
  // A chat is entered at its end. A blank one has only a beginning.
  useEffect(() => {
    if (isOnShow && !isBlank()) goToEnd(scroller.current, "instant");
  }, [scroller, isOnShow]);
  if (!history) return null;
  // Another chat is another transcript, and so is the same one opened again.
  return (
    <Messages key={history.view.key} place={place} scroller={scroller} chat={activeChat(history)} view={history.view} />
  );
}

/** A reader this close to the end is following along. */
const FOLLOWING_PX = 150;

function goToEnd(
  scroller: HTMLElement | null,
  behavior: ScrollBehavior = matches("reducedMotion") ? "auto" : "smooth",
) {
  scroller?.scrollTo({ top: scroller.scrollHeight, behavior });
}

interface MessagesProps {
  place: "page" | "widget";
  scroller: RefObject<HTMLElement | null>;
  chat: Conversation;
  view: ChatView;
}

function Messages({ place, scroller, chat, view }: MessagesProps) {
  const { messages } = chat;
  const reply = useReply();
  const isAnswering = reply !== null;
  const questions = countQuestions(chat);
  const lastText = reply?.text ?? messages.at(-1)?.text;

  // A question or a note is what the visitor just caused, so it comes into view.
  useEffect(() => {
    if (questions + view.notes.length) goToEnd(scroller.current);
  }, [scroller, questions, view.notes.length]);
  useEffect(() => {
    if (isAnswering) goToEnd(scroller.current);
  }, [scroller, isAnswering]);
  // A reply grows for a while. It does not take the page away from somebody who is reading further up.
  useEffect(() => {
    const element = scroller.current;
    if (!lastText || !element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOWING_PX) goToEnd(element);
  }, [scroller, lastText]);

  const notesAfter = (count: number) =>
    view.notes
      // A message that was taken back can leave a note behind one that is gone.
      .filter(({ after }) => Math.min(after, messages.length) === count)
      .map((note, index) => <NoteMessage key={`note-${count}-${index}`} note={note} />);

  if (view.loadError) return <Notice text={view.loadError} onRetry={() => openChat(chat.id)} />;
  if (isStub(chat)) return <LoadingNotice />;

  // A chat only grows at its end, so the place is what tells its messages apart. A reply that is still
  // coming in has the place it will keep, or its bubble would be made twice.
  const items = messages.map(({ text, sender }, index) => (
    <Fragment key={index}>
      {sender === "user" ? (
        <div className="chat-message user">{text}</div>
      ) : (
        <BotMessage text={text}>{place === "page" && <MessageActions text={text} />}</BotMessage>
      )}
      {notesAfter(index + 1)}
    </Fragment>
  ));
  if (reply && !reply.text) items.push(<Typing key="typing" />);
  if (reply?.hasBegun) {
    items.push(
      <Fragment key={messages.length}>
        <BotMessage text={reply.text} isStreaming />
      </Fragment>,
    );
  }
  return (
    <>
      {place === "widget" && view.wasEmpty && <BotMessage text="Ask about Rajeev's work, or anything else." />}
      {notesAfter(0)}
      {items}
    </>
  );
}

function Typing() {
  const isStill = useMedia("reducedMotion");
  return (
    <div
      className="chat-message bot typing-indicator"
      role="status"
      aria-live="polite"
      aria-label="Assistant is responding"
    >
      {isStill ? (
        "Replying…"
      ) : (
        <div className="thinking-container">
          <span className="thinking-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="thinking-label">Thinking…</span>
        </div>
      )}
    </div>
  );
}
