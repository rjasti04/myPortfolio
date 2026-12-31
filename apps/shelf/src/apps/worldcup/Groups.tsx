import { move, toggleThird, type Picks } from "@/engines/bracket/bracket.ts";
import { LETTERS, WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { arrowsOf, type useReorder } from "@/bracket/useReorder.ts";
import { ordinal } from "@/bracket/words.ts";
import { Icon } from "@/shell/Icon.tsx";
import { announce, notify } from "@/shell/notes.tsx";
import { Flag } from "./Flag.tsx";
import { nameOf } from "./words.ts";
import styles from "./worldcup.module.css";

interface GroupsProps {
  /** As shown, which during a drag is not yet what is kept. */
  picks: Picks;
  reorder: ReturnType<typeof useReorder>;
  onChange: (picks: Picks) => void;
}

const groups = [...LETTERS].map((letter, group) => ({ letter, group, first: group * 4 }));

/** What a place in the group means. */
export function fateOf(picks: Picks, place: number): "through" | "third" | "out" {
  const rank = place % 4;
  if (rank < 2) return "through";
  return rank === 2 && picks.thirds.includes(Math.floor(place / 4)) ? "third" : "out";
}

const FATES = { through: "goes through", third: "goes through as a third place", out: "is out" };

function useMoves({ picks, onChange }: Pick<GroupsProps, "picks" | "onChange">) {
  const to = (from: number, place: number) => {
    const next = move(WORLD_CUP, picks, from, place);
    if (next === picks) return;
    onChange(next);
    announce(`${nameOf(picks.order[from]!)}, now ${ordinal((place % 4) + 1)}`);
  };
  const toggle = (group: number) => {
    const next = toggleThird(WORLD_CUP, picks, group);
    if (next) onChange(next);
    else notify("Eight third places go through. Take one out first.");
  };
  return { to, toggle };
}

/** Lets a group's third place through or not. */
function ThirdSwitch({ letter, isThrough, onToggle }: { letter: string; isThrough: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={styles.third}
      aria-pressed={isThrough}
      aria-label={`Third place of group ${letter} goes through`}
      onClick={onToggle}
    >
      {isThrough ? "3 go through" : "2 go through"}
      <span className={styles.box}>{isThrough && <Icon name="check" size={14} />}</span>
    </button>
  );
}

/** The twelve groups as rows of flags, first to last. */
export function GroupCards({ picks, reorder, onChange }: GroupsProps) {
  const { to, toggle } = useMoves({ picks, onChange });
  const { drag, grip } = reorder;
  return (
    <div className={styles.groups} data-places data-dragging={drag !== null || undefined}>
      {groups.map(({ letter, group, first }) => (
        <section key={letter} className={styles.group} aria-label={`Group ${letter}`}>
          <div className={styles.groupHead}>
            <h3>Group {letter}</h3>
            <ThirdSwitch letter={letter} isThrough={picks.thirds.includes(group)} onToggle={() => toggle(group)} />
          </div>
          <ol>
            {picks.order.slice(first, first + 4).map((team, rank) => {
              const place = first + rank;
              const fate = fateOf(picks, place);
              return (
                <li key={team} data-place={place} data-dragged={drag?.to === place || undefined}>
                  <button
                    type="button"
                    className={styles.groupFlag}
                    data-team={team}
                    data-fate={fate}
                    aria-label={`${nameOf(team)}, ${ordinal(rank + 1)}, ${FATES[fate]}. ${rank ? "Move up" : "Top of the group"}`}
                    onPointerDown={grip(place, [first, first + 3])}
                    onClick={() => to(place, place - 1)}
                    onKeyDown={(event) => {
                      const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
                      if (!by) return;
                      event.preventDefault();
                      to(place, place + by);
                    }}
                  >
                    <Flag team={team} />
                    <span className={styles.rank} data-fate={rank === 2 ? "third" : fate}>
                      {rank + 1}
                    </span>
                    <span className={styles.groupName}>{nameOf(team)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** The same groups as lists, for a phone. */
export function GroupLists({ picks, reorder, onChange }: GroupsProps) {
  const { to } = useMoves({ picks, onChange });
  const { drag, grip } = reorder;
  return (
    <div className={styles.lists} data-places data-dragging={drag !== null || undefined}>
      {groups.map(({ letter, first }) => (
        <section key={letter} className={styles.group} aria-label={`Group ${letter}`}>
          <h3>Group {letter}</h3>
          <ol>
            {picks.order.slice(first, first + 4).map((team, rank) => {
              const place = first + rank;
              const name = nameOf(team);
              const fate = fateOf(picks, place);
              return (
                <li
                  key={team}
                  data-place={place}
                  data-dragged={drag?.to === place || undefined}
                  data-fate={fate}
                  onKeyDown={arrowsOf((by) => to(place, Math.max(first, Math.min(first + 3, place + by))))}
                >
                  <span className={styles.grip} title="Drag to move" onPointerDown={grip(place, [first, first + 3])}>
                    <Icon name="grip" />
                  </span>
                  <span className={styles.rank} data-fate={rank === 2 ? "third" : fate}>
                    {rank + 1}
                  </span>
                  <Flag team={team} />
                  <span className={styles.listName}>
                    {name}
                    <span className="visually-hidden">, {FATES[fate]}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Move ${name} up`}
                    aria-disabled={rank === 0}
                    onClick={() => to(place, place - 1)}
                  >
                    <Icon name="up" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${name} down`}
                    aria-disabled={rank === 3}
                    onClick={() => to(place, place + 1)}
                  >
                    <Icon name="down" />
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** Which eight of the twelve third places go through, as a step of its own on a phone. */
export function Thirds({ picks, onChange }: Pick<GroupsProps, "picks" | "onChange">) {
  const { toggle } = useMoves({ picks, onChange });
  return (
    <ul className={styles.thirds}>
      {groups.map(({ letter, group, first }) => {
        const team = picks.order[first + 2]!;
        return (
          <li key={letter}>
            <label>
              <input type="checkbox" checked={picks.thirds.includes(group)} onChange={() => toggle(group)} />
              <Flag team={team} />
              <span className={styles.listName}>{nameOf(team)}</span>
              <small>Group {letter}</small>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
