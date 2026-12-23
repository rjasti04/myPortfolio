import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Icon } from "@/components/Icon";
import { type Conversation, groupByPeriod } from "@/features/chat/conversation";
import { changeChat, openChat, startNewChat, useHistory } from "@/features/chat/history";
import { deleteAllChats, deleteChat } from "@/features/chat/saved";
import { isBusy, useReply } from "@/features/chat/turn";
import { useIsHydrated } from "@/lib/hydrated";

/** From this many chats on, there is a field to search them. */
const SEARCHABLE = 4;

interface HistoryRailProps {
  isHidden: boolean;
  closeButton: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  /** Something was chosen, so a rail that covers the chat is in the way. */
  onChosen: () => void;
}

export function HistoryRail({ isHidden, closeButton, onClose, onChosen }: HistoryRailProps) {
  const newChat = useRef<HTMLButtonElement>(null);
  const isAnswering = useReply() !== null;
  const isHydrated = useIsHydrated();
  const conversations = useHistory()?.conversations ?? [];
  const [search, setSearch] = useState("");
  const word = search.trim().toLowerCase();
  const found = word ? conversations.filter(({ title }) => title.toLowerCase().includes(word)) : conversations;
  // Closed, it is only narrow, so it has to be taken from the keyboard and from screen readers as well.
  const closed = isHydrated ? { inert: isHidden, "aria-hidden": isHidden } : {};
  return (
    <aside className="ai-sidebar" id="ai-sidebar" aria-label="Chat history" {...closed}>
      <div className="ai-sidebar-header">
        <button
          type="button"
          className="new-chat-btn"
          id="new-chat-btn"
          data-spring-hover=""
          disabled={isAnswering}
          ref={newChat}
          onClick={() => {
            startNewChat();
            onChosen();
          }}
        >
          <Icon name="plus" />
          <span>New chat</span>
        </button>
        <button
          type="button"
          className="ai-close-btn"
          id="sidebar-close-btn"
          aria-label="Close chat history"
          aria-controls="ai-sidebar"
          aria-expanded={isHydrated ? !isHidden : true}
          ref={closeButton}
          onClick={onClose}
        >
          <Icon name="chevron-left" />
        </button>
      </div>
      <div
        className={conversations.length >= SEARCHABLE || word ? "ai-sidebar-search" : "ai-sidebar-search hidden"}
        id="ai-sidebar-search-container"
      >
        <div className="sidebar-search-wrapper">
          <Icon name="search" className="search-icon" />
          <input
            type="search"
            id="sidebar-search-input"
            className="sidebar-search-input"
            placeholder="Search chats"
            aria-label="Search chats"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>
      <div className="ai-sidebar-history" id="ai-sidebar-history">
        {groupByPeriod(found).map(([period, chats]) => (
          <div key={period} className="ai-history-group">
            <p className="ai-history-group-label">{period}</p>
            {chats.map((chat) => (
              <Row key={chat.id} chat={chat} onOpened={onChosen} onRemoved={() => newChat.current?.focus()} />
            ))}
          </div>
        ))}
        {word && !found.length && (
          <div className="ai-history-empty">
            <Icon name="file-lines" />
            No chats match that search.
          </div>
        )}
      </div>
      <div className="ai-sidebar-footer">
        <button type="button" className="btn-clear" id="clear-all-btn" onClick={() => void deleteAllChats()}>
          <Icon name="trash-alt" />
          <span>Delete all chats</span>
        </button>
      </div>
    </aside>
  );
}

interface RowProps {
  chat: Conversation;
  onOpened: () => void;
  onRemoved: () => void;
}

