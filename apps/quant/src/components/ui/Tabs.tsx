import * as RadixTabs from "@radix-ui/react-tabs";
import { cn } from "@/lib/cn";

export const Tabs = RadixTabs.Root;

export function TabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof RadixTabs.List>) {
  return (
    <RadixTabs.List
      className={cn("flex max-w-full gap-3 overflow-x-auto border-b border-[var(--q-rule)]", className)}
      {...props}
    />
  );
}

export function TabsTrigger({ className, ...props }: React.ComponentPropsWithoutRef<typeof RadixTabs.Trigger>) {
  return (
    <RadixTabs.Trigger
      className={cn(
        "inline-flex min-h-11 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-[3px] border-transparent px-1.5 text-sm font-medium text-[var(--q-text-secondary)]",
        "hover:text-[var(--q-text-primary)]",
        "data-[state=active]:border-[var(--q-track)] data-[state=active]:font-semibold data-[state=active]:text-[var(--q-text-primary)]",
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: React.ComponentPropsWithoutRef<typeof RadixTabs.Content>) {
  return <RadixTabs.Content className={cn("mt-5 focus:outline-none", className)} {...props} />;
}
