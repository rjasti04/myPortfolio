import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { jobQuery } from "@/api/queries";
import type { Package } from "@/api/types";

interface Review {
  /** The package that is being looked at, and its resume. */
  hash: string | null;
  document: string | null;
  /** The unverified claims in it that the user stands behind. */
  ticked: ReadonlySet<string>;
  /** The one that the user began with, changed, or said that they saw. */
  seen: string | null;
  /** The user is changing it. What comes of that is told apart when it is done. */
  isOwn: boolean;
  /** The package that the user's change made, until it is on screen. */
  own: string | null;
}

type Shown = Package | null | undefined;

const NONE: ReadonlySet<string> = new Set();
const hashOf = (resume: Shown) => resume?.package_sha256 ?? null;
const isSameResume = ({ document }: Review, resume: Shown) => document === (resume?.document_id ?? null);
const isSame = (review: Review, resume: Shown) => isSameResume(review, resume) && review.hash === hashOf(resume);

const start = (resume: Shown, seen = hashOf(resume), ticked = NONE): Review => ({
  hash: hashOf(resume),
  document: resume?.document_id ?? null,
  ticked,
  seen,
  isOwn: false,
  own: null,
});

/** The review of another package, in the place of the one before it. */
function next(before: Review, resume: Shown): Review {
  const hash = hashOf(resume);
  if (hash !== null && hash === before.own) {
    if (!isSameResume(before, resume)) return start(resume);
    // Only its headline is another: what was seen and ticked stays so, and what was not does not.
    return start(resume, before.hash === before.seen ? hash : before.seen, before.ticked);
  }
  return start(resume, before.seen ?? hash);
}

/**
 * The review of the package that an approval would send. It is about the package on screen:
 * when that changes in another tab, or on the server, the claims are ticked again and
 * Approve waits until the user has seen the new one.
 */
export function useClaims(id: string, resume: Package | null) {
  const client = useQueryClient();
  const [review, setReview] = useState(() => start(resume));
  const list = useRef<HTMLUListElement>(null);
  // Before anything is drawn.
  if (!review.isOwn && !isSame(review, resume)) setReview(next(review, resume));

  const claims = resume?.unverified_claims ?? [];
  const ticked = isSameResume(review, resume) ? review.ticked : NONE;
  const put = (ids: Iterable<string>) => setReview((now) => ({ ...now, ticked: new Set(ids) }));
  const left = claims.filter((claim) => !ticked.has(claim.id)).length;

  /** Does something of the user's that can change the package. */
  const own = async <T>(work: () => Promise<T>): Promise<T> => {
    setReview((now) => ({ ...now, isOwn: true }));
    try {
      const done = await work();
      const made = hashOf(client.getQueryData(jobQuery(id).queryKey)?.package);
      setReview((now) => ({ ...now, isOwn: false, own: made === now.hash ? null : made }));
      return done;
    } catch (error) {
      // What is on screen by now is not the user's doing.
      setReview((now) => ({ ...now, isOwn: false }));
      throw error;
    }
  };

  return {
    claims,
    accepted: claims.map((claim) => claim.id).filter((claim) => ticked.has(claim)),
    left,
    /** Said below the claims, and with Approve. */
    line: claims.length ? `${claims.length - left} of ${claims.length} claims confirmed` : "",
    tick: (claim: string, isOn: boolean) =>
      put(isOn ? [...ticked, claim] : [...ticked].filter((other) => other !== claim)),
    tickAll: () => put(claims.map((claim) => claim.id)),
    list,
    /** To the first one that is still open. */
    show: () => {
      const box = list.current?.querySelector<HTMLInputElement>("input:not(:checked)");
      box?.scrollIntoView({ block: "center" });
      box?.focus({ preventScroll: true });
    },
    /** Another package took the place of the one the user has seen. */
    isChanged: review.hash !== null && review.hash !== review.seen,
    /** The user has seen the new package. */
    accept: () => setReview((now) => ({ ...now, seen: now.hash })),
    own,
  };
}

export type Claims = ReturnType<typeof useClaims>;
