export interface SearchableFile {
  id: string;
  path: string;
  text: string;
}

export interface SearchMatch {
  line: number;
  text: string;
  from: number;
  to: number;
}

export interface FileMatches {
  id: string;
  path: string;
  matches: SearchMatch[];
}

export interface ProjectSearchOptions {
  regex?: boolean;
  glob?: string;
  contextLines?: number;
  limit?: number;
}

export interface ProjectSearchMatch extends SearchMatch {
  before: string[];
  after: string[];
}

export interface ProjectFileMatches {
  id: string;
  path: string;
  matches: ProjectSearchMatch[];
}

export interface ProjectSearchResult {
  files: ProjectFileMatches[];
  truncated: boolean;
}

export const MAX_MATCHES = 1000;

export function searchFiles(
  files: SearchableFile[],
  query: string,
  limit = MAX_MATCHES,
): { files: FileMatches[]; truncated: boolean } {
  const needle = query.toLowerCase();
  const results: FileMatches[] = [];
  if (!needle.trim()) return { files: results, truncated: false };
  let count = 0;
  for (const file of files.toSorted((a, b) => a.path.localeCompare(b.path))) {
    const matches: SearchMatch[] = [];
    for (const [i, text] of file.text.split("\n").entries()) {
      const haystack = text.toLowerCase();
      for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
        if (count === limit) {
          if (matches.length > 0) results.push({ id: file.id, path: file.path, matches });
          return { files: results, truncated: true };
        }
        matches.push({ line: i + 1, text, from: at, to: at + needle.length });
        count++;
      }
    }
    if (matches.length > 0) results.push({ id: file.id, path: file.path, matches });
  }
  return { files: results, truncated: false };
}

function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "{") {
      const close = pattern.indexOf("}", i + 1);
      if (close !== -1) {
        const alts = pattern
          .slice(i + 1, close)
          .split(",")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        out += `(?:${alts.join("|")})`;
        i = close;
      } else {
        out += "\\{";
      }
    } else if (/[.+^$()|[\]\\}]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

function findLineMatches(
  text: string,
  needle: string,
  regex: RegExp | null,
): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  if (regex) {
    regex.lastIndex = 0;
    for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
      ranges.push({ from: match.index, to: match.index + match[0].length });
      if (match[0].length === 0) {
        if (regex.lastIndex >= text.length) break;
        regex.lastIndex++;
      }
    }
    return ranges;
  }
  const haystack = text.toLowerCase();
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    ranges.push({ from: at, to: at + needle.length });
  }
  return ranges;
}

export function searchProjectFiles(
  files: SearchableFile[],
  query: string,
  options?: ProjectSearchOptions,
): ProjectSearchResult {
  const useRegex = options?.regex === true;
  const limit = options?.limit ?? MAX_MATCHES;
  const context = Math.max(0, Math.floor(options?.contextLines ?? 0));
  const results: ProjectFileMatches[] = [];

  if (!query || (!useRegex && !query.trim())) {
    return { files: results, truncated: false };
  }

  const needle = query.toLowerCase();
  const regex = useRegex ? new RegExp(query, "gi") : null;
  const globRe = options?.glob ? globToRegExp(options.glob) : null;

  let count = 0;
  for (const file of files.toSorted((a, b) => a.path.localeCompare(b.path))) {
    if (globRe && !globRe.test(file.path)) continue;
    const lines = file.text.split("\n");
    const matches: ProjectSearchMatch[] = [];
    for (const [i, text] of lines.entries()) {
      for (const { from, to } of findLineMatches(text, needle, regex)) {
        if (count === limit) {
          if (matches.length > 0) results.push({ id: file.id, path: file.path, matches });
          return { files: results, truncated: true };
        }
        matches.push({
          line: i + 1,
          text,
          from,
          to,
          before: context > 0 ? lines.slice(Math.max(0, i - context), i) : [],
          after: context > 0 ? lines.slice(i + 1, i + 1 + context) : [],
        });
        count++;
      }
    }
    if (matches.length > 0) results.push({ id: file.id, path: file.path, matches });
  }
  return { files: results, truncated: false };
}
