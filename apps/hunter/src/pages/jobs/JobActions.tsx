import { ArrowRightLeft, RotateCcw, SkipForward } from "lucide-react";
import type { Application } from "@/api/types";
import { titleOf } from "@/domain/jobs";
import { statusLabel } from "@/domain/labels";
import { Button } from "@/ui/Button";
import { Menu, MenuItem } from "@/ui/Menu";
import { useMoves } from "./moves";

/** Skip or Reopen, and "Move to": what the server allows for this job now. */
export function JobActions({ job, isShort = false }: { job: Application; isShort?: boolean }) {
  const { movingTo, skip, reopen, moveTo } = useMoves();
  const title = titleOf(job);
  const isSkipped = job.status === "skipped";
  const quick = isSkipped ? "queued" : "skipped";
  const isMoving = movingTo !== null;

  return (
    <div className="flex items-center justify-end">
      {job.allowed_moves.includes(quick) && (
        <Button
          look="quiet"
          isIcon={isShort}
          icon={isSkipped ? RotateCcw : SkipForward}
          aria-label={isSkipped ? `Reopen ${title}` : `Skip ${title}`}
          isBusy={isMoving && movingTo === quick}
          onClick={() => void (isSkipped ? reopen(job) : skip(job))}
          data-keep="skip"
        >
          {!isShort && (isSkipped ? "Reopen" : "Skip")}
        </Button>
      )}
      {job.allowed_moves.length > 0 && (
        <Menu
          label="Move to"
          trigger={
            <Button
              isIcon
              look="quiet"
              icon={ArrowRightLeft}
              aria-label={`Move ${title}`}
              isBusy={isMoving && movingTo !== quick}
              data-keep="move"
            />
          }
        >
          {job.allowed_moves.map((to) => (
            <MenuItem key={to} onSelect={() => void moveTo(job, to)}>
              {statusLabel(to)}
            </MenuItem>
          ))}
        </Menu>
      )}
    </div>
  );
}
