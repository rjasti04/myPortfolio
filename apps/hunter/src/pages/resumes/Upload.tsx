import { clsx } from "clsx";
import { Plus } from "lucide-react";
import { type DragEvent, type FormEvent, useId, useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { useUpload } from "@/api/resumes";
import { useNotify } from "@/app/notices";
import { ACCEPT, NAME_MAX } from "@/domain/resumes";
import { Button } from "@/ui/Button";
import { Field, TextInput } from "@/ui/Field";
import { Message } from "@/ui/States";

/** Adds a base resume, chosen with the picker or dropped on the form. */
export function Upload() {
  const titleId = useId();
  const checkId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [isDefault, setIsDefault] = useState(true);
  const [isOver, setIsOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { mutateAsync, isPending } = useUpload();
  const notify = useNotify();

  const choose = (chosen: File | null) => {
    setFile(chosen);
    setProblem(null);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setIsOver(false);
    const [dropped] = event.dataTransfer.files;
    if (dropped) choose(dropped);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    setFailure(null);
    if (!file) {
      setProblem("Choose a PDF or Word file first.");
      picker.current?.focus();
      return;
    }
    const label = name.trim();
    try {
      await mutateAsync({ file, label, isDefault });
      notify({ text: `Uploaded “${label || file.name}”.` });
      setFile(null);
      setName("");
      setIsDefault(true);
      if (picker.current) picker.current.value = "";
    } catch (error) {
      setFailure(messageOf(error));
    }
  };

  return (
    <form
      noValidate
      aria-labelledby={titleId}
      onSubmit={(event) => void submit(event)}
      onDragOver={(event) => {
        event.preventDefault();
        setIsOver(true);
      }}
      onDragLeave={() => setIsOver(false)}
      onDrop={onDrop}
      className={clsx(
        "m-3 grid gap-3 rounded-lg border-2 border-dashed p-4 sm:m-4 sm:p-5",
        isOver ? "border-brand-text bg-brand-tint" : "border-line bg-inset",
      )}
    >
      <div>
        <h3 id={titleId} className="font-bold">
          Add a base resume
        </h3>
        <p className="text-sm text-soft">Choose a PDF or Word file, or drop it here.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="File (PDF or Word)" problem={problem} hint={file ? `Chosen: ${file.name}` : undefined}>
          {(control) => (
            <input
              {...control}
              ref={picker}
              type="file"
              name="file"
              accept={ACCEPT}
              onChange={(event) => choose(event.target.files?.[0] ?? null)}
              className="block min-h-9 w-full min-w-0 text-sm text-soft file:mr-3 file:min-h-9 file:cursor-pointer file:rounded-md file:border file:border-edge file:bg-panel file:px-3 file:text-sm file:font-semibold file:text-ink pointer-coarse:min-h-11 pointer-coarse:file:min-h-11"
            />
          )}
        </Field>
        <Field label="Name (optional)">
          {(control) => (
            <TextInput
              {...control}
              name="label"
              maxLength={NAME_MAX}
              autoComplete="off"
              placeholder="Shown instead of the file name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="flex min-h-9 items-center gap-2.5 pointer-coarse:min-h-11">
        <input
          id={checkId}
          type="checkbox"
          name="activate"
          checked={isDefault}
          onChange={(event) => setIsDefault(event.target.checked)}
          className="size-4 accent-brand"
        />
        <label htmlFor={checkId} className="text-sm">
          Make it the default resume
        </label>
      </div>
      {failure && <Message tone="error">{failure}</Message>}
      <div>
        <Button type="submit" look="primary" icon={Plus} isBusy={isPending}>
          Upload
        </Button>
      </div>
    </form>
  );
}
