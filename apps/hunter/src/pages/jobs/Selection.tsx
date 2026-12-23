import { SkipForward } from "lucide-react";
import { useBulkSkip } from "@/api/changes";
import { messageOf } from "@/api/client";
import type { Application } from "@/api/types";
import { useNotify } from "@/app/notices";
import { Button } from "@/ui/Button";

const jobsOf = (count: number) => `${count} ${count === 1 ? "job" : "jobs"}`;

/** What can be done with the ticked jobs. */
export function Selection({ jobs, onDone }: { jobs: Application[]; onDone: () => void }) {
  const { mutateAsync, isPending } = useBulkSkip();
  const notify = useNotify();
  if (!jobs.length) return null;

  const skip = async () => {
    try {
      const count = await mutateAsync(jobs.map(({ id }) => id));
      onDone();
      notify({ text: `Skipped ${jobsOf(count)}.` });
    } catch (error) {
      notify({ text: messageOf(error), tone: "error" });
    }
  };

  return (
    <div
      role="group"
      aria-label="Ticked jobs"
      className="sticky top-16 z-10 flex flex-wrap items-center gap-2 rounded-lg bg-brand-tint px-4 py-2 lg:top-2"
    >
      <p role="status" className="mr-2 text-sm font-semibold">
        {jobs.length} selected
      </p>
      <Button look="primary" icon={SkipForward} isBusy={isPending} onClick={() => void skip()} data-keep>
        Skip {jobsOf(jobs.length)}
      </Button>
      <Button look="quiet" onClick={onDone} data-keep>
        Deselect all
      </Button>
    </div>
  );
}
