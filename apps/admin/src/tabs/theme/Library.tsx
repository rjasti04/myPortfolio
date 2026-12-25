import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Pen, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { AdminError, request } from "@/api/client";
import { tabKey } from "@/api/queries";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import { PRESET_MODES } from "@/domain/labels/theme";
import {
  COLOUR_KEYS,
  countText,
  deletedText,
  deleteTitle,
  LIBRARY_WORDS,
  NAME_MAX,
  type Preset,
  type PresetBody,
  type PresetList,
  parsePreset,
  parsePresetList,
  presetSummary,
  replaceTitle,
  samePalette,
  savedAsText,
  type SiteThemeBody,
} from "@/domain/theme";
import { Button } from "@/ui/Button";
import { Panel } from "@/ui/Layout";
import { Empty, Failure, Loading } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { FIELD, failureText, isDenied, isGone, paint } from "./paint";

export const PRESETS_KEY = tabKey("theme", "presets");

type Action = "load" | "delete";
type FocusTo = { action: Action; id: string } | "name" | null;

/** One saved theme's control: found again after a repaint by the theme and what it does. */
function controlIn(root: HTMLElement | null, id: string, action: Action): HTMLElement | undefined {
  return [...(root?.querySelectorAll<HTMLElement>(`[data-action="${action}"]`) ?? [])].find(
    (candidate) => candidate.dataset.presetId === id,
  );
}

interface Options {
  /** The editor's values for a write, or null, having marked the field, when a colour fails. */
  readDraft: () => SiteThemeBody | null;
  /** The list is asked for once the editor has its record, as on the old page. */
  isEnabled: boolean;
}

/**
 * The saved themes, ported from `frontend/js/admin-theme-library.js`: named palettes the admin
 * keeps to compare and reuse. A saved theme is a draft, never the published default: loading
 * one fills the editor and stops there. "Save as theme" sits in the editor's panel, but its
 * state and its requests are the library's.
 */
