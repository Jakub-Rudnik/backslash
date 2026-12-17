# Markdown roadmap

Ideas for Markdown projects after the first version ([ADR 0008](../adr/0008-markdown-projects.md)). Not decided, not ordered.

- **Mermaid diagrams.** MIT licensed. Lazy-load it (about 1 MB of JS) only when a ` `mermaid ``` block appears, cache the SVG to avoid flicker while typing, map its themes to ours, and check the SVG it puts in the DOM.
- **Includes.** One document from several `.md` files, like `\input` in LaTeX; Markdown has no syntax for it, so we'd pick one.
- **Clickable task lists.** Ticking `- [ ]` in the rendered view edits the file for everyone.
- **Rendered views in LaTeX projects.** Notes and READMEs next to the `.tex` files; the component is the same.
- **Scroll sync** between the editor and the rendered view, and a full-width reading mode.
- **Export through pandoc.** `lualatex` in the compile sandbox, for better typography than printing, as a second export.
