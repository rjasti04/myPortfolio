import { useRef, useState } from "react";
import type { Recipe, StepKind } from "@/engines/json/recipe.ts";
import { isSameRecipe } from "@/engines/json/share.ts";
import { count } from "@/code/files.ts";
import { Icon } from "@/shell/Icon.tsx";
import { notify } from "@/shell/notes.tsx";
import styles from "./recipe.module.css";
import { LONGEST_NAME, READY_MADE, type useJsonPage } from "./state.ts";
import { TITLES } from "./words.ts";

interface RecipesProps {
  page: ReturnType<typeof useJsonPage>;
  onAdd: (kind: StepKind) => void;
}

/** What can be put together: the steps to add, the recipes to take up, and what is kept. */
export function Recipes({ page, onAdd }: RecipesProps) {
  const { state, change, setRecipe, setRemembers, forgetAll } = page;
  const { recipe, saved, remembers } = state.kept;
  const own = useRef<HTMLUListElement>(null);

  const take = (name: string, next: Recipe) => {
    const { ids } = state;
    if (isSameRecipe(next, recipe)) return;
    setRecipe(next);
    notify(`Now following: ${name}`, () => change({ recipe }, ids));
  };
  const forget = (name: string) => {
    change({ saved: saved.filter((item) => item.name !== name) });
    notify(`Removed: ${name}`, () => change({ saved }));
    own.current?.focus();
  };

  return (
    <div className={styles.tools}>
      <section aria-labelledby="add-a-step">
        <h3 id="add-a-step">Add a step</h3>
        <div className={styles.adds}>
          {(Object.keys(TITLES) as StepKind[]).map((kind) => (
            <button key={kind} type="button" onClick={() => onAdd(kind)}>
              <Icon name="plus" size={16} />
              {TITLES[kind]}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="recipes">
        <h3 id="recipes">Recipes</h3>
        <ul ref={own} tabIndex={-1} aria-labelledby="recipes" className={styles.recipes}>
          {[...READY_MADE, ...saved].map((item, index) => {
            const isOwn = index >= READY_MADE.length;
            return (
              <li key={`${isOwn}${item.name}`}>
                <button
                  type="button"
                  aria-current={isSameRecipe(item.recipe, recipe) || undefined}
                  onClick={() => take(item.name, item.recipe)}
                >
                  <span>{item.name}</span>
                  <span>{count(item.recipe.steps.length, "step")}</span>
                </button>
                {isOwn && (
                  <button
                    type="button"
                    className={styles.forget}
                    aria-label={`Remove the recipe ${item.name}`}
                    onClick={() => forget(item.name)}
                  >
                    <Icon name="close" size={16} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        <SaveRecipe
          onSave={(name) => {
            const others = saved.filter((item) => item.name !== name);
            change({ saved: [...others, { name, recipe }] });
            notify(others.length < saved.length ? `Saved over: ${name}` : `Saved: ${name}`, () => change({ saved }));
          }}
        />
      </section>

      <section aria-label="On your next visit">
        <label className={styles.remember}>
          <input type="checkbox" checked={remembers} onChange={(event) => setRemembers(event.target.checked)} />
          <span>Remember my document</span>
        </label>
        <p>
          {remembers
            ? "It is kept in this browser until you turn this off."
            : "Nothing you paste is stored. Turn this on to find it again on your next visit."}
        </p>
        <p>Your recipes and settings are kept in this browser.</p>
        <button type="button" className={styles.outlined} onClick={forgetAll}>
          Forget everything
        </button>
      </section>
    </div>
  );
}

function SaveRecipe({ onSave }: { onSave: (name: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setName(null);
    // The button is back only once this has been drawn.
    window.setTimeout(() => opener.current?.focus());
  };

  if (name === null) {
    return (
      <button ref={opener} type="button" className={styles.outlined} onClick={() => setName("")}>
        <Icon name="save" size={16} />
        Save this recipe
      </button>
    );
  }
  return (
    <form
      className={styles.save}
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        onSave(name.trim());
        close();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <label htmlFor="recipe-name">Its name</label>
      <input
        id="recipe-name"
        autoFocus
        autoComplete="off"
        maxLength={LONGEST_NAME}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit" className={styles.outlined} disabled={!name.trim()}>
        Save
      </button>
      <button type="button" className={styles.outlined} onClick={close}>
        Cancel
      </button>
    </form>
  );
}
