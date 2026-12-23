import { PageHead } from "@/ui/PageHead";

/** A page that is still to come. The current Hunter has it meanwhile. */
export default function Later({ name, tab }: { name: string; tab: string }) {
  return (
    <>
      <PageHead name={name} title={name} />
      <p className="mt-2 mb-5 max-w-prose text-soft">
        This page is not in the new Hunter yet. The current one has it, with the same data.
      </p>
      <a
        href={`/hunter.html#${tab}`}
        className="inline-flex min-h-9 items-center rounded-md bg-brand px-3 text-sm font-semibold text-on-brand hover:bg-brand-strong pointer-coarse:min-h-11"
      >
        Open {name} in the current Hunter
      </a>
    </>
  );
}
