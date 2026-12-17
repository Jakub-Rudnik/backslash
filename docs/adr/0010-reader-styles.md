# 10. Styles for the rendered view, with the rendered view in a sandboxed iframe

- Status: accepted
- Date: 2026-12-17

## Context

Every Markdown project's rendered view and export look the same, set by `reader.css`. Members want their own look: a serif paper for a thesis, denser notes, their own fonts and colours. CSS is the natural way to say that, but a style sheet written by one member runs in the browser of every other member. Inside the app's page it could style the app around the rendered view: cover the share dialog with a fake one, hide buttons, or read attributes of the app's elements through selectors and send them out through `url()`. Scoping it in the page (prefixed selectors, `@scope`, a shadow root) leaves us keeping a list of CSS features that reach outside, such as `position: fixed`, `@property`, `view-transition-name`, `@font-face` and `url()` hidden in custom properties, and that list grows with every browser release.

## Decision

- **A style per project, the same for every member.** A Markdown project has one style: a built-in style, and on top of it, optionally, a style sheet from the project. Both are stored in the project's Y.Doc like the image folder, so the rendered view and the export look the same for everyone. Editors and the owner change them; viewers see them.
- **Built-in styles.** Default (today's look), Serif (a serif text face, larger type, narrower column, justified paragraphs) and Compact (smaller type, tighter spacing), on system font stacks so no font is downloaded. Each follows the light and dark theme.
- **A style sheet is a `.css` text file.** `.css` becomes a text file extension, so members edit it together like any other file, and the rendered view updates as they type. It is referenced by file id like the main file, so it follows renames and moves; when it is deleted the project falls back to the built-in style alone.
- **The sheet goes on top of the built-in style.** `reader.css`, KaTeX, code highlighting and the built-in styles are in `@layer reader`; the sheet is unlayered, so its rules win without fighting specificity.
- **Choosing.** A Style menu in the reader header, next to Export, lists the built-in styles, then None and the project's `.css` files, then "New style sheet", which creates `style.css` and opens it. The starter shows that the root is an `<article>`, the colour variables, the `.dark` class and `@media print` / `@page` for the export. Viewers don't see the menu.
- **The rendered view is a sandboxed iframe, always.** Every rendered view, with a style sheet or without, renders in an iframe with `sandbox="allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox"` and no `allow-same-origin`; popups let external links open in a new tab, and modals let it print. The browser gives it an opaque origin, so no CSS or HTML inside it can touch the app's page, its storage or its cookies, and no second domain is needed. A small entry of the web build runs in it: it receives the file's text, the project's paths, image blobs, the style, the theme and its colour variables through `postMessage`, renders with the same unified pipeline, and sends back clicks on links to project files. It keeps its scroll position across updates.
- **The sheet is resolved, not policed.** The iframe is the boundary, so the sheet is not checked for what it may style. Each `url()` and `@import` is resolved like an image path ([ADR 0008](0008-markdown-projects.md)): relative to the `.css` file, or to the project root when it starts with `/`. A project image or font loads through the blob fetch as an object URL; an `http`/`https` URL stays as it is, so a pasted Google Fonts `@import` works; a URL to the app's own origin, and anything else, is dropped. A project `.css` file can't be imported: a project has one style sheet. The resolver decodes CSS escapes first, so `\75 rl(...)` can't slip past it.
- **Export prints the same iframe.** The export opens a hidden copy of the rendered view's iframe, so it works while the Reader is hidden, as from the command palette. The copy opens every `details`, waits for images and fonts, and prints itself with `print.css`, always in the light theme. The sheet's `@media print` and `@page` rules apply.
- **No error panel.** CSS the browser can't parse is ignored, as on any web page; dropped URLs are not reported.

## Alternatives

- **Prefixing every selector** with `.reader-content`, with our own CSS parser: every selector form (`:is()`, `:has()`, nesting, pseudo-elements, a stray `}`) must be rewritten correctly, and `position: fixed` still draws over the app.
- **`@scope (.reader-content)` around the sheet's text**: a closing brace escapes the wrapper, so it needs a parser anyway, and fixed positioning still escapes.
- **A shadow root with a sanitized sheet** (the first draft of this ADR): selectors can't leave it and `contain: paint` keeps painting inside, but document-wide features (`@property`, `@font-face`, `view-transition-name`, `url()` in custom properties) must each be found and stripped by us, forever. `#` links, `@font-face` and `@page` don't work inside it either.
- **The iframe only when a project has a style sheet**: two rendering paths, and the protection against a bypass of the HTML sanitizer would cover some projects only.
- **A style sheet per file through front matter** (`css: notes.css`): more control, but adds syntax we don't parse today, and one look per project is the common case. It can be added on top later.
- **CSS per member, as a preference**: each member's export would look different. Personal reading settings (text size, column width, ignoring the project's style) are a different thing from the document's look and stay a possible preference for later.
- **Project files only in `url()`**: no request leaves the server, but external images ([ADR 0008](0008-markdown-projects.md)) already tell a server who views a file, and web fonts would need uploading.

## Consequences

- A bypass of `rehype-sanitize` or KaTeX now runs script in the opaque origin, not in the app.
- `.css` files added from then on are text files, in LaTeX projects too; `.css` files uploaded before stay uploaded files and can't be chosen as a style sheet.
- The iframe's script, KaTeX's fonts and the other static assets it loads are requested from an opaque origin, so Caddy sends `Access-Control-Allow-Origin: *` for the web build's static files, and the Vite dev and preview servers allow the `null` origin.
- Tailwind classes don't reach the rendered view; everything it shows, including the image placeholder, is styled in `reader.css`.
- Keys pressed in the iframe don't reach the app: `Ctrl+S` and the other app shortcuts are forwarded through `postMessage`. The iframe ignores the pointer while a pane is being resized, so the splitter keeps working over it. `Ctrl+F` searches only the rendered view when it has focus.
- Image blobs are sent to the iframe, which makes its own object URLs; project files can't be fetched from it directly.
