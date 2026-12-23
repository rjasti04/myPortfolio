import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { documentsQuery } from "@/api/queries";
import { usableBases } from "@/domain/resumes";
import { Note } from "@/ui/Note";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Failure, Loading, OutOfDate } from "@/ui/States";
import { Experiments } from "./Experiments";
import { Translate } from "./Translate";
import { YourResumes } from "./YourResumes";

/** The parts that an address can lead to. */
const PARTS = new Set(["#experiments", "#translate"]);

/** The base resumes Hunter tailors from, the experiments between them, and translations. */
export default function Resumes() {
  const query = useQuery(documentsQuery);
  const { data } = query;
  useToPart(data !== undefined);
  const bases = data ? usableBases(data) : [];

  return (
    <>
      <PageHead name="Resumes" title="Resumes" />
      <Note name="resumes">
        Hunter tailors your default resume for each job. Keep a few base versions; tailored copies are listed under the
        one they came from.
      </Note>
      <OutOfDate queries={[query]} />
      <div className="mt-5 grid gap-5">
        {data ? (
          <>
            <YourResumes items={data} />
            <Experiments bases={bases} />
            <Translate bases={bases} />
          </>
        ) : (
          <Panel title="Your resumes" id="yours">
            {query.error ? (
              <Failure
                what="Your resumes could not be loaded."
                error={query.error}
                onRetry={() => void query.refetch()}
              />
            ) : (
              <Loading label="Loading your resumes…" rows={3} />
            )}
          </Panel>
        )}
      </div>
    </>
  );
}

/** `/resumes#translate` scrolls to that part once it is there, and gives its heading the focus. */
function useToPart(isReady: boolean) {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!isReady || !PARTS.has(hash)) return;
    const part = document.getElementById(hash.slice(1));
    part?.scrollIntoView({ block: "start" });
    document.getElementById(`${hash.slice(1)}-title`)?.focus({ preventScroll: true });
    // Once each time the address is followed (`key`), not with each answer.
  }, [isReady, hash, key]);
}
