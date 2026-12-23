import { ClipboardPaste, Plus } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { useAddLink } from "@/api/changes";
import { messageOf } from "@/api/client";
import type { LinkResult, NewLink } from "@/api/types";
import { bookmarklet, describeLink, firstHttpsUrl, linkName, webUrl } from "@/domain/share";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { TextInput } from "@/ui/Field";
import { Message } from "@/ui/States";
import { type Notice, useNotify } from "./notices";

/** What is said about a link that was taken. */
export function noticeOf(link: NewLink, result: LinkResult): Notice {
  const name = linkName(link);
  return {
    text: describeLink(result, name),
    action: { label: "Open it", hint: `Open ${name}`, to: `/jobs/${result.application_id}` },
  };
}

interface AddJobProps {
  onAdded?: () => void;
  /** The way in from a phone or another site is shown open. */
  isRoomy?: boolean;
}

export function AddJob({ onAdded, isRoomy = false }: AddJobProps) {
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const add = useAddLink();
  const notify = useNotify();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (add.isPending) return;
    const link = webUrl(url.trim());
    if (!link) {
      setProblem("Enter a full http or https link.");
      input.current?.focus();
      return;
    }
    setProblem(null);
    const sent: NewLink = { url: link.href, via: "paste" };
    add.mutate(sent, {
      onSuccess: (result) => {
        setUrl("");
        notify(noticeOf(sent, result));
        onAdded?.();
      },
      onError: (error) => setProblem(messageOf(error)),
    });
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      const found = firstHttpsUrl({ url: text }) ?? webUrl(text)?.href;
      if (found) {
        setUrl(found);
        setProblem(null);
      }
    } catch {
      // Not allowed, or not there. The field is ready for a paste by hand.
    }
    input.current?.focus();
  };

  return (
    <>
      <form noValidate onSubmit={submit}>
        <label htmlFor={`${id}-url`} className="mb-1 block text-sm font-semibold">
          Link to a job posting
        </label>
        <div className="flex flex-wrap gap-2">
          <TextInput
            ref={input}
            id={`${id}-url`}
            type="url"
            name="url"
            autoComplete="off"
            placeholder="https://"
            className="flex-[1_1_100%] lg:flex-[1_1_20rem]"
            value={url}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => setUrl(event.target.value)}
          />
          <Button icon={ClipboardPaste} className="flex-1" onClick={() => void paste()}>
            Paste
          </Button>
          <Button type="submit" look="primary" icon={Plus} isBusy={add.isPending} className="flex-1">
            Add job
          </Button>
        </div>
      </form>
      {problem && (
        <div className="mt-2">
          <Message tone="error" id={`${id}-problem`}>
            {problem}
          </Message>
        </div>
      )}
      <Elsewhere isOpen={isRoomy} />
    </>
  );
}

function Elsewhere({ isOpen }: { isOpen: boolean }) {
  const notify = useNotify();
  const page = new URL(import.meta.env.BASE_URL, window.location.href).href;
  return (
    <details open={isOpen} className="mt-3 text-sm">
      <summary className="w-fit rounded font-semibold text-brand-text">Add from your phone or another site</summary>
      <div className="mt-2 max-w-prose space-y-2 text-soft">
        <p>On a phone, install this site as an app. Then use Share → RJ on any posting.</p>
        <p>On a computer, drag this button to the bookmarks bar and click it on a posting:</p>
        <a
          // React refuses to write a javascript: address. This one is the app's own.
          ref={(node) => node?.setAttribute("href", bookmarklet(page))}
          className="inline-flex min-h-9 cursor-grab items-center rounded-md border border-dashed border-edge px-3 font-semibold text-ink pointer-coarse:min-h-11"
          onClick={(event) => {
            // Here it would only send this page's own address.
            event.preventDefault();
            notify({ text: "Drag “Send to Hunter” to your bookmarks bar, then click it on a job posting." });
          }}
        >
          Send to Hunter
        </a>
      </div>
    </details>
  );
}

export function AddJobDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Add a job" onClose={onClose}>
      <AddJob onAdded={onClose} />
    </Dialog>
  );
}
