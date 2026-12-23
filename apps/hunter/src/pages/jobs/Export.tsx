import { Download } from "lucide-react";
import { useExport } from "@/api/changes";
import { messageOf } from "@/api/client";
import { useNotify } from "@/app/notices";
import { Button } from "@/ui/Button";
import { Menu, MenuItem } from "@/ui/Menu";

export function Export() {
  const { mutateAsync, isPending } = useExport();
  const notify = useNotify();

  const download = async (format: "csv" | "xlsx") => {
    try {
      const { name, isCut } = await mutateAsync(format);
      if (isCut) {
        notify({
          text: `Downloaded ${name}. Export cut at 5,000 rows. Narrow it down to get the rest.`,
          tone: "error",
        });
      } else {
        notify({ text: `Downloaded ${name}.` });
      }
    } catch (error) {
      notify({ text: messageOf(error), tone: "error" });
    }
  };

  return (
    <Menu
      label="Every job, whatever is filtered"
      trigger={
        <Button icon={Download} isBusy={isPending}>
          Download
        </Button>
      }
    >
      <MenuItem onSelect={() => void download("csv")}>CSV</MenuItem>
      <MenuItem onSelect={() => void download("xlsx")}>Excel (XLSX)</MenuItem>
    </Menu>
  );
}
