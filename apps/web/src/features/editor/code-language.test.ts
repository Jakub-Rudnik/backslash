import { defaultHighlightStyle, LanguageSupport, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { describe, expect, test } from "vite-plus/test";
import { matchLanguageDescription, resolveLanguage } from "./code-language";

describe("matchLanguageDescription", () => {
  test("returns null for built-in LaTeX and Markdown paths", () => {
    for (const path of ["main.tex", "pkg.sty", "book.cls", "doc.LTX", "README.md", "notes.MD"]) {
      expect(matchLanguageDescription(path), path).toBeNull();
    }
  });

  test("matches code and config files including nested paths, case variations, and aliases", () => {
    const cases: [string, string][] = [
      ["script.py", "Python"],
      ["scripts/ANALYZE.PY", "Python"],
      ["src/app.ts", "TypeScript"],
      ["src/App.tsx", "TSX"],
      ["index.js", "JavaScript"],
      ["main.c", "C"],
      ["main.cpp", "C++"],
      ["App.java", "Java"],
      ["src/lib.rs", "Rust"],
      ["cmd/main.go", "Go"],
      ["data.json", "JSON"],
      ["config/settings.jsonc", "JSON"],
      ["deploy/ci.yaml", "YAML"],
      ["deploy/ci.yml", "YAML"],
      ["Cargo.toml", "TOML"],
      ["scripts/build.sh", "Shell"],
      ["scripts/build.zsh", "Shell"],
      ["schema.sql", "SQL"],
      ["index.html", "HTML"],
      ["styles/app.css", "CSS"],
      ["styles/app.scss", "SCSS"],
      ["docker/Dockerfile", "Dockerfile"],
      ["docker/dockerfile", "Dockerfile"],
      ["src/CMakeLists.txt", "CMake"],
      ["src/cmakelists.txt", "CMake"],
      ["app.conf", "Properties files"],
      ["patch.diff", "diff"],
    ];
    for (const [path, expected] of cases) {
      expect(matchLanguageDescription(path)?.name, path).toBe(expected);
    }
  });

  test("returns null for unmatched plain text files", () => {
    for (const path of ["notes.txt", "data.csv", "Makefile", "output.log"]) {
      expect(matchLanguageDescription(path), path).toBeNull();
    }
  });
});

describe("resolveLanguage", () => {
  test("resolves LaTeX and Markdown synchronously without async loading", () => {
    const tex = resolveLanguage({ paths: ["main.tex"], current: "main.tex" });
    expect(tex.load).toBeNull();
    expect(Array.isArray(tex.initial) && tex.initial.length > 0).toBe(true);

    const md = resolveLanguage({ paths: ["notes.md"], current: "notes.md" });
    expect(md.load).toBeNull();
    expect(Array.isArray(md.initial) && md.initial.length > 0).toBe(true);
  });

  test("loads code language lazily, caches it, and works with light and dark highlight styles", async () => {
    const first = resolveLanguage({ paths: ["script.py"], current: "script.py" });
    expect(first.initial).toEqual([]);
    expect(first.load).not.toBeNull();

    const support = await first.load!();
    expect(support).toBeInstanceOf(LanguageSupport);

    const lightState = EditorState.create({
      doc: "def hello():\n    return 42\n",
      extensions: [support, syntaxHighlighting(defaultHighlightStyle)],
    });
    const darkState = EditorState.create({
      doc: "def hello():\n    return 42\n",
      extensions: [support, syntaxHighlighting(oneDarkHighlightStyle)],
    });
    expect(lightState.doc.toString()).toContain("def hello");
    expect(darkState.doc.toString()).toContain("def hello");

    const second = resolveLanguage({ paths: ["other.py"], current: "other.py" });
    expect(second.load).toBeNull();
    expect(second.initial).toBe(support);
  });

  test("returns empty extensions for unmatched files", () => {
    const plain = resolveLanguage({ paths: ["notes.txt"], current: "notes.txt" });
    expect(plain.initial).toEqual([]);
    expect(plain.load).toBeNull();
  });
});
