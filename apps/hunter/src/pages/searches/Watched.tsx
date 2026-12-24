import { Plus } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { HunterError, messageOf } from "@/api/client";
import { useAddBoard, useMuteBoard } from "@/api/searches";
import type { KnownBoard } from "@/api/types";
import { useNotify } from "@/app/notices";
import { problemOf } from "@/domain/profile";
import {
  boardFacts,
  boardName,
  MUTED,
  muteLabel,
  replaceBoard,
  SEARCH_RULES,
  WATCHED,
  withBoard,
} from "@/domain/searches";
import { Button } from "@/ui/Button";
import { Check } from "@/ui/Check";
import { TextInput } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

const isDenied = (error: unknown) => error instanceof HunterError && error.isDenied;

/**
 * "Companies Hunter watches": `known_boards` from `/discovery/status`, newest first, each with
 * a mute switch, and "Add a company by link". `boards` is null when the status could not be
 * read: the panel says so, and a company added here still shows.
 */
export function Watched({ boards }: { boards: KnownBoard[] | null }) {
  const isLoaded = boards !== null;
  // Only while the status is not there to hold them.
  const [added, setAdded] = useState<KnownBoard[]>([]);
  const shown = boards ?? added;

  return (
    <Panel title={WATCHED.title} id="watched" count={isLoaded ? shown.length : undefined}>
      <div className="grid gap-3 px-4 pb-3 sm:px-5">
        <p className="max-w-prose text-sm text-soft">{WATCHED.intro}</p>
        {!isLoaded && <Message tone="warn">{WATCHED.failed}</Message>}
      </div>
      {shown.length > 0 ? (
        <ul aria-label={WATCHED.title}>
          {shown.map((board) => (
            <BoardItem
              key={board.id}
              board={board}
              onChanged={(saved) => !isLoaded && setAdded((now) => replaceBoard(now, saved))}
            />
          ))}
        </ul>
      ) : (
        isLoaded && <p className="border-t border-line px-4 py-5 text-soft sm:px-5">{WATCHED.empty}</p>
      )}
      <AddBoard onAdded={(board) => !isLoaded && setAdded((now) => withBoard(now, board))} />
    </Panel>
  );
}

/** One watched company: its name (else its token), vendor and origin in words, and a mute switch. */
function BoardItem({ board, onChanged }: { board: KnownBoard; onChanged: (board: KnownBoard) => void }) {
  const muting = useMuteBoard();
  const notify = useNotify();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const name = boardName(board);
  const [vendor, origin] = boardFacts(board);

  const mute = async (muted: boolean) => {
    // A second press while the first is on its way changes nothing.
    if (muting.isPending) return;
    setWanted(muted);
    setProblem(null);
    try {
      const saved = await muting.mutateAsync({ id: board.id, muted });
      onChanged(saved);
      notify({ text: muted ? MUTED.on(name) : MUTED.off(name) });
    } catch (error) {
      if (!isDenied(error)) setProblem(messageOf(error));
    } finally {
      // The switch shows the board as the server has it: flipped back when that failed.
      setWanted(null);
    }
  };

  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="font-bold">{name}</p>
          <p className="mt-0.5 flex flex-wrap gap-1.5">
            <Tag>{vendor}</Tag>
            <Tag>{origin}</Tag>
          </p>
        </div>
        <Check
          role="switch"
          name="board_muted"
          // The visible word stays in the name (WCAG 2.5.3); the company tells the rows apart.
          aria-label={muteLabel(board)}
          aria-busy={muting.isPending || undefined}
          label={WATCHED.mute}
          checked={wanted ?? board.muted}
          onChange={(event) => void mute(event.target.checked)}
        />
      </div>
      {problem && (
        <div className="mt-2">
          <Message tone="error">{problem}</Message>
        </div>
      )}
    </li>
  );
}

/** Follows the board a careers page or job link names. Nothing is opened now. */
function AddBoard({ onAdded }: { onAdded: (board: KnownBoard) => void }) {
  const id = useId();
  const adding = useAddBoard();
  const notify = useNotify();
  const field = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [isChecked, setIsChecked] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const found = problemOf(url, SEARCH_RULES.board_url);
  const problem = isChecked && found ? found : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (adding.isPending) return;
    setSaid(null);
    if (found) {
      setIsChecked(true);
      field.current?.focus();
      return;
    }
    try {
      const board = await adding.mutateAsync(url.trim());
      onAdded(board);
      setUrl("");
      setIsChecked(false);
      notify({ text: MUTED.added(boardName(board)) });
    } catch (error) {
      if (!isDenied(error)) setSaid(messageOf(error));
    }
  };

  const about = [`${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(" ");
  return (
    <form
      noValidate
      aria-label={WATCHED.addLabel}
      className="border-t border-line px-4 py-4 sm:px-5"
      onSubmit={(event) => void submit(event)}
    >
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">
        {WATCHED.addLabel}
      </label>
      <div className="flex max-w-2xl flex-wrap gap-2">
        <TextInput
          ref={field}
          id={id}
          type="url"
          name="board_url"
          required
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          maxLength={SEARCH_RULES.board_url.maxLength}
          className="flex-1 basis-60"
          aria-describedby={about}
          aria-invalid={problem ? true : undefined}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setIsChecked(true);
          }}
        />
        <Button type="submit" look="primary" icon={Plus} isBusy={adding.isPending}>
          {WATCHED.addButton}
        </Button>
      </div>
      <p id={`${id}-hint`} className="mt-1 max-w-prose text-sm text-soft">
        {WATCHED.addHint}
      </p>
      {problem && (
        <p id={`${id}-problem`} role="alert" className="mt-1 text-sm font-semibold text-bad-text">
          {problem}
        </p>
      )}
      {said && (
        <div className="mt-2">
          <Message tone="error">{said}</Message>
        </div>
      )}
    </form>
  );
}