export function useSavedThemes({ readDraft, isEnabled }: Options) {
  const client = useQueryClient();
  const notify = useNotify();
  const ask = useAsk();
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [focusTo, setFocusTo] = useState<FocusTo>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const isMounted = useRef(true);

  const query = useQuery({
    queryKey: PRESETS_KEY,
    queryFn: async ({ signal }) => {
      const answer = parsePresetList(await request<unknown>("/admin/theme/presets", { cache: "no-store", signal }));
      if (!answer) throw new Error("The saved themes could not be read.");
      return answer;
    },
    enabled: isEnabled,
  });

  const create = useMutation({
    mutationFn: (body: PresetBody) => request<unknown>("/admin/theme/presets", { method: "POST", json: body }),
  });
  const replace = useMutation({
    mutationFn: ({ id, body }: { id: string; body: PresetBody }) =>
      request<unknown>(`/admin/theme/presets/${encodeURIComponent(id)}`, { method: "PUT", json: body }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => request(`/admin/theme/presets/${encodeURIComponent(id)}`, { method: "DELETE" }),
  });

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  // After a repaint: never onto a node that was just removed.
  useEffect(() => {
    if (!focusTo) return;
    const target = focusTo === "name" ? nameField.current : controlIn(list.current, focusTo.id, focusTo.action);
    (target ?? nameField.current)?.focus();
    setFocusTo(null);
  }, [focusTo]);

  /** A fresh copy of `preset` in the list: in place if it is there, else at the end. */
  const upsert = (preset: Preset) =>
    client.setQueryData<PresetList>(PRESETS_KEY, (before) => {
      if (!before) return before;
      const items = before.items.some((entry) => entry.id === preset.id)
        ? before.items.map((entry) => (entry.id === preset.id ? preset : entry))
        : [...before.items, preset];
      return { ...before, items };
    });

  const changeName = (value: string) => {
    setName(value);
    if (value.trim()) setNameError("");
  };

  async function saveAs(event: FormEvent) {
    event.preventDefault();
    if (isSaving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(LIBRARY_WORDS.nameMissing);
      nameField.current?.focus();
      return;
    }
    setNameError("");
    const draft = readDraft();
    if (!draft) return;
    const body: PresetBody = { name: trimmed, ...draft };
    setIsSaving(true);
    let isReplaced = false;
    try {
      let answer: unknown;
      try {
        answer = await create.mutateAsync(body);
      } catch (error) {
        const said = error instanceof AdminError && error.status === 409 ? error.body : null;
        const { code, preset_id: id } = (said ?? {}) as { code?: unknown; preset_id?: unknown };
        if (code !== "preset_exists" || typeof id !== "string" || !id) throw error;
        if (!isMounted.current) return;
        const isSure = await ask({
          title: replaceTitle(trimmed),
          body: LIBRARY_WORDS.replaceBody,
          confirm: LIBRARY_WORDS.replaceConfirm,
          isDestructive: true,
        });
        if (!isMounted.current) return;
        if (!isSure) {
          setFocusTo("name");
          return;
        }
        isReplaced = true;
        try {
          answer = await replace.mutateAsync({ id, body });
        } catch (failure) {
          // Deleted elsewhere between the two calls: show the list as it is.
          if (isGone(failure)) {
            void client.invalidateQueries({ queryKey: PRESETS_KEY });
            throw new Error(LIBRARY_WORDS.gone);
          }
          throw failure;
        }
        upsert(parsePreset(answer) ?? { id, ...body });
      }
      if (!isMounted.current) return;
      if (!isReplaced) {
        const preset = parsePreset(answer);
        if (preset) upsert(preset);
        else void client.invalidateQueries({ queryKey: PRESETS_KEY });
      }
      setName("");
      notify({ text: savedAsText(trimmed, isReplaced), tone: "ok" });
    } catch (error) {
      if (!isMounted.current || isDenied(error)) return;
      const fallback = isReplaced ? LIBRARY_WORDS.replaceFailed : LIBRARY_WORDS.saveFailed;
      notify({
        text: error instanceof AdminError ? failureText(error, fallback) : (error as Error).message || fallback,
        tone: "error",
      });
    } finally {
      if (isMounted.current) setIsSaving(false);
    }
  }

  async function removePreset(preset: Preset) {
    if (deleting === preset.id) return;
    const isSure = await ask({
      title: deleteTitle(preset.name),
      body: LIBRARY_WORDS.deleteBody,
      confirm: LIBRARY_WORDS.deleteConfirm,
      isDestructive: true,
    });
    // On Cancel the question gives the focus back to Delete itself.
    if (!isSure || !isMounted.current) return;
    setDeleting(preset.id);
    try {
      await remove.mutateAsync(preset.id);
    } catch (error) {
      if (!isMounted.current || isDenied(error)) return;
      // 204 whether or not it existed, so a 404 here means the same thing.
      if (!isGone(error)) {
        setDeleting(null);
        setFocusTo({ action: "delete", id: preset.id });
        notify({ text: failureText(error, LIBRARY_WORDS.deleteFailed), tone: "error" });
        return;
      }
    }
    if (!isMounted.current) return;
    const items = client.getQueryData<PresetList>(PRESETS_KEY)?.items ?? [];
    const index = items.findIndex((entry) => entry.id === preset.id);
    const neighbour = index >= 0 ? (items[index + 1] ?? items[index - 1]) : undefined;
    client.setQueryData<PresetList>(
      PRESETS_KEY,
      (before) => before && { ...before, items: before.items.filter((entry) => entry.id !== preset.id) },
    );
    setDeleting(null);
    // Focus goes to the next row's Load, else the previous row's, else the name field.
    setFocusTo(neighbour ? { action: "load", id: neighbour.id } : "name");
    notify({ text: deletedText(preset.name), tone: "ok" });
  }

  return {
    query,
    list,
    nameField,
    name,
    nameError,
    isSaving,
    deleting,
    changeName,
    saveAs,
    removePreset,
  };
}

type Library = ReturnType<typeof useSavedThemes>;

/** "Save as theme": a form of its own, so Enter in the name never publishes. */
export function SaveAs({ library }: { library: Library }) {
  const errorId = "admin-theme-preset-name-error";
  return (
    <form noValidate className="mt-5 border-t border-line pt-4" onSubmit={(event) => void library.saveAs(event)}>
      <div className="flex flex-wrap items-end gap-2.5">
        <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1">
          <label
            htmlFor="admin-theme-preset-name"
            className="text-[11px] font-semibold tracking-wider text-fg-soft uppercase"
          >
            {LIBRARY_WORDS.nameLabel}
          </label>
          <input
            ref={library.nameField}
            id="admin-theme-preset-name"
            name="preset-name"
            type="text"
            maxLength={NAME_MAX}
            autoComplete="off"
            value={library.name}
            aria-invalid={library.nameError ? true : undefined}
            aria-describedby={errorId}
            onChange={(event) => library.changeName(event.target.value)}
            className={FIELD}
          />
        </div>
        <Button type="submit" icon={Plus} isBusy={library.isSaving} className="min-h-9">
          {LIBRARY_WORDS.saveAs}
        </Button>
      </div>
      <p id={errorId} hidden={!library.nameError} className="mt-1 text-xs text-bad-fg">
        {library.nameError}
      </p>
    </form>
  );
}

/** The saved themes' panel, below the editor's. */
export function SavedThemes({
  library,
  published,
  onLoad,
}: {
  library: Library;
  published: SiteThemeBody;
  onLoad: (preset: Preset) => void;
}) {
  const { query } = library;
  const items = query.data?.items ?? [];
  if (query.isError) {
    return (
      <Panel title={LIBRARY_WORDS.title} className="mt-4">
        <Failure onRetry={() => void query.refetch()} />
      </Panel>
    );
  }
  return (
    <Panel
      title={LIBRARY_WORDS.title}
      meta={query.data ? countText(items.length, query.data.limit) : undefined}
      className="mt-4"
      isFlush={items.length > 0}
    >
      {!query.data ? (
        <Loading rows={3} />
      ) : items.length ? (
        <ul ref={library.list} aria-label={LIBRARY_WORDS.title}>
          {items.map((preset) => (
            <Row
              key={preset.id}
              preset={preset}
              isLive={samePalette(preset, published)}
              isDeleting={library.deleting === preset.id}
              onLoad={onLoad}
              onDelete={(target) => void library.removePreset(target)}
            />
          ))}
        </ul>
      ) : (
        <Empty>{LIBRARY_WORDS.empty}</Empty>
      )}
    </Panel>
  );
}

function Row({
  preset,
  isLive,
  isDeleting,
  onLoad,
  onDelete,
}: {
  preset: Preset;
  isLive: boolean;
  isDeleting: boolean;
  onLoad: (preset: Preset) => void;
  onDelete: (preset: Preset) => void;
}) {
  return (
    <li
      data-preset-id={preset.id}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-3 transition-colors duration-150 last:border-b-0 hover:bg-hover"
    >
      <div className="min-w-0 flex-[1_1_12rem]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-fg" title={preset.name}>
            {preset.name}
          </span>
          {isLive && (
            <Tag tone="good" icon={CircleCheck}>
              {LIBRARY_WORDS.live}
            </Tag>
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-2.5 text-xs text-fg-soft">
          <span aria-hidden className="inline-flex overflow-hidden rounded-md border border-line">
            {COLOUR_KEYS.map((key) => (
              <span
                key={key}
                data-swatch={key}
                ref={(node) => paint(node, { "--swatch": preset[key] })}
                className="h-4 w-6 bg-(--swatch)"
              />
            ))}
          </span>
          <span>{PRESET_MODES[preset.mode ?? ""]}</span>
          <span className="sr-only">{presetSummary(preset)}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button
          icon={Pen}
          data-action="load"
          data-preset-id={preset.id}
          aria-label={`Load "${preset.name}" into the editor`}
          onClick={() => onLoad(preset)}
        >
          Load
        </Button>
        <Button
          look="quiet"
          icon={Trash2}
          data-action="delete"
          data-preset-id={preset.id}
          isBusy={isDeleting}
          aria-label={`Delete "${preset.name}"`}
          onClick={() => onDelete(preset)}
        >
          Delete
        </Button>
      </div>
    </li>
  );
}
