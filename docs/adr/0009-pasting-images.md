# 9. Pasting images into the editor, with toasts for every upload

- Status: accepted
- Date: 2026-12-17

## Context

Adding an image today takes three steps: upload it in the file tree, remember its path, type `\includegraphics{…}` or `![](…)`. Markdown projects ([ADR 0008](0008-markdown-projects.md)) make this worse, because pasting a screenshot is the usual way to add one. Upload progress and errors show at the bottom of the file tree, which is out of sight while typing, and the app has no toasts.

## Decision

- **Paste, drop or drag in, in both project types.** An image pasted from the clipboard or dropped from the disk is uploaded and referenced at the cursor. A file dragged in from the file tree is only referenced, not uploaded again. When the clipboard holds text as well as an image (Word, Google Docs, web pages), the text wins.
- **One image folder per project.** Uploads go to the image folder: `img/`, created on first use, unless a member picks another with "Paste images here" in a folder's context menu. It is stored in the project's Y.Doc like the main file, so it is the same for every member, and the tree marks it. It follows the folder when it is moved or renamed and falls back to `img/` when it is deleted.
- **Names.** A pasted image is `paste-YYYY-MM-DD-HHMMSS.png`; a dropped file keeps its name. A taken name gets `-1`, `-2`, never a prompt to replace.
- **What is inserted in a `.tex` file.** On an empty line, a `figure` snippet (`\centering`, `\includegraphics[width=\linewidth]`, `\caption`, `\label`) with the cursor in the caption and `Tab` moving to the label. In the middle of a line, a bare `\includegraphics`. Inside a `figure`, a `subfigure` of width `0.48\linewidth`, the width being a snippet field. Several files at once make one `figure` with a `subfigure` each, `0.9/N` wide and at most three to a row, or several `subfigure`s inside an existing `figure`. Labels are `fig:<name>` for dropped files and `fig:<n>`, unique in the project, for pasted ones. Paths are relative to the project root, since `latexmk` runs there.
- **What is inserted in an `.md` file.** `![alt](path)`, one per line, with the alt text as a snippet field: the file name without extension, empty for pasted images. The path is relative to the `.md` file.
- **Formats.** `.tex` files take PNG, JPEG and PDF as they are; WebP and GIF are converted to PNG in the browser; SVG is refused, and the member converts it to PDF themselves. `.md` files take any image the browser shows. Other files are refused.
- **Missing packages.** The default main file loads `graphicx`. When an inserted image needs `graphicx` or, for a `subfigure`, `subcaption`, and the main file doesn't load it, a toast offers "Add to main.tex", which adds the `\usepackage` line before `\begin{document}`.
- **No placeholder in the text.** The reference is inserted once the upload finishes, at the position the cursor had, mapped through other members' edits. Until then a toast shows progress. A failed upload (too large, over the storage limit) leaves the text untouched and says why in a toast.
- **Toasts for every upload.** A global toaster (shadcn `Sonner`) reports upload progress and errors, from the editor and from the file tree alike; the panel at the bottom of the tree goes.

## Alternatives

- **A placeholder such as `![Uploading…]()`**: shows progress where the image will be, but every member sees it, and it stays behind when the upload fails or the tab closes.
- **Images next to the edited file, or a prompt for the folder on each paste**: the first scatters images and gives LaTeX paths that depend on the file; the second brings back the friction this removes.
- **Always a bare `\includegraphics`**: never floats away, but nearly every image wants a caption and a label, and typing the `figure` around it is the chore.
- **Converting SVG to PNG**: a raster defeats the point of a vector; a PDF keeps it.
- **Adding missing packages silently**: changes the preamble behind the member's back.

## Consequences

- The `\usepackage` hint and the subfigure rules make the editor read the main file's preamble and the `figure` around the cursor.
- Moving an image or its folder still breaks the paths already in the text, as it does today; updating references on a move is a separate decision.
