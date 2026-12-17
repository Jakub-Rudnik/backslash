# 8. Markdown projects: a project type chosen at creation, rendered in the browser

- Status: accepted
- Date: 2026-12-17

## Context

We want to write Markdown together in real time and get a nicely formatted result. `.md` is already a text file, so collaboration works today, but everything around it assumes LaTeX: a new project gets `main.tex`, the main file must be a `.tex` file, the project compiles on load and on `Ctrl+S`, the Outline reads LaTeX sections and the right pane is the PDF. Markdown needs no server to render, so most of the compile pipeline doesn't apply.

## Decision

- **Same app, a second project type.** A project is a LaTeX project or a Markdown project (`projects.kind`, default `latex`). The type is chosen in the create dialog, from two cards above the name with LaTeX selected, and never changes. There are no templates. Members, roles, invite links, limits, the file tree, tabs, preferences and the collab server are shared.
- **The type decides the document, not the files.** A Markdown project can hold `.tex` files and a LaTeX project `.md` files; only the main file, the right pane, the main action and the Outline differ:

  |                         | LaTeX project                                      | Markdown project                                               |
  | ----------------------- | -------------------------------------------------- | -------------------------------------------------------------- |
  | New project starts with | `main.tex`                                         | `README.md`                                                    |
  | Main file               | a `.tex` file                                      | an `.md` file, switchable                                      |
  | Right pane              | the PDF from the last compile                      | the rendered view of the active `.md` file, else the main file |
  | `Ctrl+S` / main button  | Compile                                            | none / Export                                                  |
  | Outline                 | LaTeX sections from the main file and its includes | `#` headings of the file in the rendered view                  |

- **One file, one document.** Each `.md` file renders and exports on its own; there is no include syntax. The main file is the one the project opens with and the one the right pane falls back to.
- **Rendered in each browser.** unified with `remark-gfm` (tables, task lists, strikethrough, autolinks), `remark-math` + `rehype-katex`, code highlighting, footnotes and `rehype-sanitize`, debounced like `useDocValue`. Raw HTML from other members is sanitized, never trusted, and kept to what a GitHub README allows: `details`/`summary`, `sub`/`sup`, `br`, `kbd` and `img` with a width. Task list checkboxes are not clickable.
- **Paths like a repository.** A relative image or link path is relative to the `.md` file it is in; a path starting with `/` is relative to the project root. Images that point to uploaded files load through the existing blob fetch as object URLs; the blob endpoint's `attachment` and `sandbox` headers stay as they are. Links to other `.md` files open them in the editor.
- **Reader.** The header toggle and the mobile tab for the right pane read "Reader" in Markdown projects, not "PDF" and not "Preview", which the glossary keeps for preview tabs.
- **Editing.** In `.md` files `Ctrl+B`, `Ctrl+I` and `Ctrl+K` wrap the selection in bold, italic or a link. `Ctrl+S` only stops the browser's save dialog: everything is saved as members type, and Export is a deliberate action.
- **Export by printing.** Export prints the rendered view with a print stylesheet on A4, without the browser's header and footer, so the PDF looks like what members see. Viewers can export too, as they can compile in a LaTeX project. The compiler never sees a Markdown project.
- **Accent colour by type.** LaTeX projects keep the lime `--brand`; Markdown projects override it with indigo on the project page (`oklch(0.52 0.2 272)` light, `oklch(0.74 0.14 272)` dark), so the active tab, tree selection and header icon change colour without touching components. Indigo rather than a plain blue, which reads as VS Code. Text on the accent needs a new `--brand-foreground`: white on the light indigo, near-black on the dark one, both above 4.5:1. The dashboard shows the type on each card.

## Alternatives

- **A separate app** reusing components: would duplicate accounts, sharing, storage, limits and admin for no gain.
- **No project type, a preview chosen by the active file**: fewer moving parts and Markdown notes inside LaTeX projects for free, but a project of only `.md` files would still be seeded with `main.tex`, compile and show "PDF", and every LaTeX-only assumption would need its own exception.
- **Export with pandoc → LaTeX in the compile sandbox** (`lualatex`, since `pdflatex` chokes on Unicode): better typography and reuses TeX Live, but the PDF stops matching the rendered view and raw HTML is lost. Possible later as a second export.
- **Export with headless Chromium**: exact match, but a heavy image and it doesn't fit the sandbox's memory and process limits.
- **A plain blue accent** (hue 240–262): the first idea, but it reads as VS Code, and around lightness 0.58 it misses 4.5:1 with both white and black text.

## Consequences

- `CompileRequest` keeps requiring a `.tex` main file; Markdown projects are refused before they reach the queue.
- Seeding (`seedProject`, `DEFAULT_SOURCE`) and `getMainFile` take the project type.
- The header's PDF toggle and the mobile PDF tab (ADR 0006) show the Reader in Markdown projects.
- Duplicating a project keeps its type.
- Left for later, in the [Markdown roadmap](../roadmap/markdown.md): Mermaid, includes, clickable task lists, rendered views in LaTeX projects and scroll sync.
