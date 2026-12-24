import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";

export interface Question {
  title: string;
  body: string;
  confirm: string;
  /** The way back, when "Cancel" would not say it: "Keep editing". */
  cancel?: string;
  /** Removes or replaces something. */
  isDestructive?: boolean;
}

const QuestionContext = createContext<(question: Question) => Promise<boolean>>(() => Promise.resolve(false));

/** Asks before something hard to take back: Delete, Reset, Replace. False on Cancel and Escape. */
export const useAsk = () => useContext(QuestionContext);

export function Questions({ children }: { children: ReactNode }) {
  const [asked, setAsked] = useState<{ question: Question; answer: (isYes: boolean) => void } | null>(null);

  const ask = useCallback(
    (question: Question) =>
      new Promise<boolean>((resolve) => {
        const answer = (isYes: boolean) => {
          setAsked(null);
          resolve(isYes);
        };
        setAsked({ question, answer });
      }),
    [],
  );

  return (
    <QuestionContext value={ask}>
      {children}
      {asked && (
        <Dialog
          isQuestion
          title={asked.question.title}
          onClose={() => asked.answer(false)}
          footer={
            <>
              {/* First, so that it has the focus: Enter by habit changes nothing. */}
              <Button onClick={() => asked.answer(false)}>{asked.question.cancel ?? "Cancel"}</Button>
              <Button look={asked.question.isDestructive ? "danger" : "primary"} onClick={() => asked.answer(true)}>
                {asked.question.confirm}
              </Button>
            </>
          }
        >
          <p className="text-fg-soft">{asked.question.body}</p>
        </Dialog>
      )}
    </QuestionContext>
  );
}
