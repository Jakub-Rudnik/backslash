import { describe, expect, test } from "vite-plus/test";
import { rewriteStyleSheetUrls, styleSheetTarget, styleSheetUrls } from "./style-sheet";

describe("style sheet URLs", () => {
  test("finds url(), @import strings and image-set() strings, not strings or comments elsewhere", () => {
    const css = [
      '@import "fonts.css";',
      "@import url(https://fonts.example/css2?family=Inter);",
      "/* url(comment.png) */",
      'p::before { content: "url(fake.png)"; }',
      'h1 { background: URL( \'a b.png\' ) , url("q\\"uote.png"); }',
      'div { background-image: image-set("x1.png" 1x, url(x2.png) 2x); }',
      "span { background: myurl(no.png); }",
      '@font-face { font-family: "Paper"; src: url(/fonts/paper.woff2) format("woff2"); }',
    ].join("\n");
    expect(styleSheetUrls(css)).toEqual([
      "fonts.css",
      "https://fonts.example/css2?family=Inter",
      "a b.png",
      'q"uote.png',
      "x1.png",
      "x2.png",
      "/fonts/paper.woff2",
    ]);
  });

  test("rewrites each URL, quoting the result, and voids the ones the resolver refuses", () => {
    const css = '@import "a.css"; p { background: url(b.png) } q { cursor: url("c.cur"), auto }';
    const out = rewriteStyleSheetUrls(css, (url) => (url === "b.png" ? 'blob:x/"1' : null));
    expect(out).toBe('@import none; p { background: url("blob:x/\\"1") } q { cursor: none, auto }');
  });

  test("decodes escapes in function names, at-rules and URLs", () => {
    const css = [
      "a { background: \\75 rl(/api/me); }",
      '@\\69mport "\\2f api/x";',
      'b { background: \\69 mage-set("y.png" 1x); }',
      "c { background: url(\\2f\\2f evil.example/z.png); }",
      "d { background: url(a\\).png); }",
    ].join("\n");
    expect(styleSheetUrls(css)).toEqual([
      "/api/me",
      "/api/x",
      "y.png",
      "//evil.example/z.png",
      "a).png",
    ]);
    expect(rewriteStyleSheetUrls(css, () => null)).toBe(
      [
        "a { background: none; }",
        "@\\69mport none;",
        "b { background: \\69 mage-set(none 1x); }",
        "c { background: none; }",
        "d { background: none; }",
      ].join("\n"),
    );
  });

  test("leaves a sheet without URLs as it is", () => {
    const css = "article { max-width: 40rem; } @media print { p { color: black } }";
    expect(rewriteStyleSheetUrls(css, () => "nope")).toBe(css);
  });
});

describe("styleSheetTarget", () => {
  const origin = "https://tex.example";

  test("resolves project paths relative to the sheet, or the root with a leading slash", () => {
    expect(styleSheetTarget("../fonts/a.woff2", "styles/main.css", origin)).toEqual({
      kind: "project",
      path: "fonts/a.woff2",
    });
    expect(styleSheetTarget("/img/bg.png", "styles/main.css", origin)).toEqual({
      kind: "project",
      path: "img/bg.png",
    });
    expect(styleSheetTarget("../../x.png", "styles/main.css", origin)).toBeNull();
  });

  test("keeps http and https URLs, but not the app's own origin or other schemes", () => {
    expect(styleSheetTarget("https://fonts.example/a.woff2", "s.css", origin)).toEqual({
      kind: "external",
      url: "https://fonts.example/a.woff2",
    });
    expect(styleSheetTarget("//cdn.example/a.png", "s.css", origin)).toEqual({
      kind: "external",
      url: "https://cdn.example/a.png",
    });
    expect(styleSheetTarget("https://tex.example/api/me", "s.css", origin)).toBeNull();
    expect(styleSheetTarget("data:image/png;base64,AAAA", "s.css", origin)).toBeNull();
    expect(styleSheetTarget("javascript:alert(1)", "s.css", origin)).toBeNull();
    expect(styleSheetTarget("#filter", "s.css", origin)).toBeNull();
    expect(styleSheetTarget("  ", "s.css", origin)).toBeNull();
  });
});
