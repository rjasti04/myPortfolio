import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";

export interface Question {
  title: string;
  body: string;
  confirm: string;
  /** Closes or removes something. */
  isDestructive?: boolean;
}

const QuestionContext = createContext<(question: Question) => Promise<boolean>>(() => Promise.resolve(false));

/** Asks before something that is hard to take back. Resolves to false on Cancel and Escape. */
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
        <Dialog isQuestion title={asked.question.title} onClose={() => asked.answer(false)}>
          <p className="text-soft">{asked.question.body}</p>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            {/* First, so that it has the focus: Enter by habit changes nothing. */}
            <Button onClick={() => asked.answer(false)}>Cancel</Button>
            <Button look={asked.question.isDestructive ? "danger" : "primary"} onClick={() => asked.answer(true)}>
              {asked.question.confirm}
            </Button>
          </div>
        </Dialog>
      )}
    </QuestionContext>
  );
}
