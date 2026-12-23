import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, X } from "lucide-react";
import { useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { retargetingQuery } from "@/api/queries";
import { useDismissSuggestion, useStopExperiment } from "@/api/resumes";
import type { RetargetReport, RetargetSuggestion } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import { actionPage, evidenceText } from "@/domain/insights";
import { label, RETARGET_ACTIONS, RETARGET_RULES } from "@/domain/labels";
import { dayOf } from "@/lib/dates";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button, ButtonLink } from "@/ui/Button";
import { Panel } from "@/ui/Panel";
import { Empty, Failure, Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

/**
 * What the last two weeks suggest changing, whatever the window above. A server without
 * these reports (404) shows nothing here, and neither does one that is still answering.
 */
export function Retargeting() {
  const query = useQuery(retargetingQuery);
  const list = useRef<HTMLDivElement>(null);
  useKeepFocus(list);
  const { data, error } = query;
  if (data === null) return null;
  if (!data) {
    return error ? (
      <Panel title="Retargeting suggestions">
        <Failure what="Could not load the suggestions." error={error} onRetry={() => void query.refetch()} />
      </Panel>
    ) : null;
  }
  return (
    <div ref={list}>
      <Report report={data} />
    </div>
  );
}

function Report({ report }: { report: RetargetReport }) {
  const from = dayOf(report.period_start);
  const to = dayOf(report.period_end);
  const dismissed = Number(report.dismissed_count) || 0;
  return (
    <Panel title="Retargeting suggestions" count={report.suggestions.length || undefined}>
      {from && to && (
        <p className="px-4 pb-3 text-sm text-soft sm:px-5">
          From {from} to {to}. Hunter looks again every two weeks.
        </p>
      )}
      {report.suggestions.length ? (
        <ul>
          {report.suggestions.map((suggestion) => (
            <Item key={suggestion.id} report={report} suggestion={suggestion} />
          ))}
        </ul>
      ) : (
        <Empty title="No suggestions for this period">Nothing in your last two weeks stands out.</Empty>
      )}
      {dismissed > 0 && (
        <p className="border-t border-line px-4 py-3 text-sm text-soft sm:px-5">
          {dismissed} {dismissed === 1 ? "suggestion" : "suggestions"} dismissed.
        </p>
      )}
    </Panel>
  );
}

function Item({ report, suggestion }: { report: RetargetReport; suggestion: RetargetSuggestion }) {
  const dismissing = useDismissSuggestion();
  const adopting = useStopExperiment();
  const ask = useAsk();
  const notify = useNotify();
  const [problem, setProblem] = useState<string | null>(null);
  const [isAdopted, setIsAdopted] = useState(false);
  const kind = suggestion.action?.kind;
  const rule = label(RETARGET_RULES, suggestion.rule);
  const title = suggestion.title || rule;
  const evidence = evidenceText(suggestion.evidence);
  const page = actionPage(kind);
  const experiment = kind === "adopt_winner" ? suggestion.action.target_id : null;

  const dismiss = async () => {
    if (dismissing.isPending) return;
    setProblem(null);
    try {
      await dismissing.mutateAsync({ report: report.id, suggestion: suggestion.id });
      notify({ text: "Suggestion dismissed." });
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  const adopt = async (id: string) => {
    if (adopting.isPending) return;
    const isSure = await ask({
      title: "Stop the experiment and make the winner active?",
      body: "The winning resume becomes your default, and new applications stop alternating between resumes.",
      confirm: "Stop and make active",
    });
    if (!isSure) return;
    setProblem(null);
    try {
      await adopting.mutateAsync({ id, isAdopted: true });
      notify({ text: "Experiment stopped. The winning resume is now your default." });
      setIsAdopted(true);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 font-bold [overflow-wrap:anywhere]">{title}</h3>
        <Tag>{rule}</Tag>
      </div>
      {suggestion.detail && <p className="mt-1 max-w-prose [overflow-wrap:anywhere]">{suggestion.detail}</p>}
      {evidence && <p className="mt-1 text-sm text-soft">{evidence}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {experiment ? (
          <Button
            look="primary"
            icon={Check}
            isBusy={adopting.isPending}
            onClick={() => void adopt(experiment)}
            data-keep="act"
          >
            {label(RETARGET_ACTIONS, kind)}
          </Button>
        ) : (
          page &&
          kind && (
            <ButtonLink
              look="primary"
              icon={ArrowUpRight}
              to={page.to}
              aria-label={`${label(RETARGET_ACTIONS, kind)}: opens ${page.name}`}
              data-keep="act"
            >
              {label(RETARGET_ACTIONS, kind)}
            </ButtonLink>
          )
        )}
        <Button
          look="quiet"
          icon={X}
          aria-label={`Dismiss: ${suggestion.title || "this suggestion"}`}
          isBusy={dismissing.isPending}
          onClick={() => void dismiss()}
          data-keep="dismiss"
        >
          Dismiss
        </Button>
      </div>
      {isAdopted && (
        <div className="mt-2">
          <Message tone="ok">Done: the winning resume is now your default.</Message>
        </div>
      )}
      {problem && (
        <div className="mt-2">
          <Message tone="error">{problem}</Message>
        </div>
      )}
    </li>
  );
}
