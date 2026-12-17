import { isStyleSheetFile } from "@backslash/shared";
import {
  BuiltInStyle,
  createFile,
  setBuiltInStyle,
  setStyleSheet,
  validatePath,
  type DocFile,
} from "@backslash/shared/doc";
import { Add01Icon, PaintBoardIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CollabSession } from "@/features/editor/use-collab";
import type { ReaderSource } from "@/features/reader/reader-source";

const STYLE_NAMES: Record<BuiltInStyle, string> = {
  default: "Default",
  serif: "Serif",
  compact: "Compact",
};

const NO_SHEET = "none";

const STARTER = `/* Restyles the rendered view and the export, on top of the built-in style.
   The rendered view is an <article>: style it as you would a page's body.
   Colours follow the app's theme: var(--foreground), var(--background),
   var(--muted), var(--muted-foreground), var(--border), var(--brand).
   In the dark theme the root has the class .dark.
   Images and fonts: url(img/paper.png) next to this file, url(/fonts/a.woff2)
   from the project root, or an https:// URL. */

article {
}

.dark article {
}

@media print {
  /* Only in the export. @page sets the paper and its margins. */
}
`;

function freeStyleSheetPath(session: CollabSession): string {
  const paths = Array.from({ length: 100 }, (_, i) => (i === 0 ? "style.css" : `style-${i}.css`));
  return paths.find((path) => validatePath(session.doc, path) === null) ?? "style.css";
}

export function StyleMenu({
  session,
  files,
  source,
  onOpenFile,
}: {
  session: CollabSession;
  files: DocFile[];
  source: ReaderSource;
  onOpenFile: (fileId: string) => void;
}) {
  const sheets = files.filter((f) => f.kind === "text" && isStyleSheetFile(f.path));
  const sheetId = source.sheet?.id ?? NO_SHEET;

  function newStyleSheet() {
    try {
      const id = createFile(session.doc, freeStyleSheetPath(session), STARTER);
      setStyleSheet(session.doc, id);
      onOpenFile(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't create the style sheet.");
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" className="h-7" title="Style" />}
      >
        <HugeiconsIcon icon={PaintBoardIcon} data-icon="inline-start" />
        Style
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Built-in style</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={source.style}
            onValueChange={(value) => {
              const style = BuiltInStyle.safeParse(value);
              if (style.success) setBuiltInStyle(session.doc, style.data);
            }}
          >
            {BuiltInStyle.options.map((style) => (
              <DropdownMenuRadioItem key={style} value={style}>
                {STYLE_NAMES[style]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Style sheet</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={sheetId}
            onValueChange={(value) =>
              setStyleSheet(
                session.doc,
                typeof value === "string" && value !== NO_SHEET ? value : null,
              )
            }
          >
            <DropdownMenuRadioItem value={NO_SHEET}>None</DropdownMenuRadioItem>
            {sheets.map((sheet) => (
              <DropdownMenuRadioItem key={sheet.id} value={sheet.id}>
                <span className="truncate font-mono text-xs">{sheet.path}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuItem onClick={newStyleSheet}>
            <HugeiconsIcon icon={Add01Icon} />
            New style sheet
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
