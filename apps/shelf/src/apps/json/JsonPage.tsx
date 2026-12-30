import { useEffect, useMemo, useState } from "react";
import { NEW_STEPS, runRecipe, type StepKind } from "@/engines/json/recipe.ts";
import { MAX_STEPS } from "@/engines/json/share.ts";
import { notify } from "@/shell/notes.tsx";
import { Shell } from "@/shell/Shell.tsx";
import { About } from "./About.tsx";
import styles from "./recipe.module.css";
import { Recipes } from "./Recipes.tsx";
import { otherOf, useJsonPage, writeLink } from "./state.ts";
import { Steps } from "./Steps.tsx";
import { useSettled } from "@/code/useSettled.ts";
import { headline, TITLES } from "./words.ts";

/** A document goes in at the top, and each step works on what the one above hands it. */
export function JsonPage() {
  const page = useJsonPage();
  const { state, add, change, isAboutOpen, setAbout } = page;
  const { recipe } = state.kept;
  const text = useSettled(state.text);
  const other = useSettled(otherOf(state));
  const run = useMemo(() => runRecipe(text, recipe, other), [text, recipe, other]);

  // A new step is shown, wherever the page was, and the keyboard goes to what it asks for.
  const [added, setAdded] = useState<number | null>(null);
  useEffect(() => {
    if (added === null) return;
    const card = document.querySelector(`[data-step="${added}"]`);
    card?.scrollIntoView?.({ block: "nearest" });
    card?.querySelector<HTMLElement>("input, textarea, select")?.focus({ preventScroll: true });
  }, [added]);

  const addKind = (kind: StepKind) => {
    const { kept, ids } = state;
    if (recipe.steps.length >= MAX_STEPS) return notify(`A recipe holds ${MAX_STEPS} steps at most.`);
    const { id, replaced } = add(NEW_STEPS[kind]);
    setAdded(id);
    const undo = () => change({ recipe: kept.recipe }, ids);
    notify(replaced ? `${TITLES[kind]} took the place of ${TITLES[replaced]}` : `Added: ${TITLES[kind]}`, undo);
  };

  return (
    <Shell
      app="json"
      title="JSON Workbench"
      shareLink={() => writeLink(recipe, window.location.href)}
      shareNote="A link to this recipe. Your document is not in it."
      shareGap="Link copied. It holds the steps, and nothing of your document."
      isAboutOpen={isAboutOpen}
      onAbout={setAbout}
      about={<About />}
      footerNote="Runs in your browser. Nothing you paste is sent anywhere."
    >
      <div className={styles.page}>
        <div className={styles.intro}>
          <h2>{headline(run, recipe.steps)}</h2>
          <p>Each step works on what the step above hands it. Change one and everything below it updates.</p>
        </div>
        <Steps page={page} run={run} text={text} />
        <Recipes page={page} onAdd={addKind} />
      </div>
    </Shell>
  );
}
