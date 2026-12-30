import { useRef } from "react";
import { Icon } from "@/shell/Icon.tsx";

interface OpenFileProps {
  children: string;
  className?: string;
  accept?: string;
  /** Two files at once, one for each side. */
  isMultiple?: boolean;
  onFiles: (files: File[]) => void;
}

/** A button that asks for a file. */
export function OpenFile({ children, className, accept, isMultiple = false, onFiles }: OpenFileProps) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => picker.current?.click()}>
        <Icon name="file" size={16} />
        <span>{children}</span>
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        accept={accept}
        multiple={isMultiple}
        aria-label={children}
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          // So that the same file can be opened again.
          event.target.value = "";
        }}
      />
    </>
  );
}
