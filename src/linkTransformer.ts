export interface CompiledPatterns {
  patterns: RegExp[];
  errors: { line: number; source: string; message: string }[];
}

export function compilePatterns(raw: string[]): CompiledPatterns {
  const patterns: RegExp[] = [];
  const errors: CompiledPatterns["errors"] = [];
  raw.forEach((source, i) => {
    const trimmed = source.trim();
    if (!trimmed) return;
    try {
      patterns.push(new RegExp(trimmed));
    } catch (e) {
      errors.push({
        line: i + 1,
        source: trimmed,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  });
  return { patterns, errors };
}

interface ParsedTarget {
  folder: string;
  basename: string;
  extension: string;
  subpath: string;
}

export function parseTarget(target: string): ParsedTarget {
  const hashIdx = target.indexOf("#");
  const path = hashIdx === -1 ? target : target.slice(0, hashIdx);
  const subpath = hashIdx === -1 ? "" : target.slice(hashIdx);

  const slashIdx = path.lastIndexOf("/");
  const folder = slashIdx === -1 ? "" : path.slice(0, slashIdx + 1);
  const nameWithExt = slashIdx === -1 ? path : path.slice(slashIdx + 1);

  const dotIdx = nameWithExt.lastIndexOf(".");
  const basename = dotIdx <= 0 ? nameWithExt : nameWithExt.slice(0, dotIdx);
  const extension = dotIdx <= 0 ? "" : nameWithExt.slice(dotIdx);

  return { folder, basename, extension, subpath };
}

export function stripDisplay(basename: string, patterns: RegExp[]): string {
  let out = basename;
  for (const p of patterns) out = out.replace(p, "");
  return out.trim();
}

export function isIgnored(target: string, ignoredPrefixes: string[]): boolean {
  const path = target.split("#", 1)[0];
  return ignoredPrefixes.some((p) => p && path.startsWith(p));
}

export function matchesAnyRegex(text: string, res: RegExp[]): boolean {
  return res.some((r) => r.test(text));
}

export interface AliasPostProcess {
  trimPunctuation?: boolean;
  underscoresToSpaces?: boolean;
  titleCase?: boolean;
}

export function postProcessAlias(alias: string, opts: AliasPostProcess): string {
  let out = alias;
  if (opts.underscoresToSpaces) out = out.replace(/[_-]+/g, " ");
  if (opts.trimPunctuation) out = out.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
  if (opts.titleCase) {
    out = out
      .split(/(\s+)/)
      .map((w) =>
        /\s+/.test(w) || w.length === 0
          ? w
          : w[0].toUpperCase() + w.slice(1).toLowerCase(),
      )
      .join("");
  }
  return out;
}

export interface BuildOptions {
  patterns: RegExp[];
  ignoredPrefixes: string[];
  allowedPrefixes?: string[];
  ignoredFilenameRegexes?: RegExp[];
  minAliasLength?: number;
  aliasPostProcess?: AliasPostProcess;
}

/**
 * Given a raw link target (the text between [[ and ]]),
 * returns the stripped display alias, or null when no rewrite applies.
 */
export function computeAlias(
  target: string,
  opts: BuildOptions,
): string | null {
  if (isIgnored(target, opts.ignoredPrefixes)) return null;

  if (opts.allowedPrefixes && opts.allowedPrefixes.length > 0) {
    const path = target.split("#", 1)[0];
    if (!opts.allowedPrefixes.some((p) => p && path.startsWith(p))) return null;
  }

  const { basename } = parseTarget(target);
  if (!basename) return null;

  if (opts.ignoredFilenameRegexes && opts.ignoredFilenameRegexes.length > 0) {
    if (matchesAnyRegex(basename, opts.ignoredFilenameRegexes)) return null;
  }

  let stripped = stripDisplay(basename, opts.patterns);
  if (!stripped || stripped === basename) return null;

  if (opts.aliasPostProcess) stripped = postProcessAlias(stripped, opts.aliasPostProcess).trim();
  if (!stripped || stripped === basename) return null;

  const minLen = opts.minAliasLength ?? 1;
  if (stripped.length < minLen) return null;

  return stripped;
}

const LINK_RE = /(!?)\[\[([^\[\]\|\n]+?)\]\]/g;
const ANY_LINK_RE = /(!?)\[\[([^\[\]\n]+?)\]\]/g;

export function findLinkAt(
  line: string,
  offset: number,
): { from: number; to: number; bang: string; inner: string } | null {
  ANY_LINK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANY_LINK_RE.exec(line)) !== null) {
    const from = m.index;
    const to = from + m[0].length;
    if (offset >= from && offset <= to) {
      return { from, to, bang: m[1], inner: m[2] };
    }
  }
  return null;
}

export function splitPiped(inner: string): { target: string; alias: string | null } {
  const idx = inner.indexOf("|");
  if (idx === -1) return { target: inner, alias: null };
  return { target: inner.slice(0, idx), alias: inner.slice(idx + 1) };
}

export function rewriteText(
  text: string,
  opts: BuildOptions,
  transformEmbeds: boolean,
): { text: string; count: number } {
  let count = 0;
  const out = text.replace(LINK_RE, (match, bang: string, target: string) => {
    if (bang && !transformEmbeds) return match;
    const alias = computeAlias(target, opts);
    if (alias === null) return match;
    count++;
    return `${bang}[[${target}|${alias}]]`;
  });
  return { text: out, count };
}