function Row({ chat, onOpened, onRemoved }: RowProps) {
  const isActive = useHistory()?.view.id === chat.id;
  const [mode, setMode] = useState<"row" | "menu" | "rename">("row");
  const row = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const isMenuOpen = mode === "menu";

  useEffect(() => {
    if (!isMenuOpen) return;
    const onClick = ({ target }: MouseEvent) => {
      if (target instanceof Node && !row.current?.contains(target)) setMode("row");
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [isMenuOpen]);

  /** Back to the plain row, with the focus on one of its buttons. */
  const leave = (button: RefObject<HTMLButtonElement | null>) => {
    flushSync(() => setMode("row"));
    button.current?.focus();
  };
  const rename = (name: string) => {
    if (name && name !== chat.title) changeChat(chat.id, () => ({ title: name }));
  };
  return (
    <div className={isActive ? "history-item active" : "history-item"} ref={row}>
      {mode === "rename" ? (
        <RenameField
          title={chat.title}
          onSave={rename}
          onLeave={(isByKey) => (isByKey ? leave(title) : setMode("row"))}
        />
      ) : (
        <button
          type="button"
          className="history-item-open"
          title={chat.title}
          aria-current={isActive || undefined}
          ref={title}
          onClick={() => {
            if (isBusy()) return;
            setMode("row");
            openChat(chat.id);
            onOpened();
          }}
        >
          {chat.title}
        </button>
      )}
      <button
        type="button"
        className={isMenuOpen ? "session-menu-btn active" : "session-menu-btn"}
        title="Chat options"
        aria-label={`Options for ${chat.title}`}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        ref={menuButton}
        onClick={() => setMode(isMenuOpen ? "row" : "menu")}
      >
        <Icon name="ellipsis-v" />
      </button>
      {isMenuOpen && (
        <RowMenu
          label={`Options for ${chat.title}`}
          onEscape={() => leave(menuButton)}
          onRename={() => setMode("rename")}
          onDelete={() => {
            if (isBusy()) return;
            leave(menuButton);
            void deleteChat(chat, onRemoved);
          }}
        />
      )}
    </div>
  );
}

interface RenameFieldProps {
  title: string;
  onSave: (name: string) => void;
  onLeave: (isByKey: boolean) => void;
}

function RenameField({ title, onSave, onLeave }: RenameFieldProps) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const save = (isByKey: boolean) => {
    onSave(field.current?.value.trim() ?? "");
    onLeave(isByKey);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      // Only the renaming ends, not what the rail covers.
      event.preventDefault();
      onLeave(true);
    }
    // While an input method is open, Enter belongs to it. Safari says so with 229 alone.
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    save(true);
  };
  return (
    <input
      type="text"
      className="session-rename-input"
      aria-label="Rename chat"
      defaultValue={title}
      ref={field}
      onKeyDown={onKeyDown}
      onBlur={() => save(false)}
    />
  );
}

interface RowMenuProps {
  label: string;
  onEscape: () => void;
  onRename: () => void;
  onDelete: () => void;
}

function RowMenu({ label, onEscape, onRename, onDelete }: RowMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const [opensUp, setOpensUp] = useState(false);
  const itemsOf = (element: HTMLElement) => [...element.querySelectorAll<HTMLElement>('[role="menuitem"]')];

  useLayoutEffect(() => {
    const element = menu.current;
    const list = element?.closest("#ai-sidebar-history");
    if (!element || !list) return;
    // The list would cut it off.
    setOpensUp(element.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom);
    itemsOf(element)[0]?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = itemsOf(event.currentTarget);
    const index = items.findIndex((item) => item === document.activeElement);
    const next = {
      ArrowDown: items[(index + 1) % items.length],
      ArrowUp: items.at(Math.max(index, 0) - 1),
      Home: items[0],
      End: items.at(-1),
    }[event.key];
    if (event.key === "Escape") {
      event.preventDefault();
      onEscape();
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div
      className={opensUp ? "session-dropdown-menu drop-up" : "session-dropdown-menu"}
      role="menu"
      aria-label={label}
      ref={menu}
      onKeyDown={onKeyDown}
    >
      <button type="button" role="menuitem" className="dropdown-item" onClick={onRename}>
        <Icon name="pen" /> Rename
      </button>
      <button type="button" role="menuitem" className="dropdown-item danger" onClick={onDelete}>
        <Icon name="trash" /> Delete
      </button>
    </div>
  );
}
