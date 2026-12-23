import { PageHead } from "@/ui/PageHead";

/** A page that is still to come. The current Hunter has it meanwhile. */
export default function Later({ name, tab }: { name: string; tab?: string }) {
  return (
    <>
      <PageHead name={name} title={name} />
      <p className="mt-2 mb-5 max-w-prose text-soft">
        {tab
          ? "This page is not in the new Hunter yet. The current one has it, with the same data."
          : "A job cannot be opened in the new Hunter yet. Open it from the list in the current one, with the same data."}
      </p>
      <a
        href={tab ? `/hunter.html#${tab}` : "/hunter.html"}
        className="inline-flex min-h-9 items-center rounded-md bg-brand px-3 text-sm font-semibold text-on-brand hover:bg-brand-strong pointer-coarse:min-h-11"
      >
        {tab ? `Open ${name} in the current Hunter` : "Open the current Hunter"}
      </a>
    </>
  );
}
