import { Plus, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { BOARD_ATS, BOARD_REGIONS } from "@/domain/labels";
import {
  BOARDS,
  boardLegend,
  type BoardRow,
  boardRow,
  isRegional,
  MAX_BOARDS,
  removeBoardLabel,
  SEARCH_RULES,
} from "@/domain/searches";
import { Button } from "@/ui/Button";
import { Field, Select, TextInput } from "@/ui/Field";

/** A row of the boards editor. `key` tells React which row is which. */
export interface KeyedRow extends BoardRow {
  key: number;
}

let keys = 0;
export const newRow = (board?: Parameters<typeof boardRow>[0]): KeyedRow => ({ key: ++keys, ...boardRow(board) });

/** What a token's problem is filed under. */
export const tokenKey = (row: Pick<KeyedRow, "key">) => `board:${row.key}`;

const ATS = Object.entries(BOARD_ATS);
const REGIONS = Object.entries(BOARD_REGIONS);

interface BoardsProps {
  rows: KeyedRow[];
  onRows: (rows: KeyedRow[], touched?: string) => void;
  /** What to say beside a row's token, or null. */
  problem: (key: string) => string | null;
  /** The id of "Add a job board", which a search with no boards opens at. */
  addId: string;
}

/**
 * The boards a search lists: per board its type, its token and, for Lever, its region. "Add
 * a job board" up to 50, Remove per row. Ported from `boardsEditor()` in `hunter-searches.js`.
 */
export function Boards({ rows, onRows, problem, addId }: BoardsProps) {
  const id = useId();
  const [focusOn, setFocusOn] = useState<number | "add" | null>(null);
  const isFull = rows.length >= MAX_BOARDS;

  // A new row's type takes the focus; after a Remove, the row in its place, else the one before.
  useEffect(() => {
    if (focusOn === null) return;
    const target =
      focusOn === "add"
        ? document.getElementById(addId)
        : document.querySelector<HTMLElement>(`[data-board="${focusOn}"]`);
    target?.focus();
    setFocusOn(null);
  }, [focusOn, addId]);

  const change = (key: number, patch: Partial<BoardRow>, touched?: string) =>
    onRows(
      rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
      touched,
    );

  const add = () => {
    if (isFull) return;
    const row = newRow();
    onRows([...rows, row]);
    setFocusOn(row.key);
  };

  const remove = (key: number) => {
    const at = rows.findIndex((row) => row.key === key);
    const rest = rows.filter((row) => row.key !== key);
    onRows(rest);
    setFocusOn((rest[at] ?? rest[at - 1])?.key ?? "add");
  };

  return (
    <fieldset className="min-w-0" aria-describedby={`${id}-hint`}>
      <legend className="font-bold">{BOARDS.legend}</legend>
      <p id={`${id}-hint`} className="text-sm text-soft">
        {BOARDS.hint}
      </p>
      {rows.length > 0 && (
        <ul className="mt-2">
          {rows.map((row, index) => (
            <li key={row.key} className="border-t border-line py-3">
              <fieldset className="grid min-w-0 items-end gap-x-3 gap-y-2 sm:grid-cols-[10rem_minmax(0,1fr)_8rem_auto]">
                <legend className="mb-1 text-sm font-semibold">{boardLegend(index)}</legend>
                <Field label={BOARDS.type}>
                  {(control) => (
                    <Select
                      {...control}
                      data-board={row.key}
                      name="board_ats"
                      value={row.ats}
                      options={ATS}
                      onPick={(ats) => change(row.key, { ats, region: isRegional(ats) ? row.region : "global" })}
                    />
                  )}
                </Field>
                <Field label={BOARDS.token} hint={BOARDS.tokenHint} problem={problem(tokenKey(row))}>
                  {(control) => (
                    <TextInput
                      {...control}
                      name="board_token"
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="off"
                      maxLength={SEARCH_RULES.board_token.maxLength}
                      value={row.token}
                      onChange={(event) => change(row.key, { token: event.target.value }, tokenKey(row))}
                    />
                  )}
                </Field>
                {isRegional(row.ats) ? (
                  <Field label={BOARDS.region}>
                    {(control) => (
                      <Select
                        {...control}
                        name="board_region"
                        value={row.region}
                        options={REGIONS}
                        onPick={(region) => change(row.key, { region })}
                      />
                    )}
                  </Field>
                ) : (
                  <span className="hidden sm:block" />
                )}
                <Button
                  look="quiet"
                  icon={X}
                  className="justify-self-start text-bad-text hover:bg-bad-tint"
                  aria-label={removeBoardLabel(index)}
                  onClick={() => remove(row.key)}
                >
                  {BOARDS.remove}
                </Button>
              </fieldset>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button id={addId} icon={Plus} disabled={isFull} onClick={add}>
          {BOARDS.add}
        </Button>
        {isFull && <p className="text-sm text-soft">{BOARDS.limit}</p>}
      </div>
    </fieldset>
  );
}
