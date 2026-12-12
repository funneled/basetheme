// The Liquid-only checks every tenant theme repo runs in CI (Brainz spec-theme-pipeline § Liquid only,
// decision-liquid-only, decision-js-budget). Plain Node, no dependencies, so a workflow can call it in
// any repo: `node scripts/theme-checks.mjs [theme root] [--allow-host <host>]… [--json]`.
// Theme Check itself runs separately (theme-check.mjs). The base theme's tests run this same file over
// themes/base/theme, so the base and every tenant repo are held to one set of rules.
//
// Rules (each offence fails the build):
//   external-script   <script src=…> with an absolute or protocol-relative URL
//   remote-script-tag a remote URL piped to script_tag
//   remote-js         import/fetch/sendBeacon to another host in theme JS (assets/*.js, inline <script>);
//                     the platform's /collect host may be allowed with --allow-host
//   cdn-css           a stylesheet <link> or CSS @import from another host (fonts come through font_url)
//   build-config      a package manager or bundler file anywhere in the repo, except .github/ and the dev
//                     tooling in .funneled/dev/ (lint, unit and e2e tests; never part of the theme)
//   js-file-budget    an assets/*.js file over 30 KB gzipped
//   js-page-budget    all theme JS plus every inline script over 160 KB gzipped (an upper bound for any page)
//   image-size        an image_tag without sizes or width, or an <img> without width and height
//   hashed-asset      an asset name with a content hash (RUM stack frames must map to stable files)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const KB = 1024;
export const FILE_BUDGET = 30 * KB;
export const PAGE_BUDGET = 160 * KB;

/** The folders Shopify reads; everything else in the repo (.github, README) is not theme code. */
export const THEME_FOLDERS = ["layout", "templates", "sections", "blocks", "snippets", "assets", "config", "locales"];

const BUILD_CONFIG =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|(webpack|vite|rollup|esbuild|tailwind|postcss|babel)\.config\.\w+|\.babelrc|tsconfig\.json)$/;

/** Folders where tooling config is allowed: CI, and the theme repo's lint/test tooling (never a theme build). */
export const DEV_TOOLING = [".github/", ".funneled/dev/"];

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    if (name === ".git" || name === "node_modules") return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const toPosix = (p) => p.split(sep).join("/");

/** 1-based line of a character offset. */
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

const gzipSize = (data) => gzipSync(typeof data === "string" ? Buffer.from(data, "utf8") : data).byteLength;

/** A URL literal's host, or null when it is same-origin (a path, or a Liquid expression). */
const hostOf = (url) => {
  const match = /^(?:https?:)?\/\/([^/'"`\s?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : null;
};

/**
 * Checks the theme at `root` (a repo root, or a theme folder such as themes/base/theme).
 * `repoRoot` is where build config is looked for (defaults to `root`).
 * Returns the offences, each `{ rule, file, line, message }`.
 */
export function checkTheme(root, options = {}) {
  const allowHosts = new Set((options.allowHosts ?? []).map((h) => h.toLowerCase()));
  const repoRoot = options.repoRoot ?? root;
  const offences = [];
  const add = (rule, file, line, message) => offences.push({ rule, file, line, message });

  const all = walk(repoRoot).map((p) => toPosix(relative(repoRoot, p)));
  for (const f of all)
    if (!DEV_TOOLING.some((dir) => f.startsWith(dir)) && BUILD_CONFIG.test(f))
      add("build-config", f, 1, "no package manager or bundler config in a theme repo");

  const themeFiles = walk(root)
    .map((p) => toPosix(relative(root, p)))
    .filter((f) => THEME_FOLDERS.includes(f.split("/")[0]));
  const read = (f) => readFileSync(join(root, f), "utf8");
  const text = themeFiles.filter((f) => /\.(liquid|js|css|json)$/.test(f));
  const liquid = themeFiles.filter((f) => f.endsWith(".liquid"));
  const jsAssets = themeFiles.filter((f) => f.startsWith("assets/") && f.endsWith(".js"));

  const remoteJs = (f, js, offset, source) => {
    const patterns = [
      /\bimport\s*\(\s*['"`]([^'"`]+)/g,
      /\bimport\s+[^;'"`]*?\bfrom\s*['"`]([^'"`]+)/g,
      /\bimport\s*['"`]([^'"`]+)/g,
      /\bfetch\(\s*['"`]([^'"`]+)/g,
      /\bsendBeacon\(\s*['"`]([^'"`]+)/g,
      /\bnew\s+(?:WebSocket|EventSource|Worker)\(\s*['"`]([^'"`]+)/g,
    ];
    for (const re of patterns) {
      for (const m of js.matchAll(re)) {
        const host = hostOf(m[1]);
        if (host && !allowHosts.has(host))
          add("remote-js", f, lineAt(source, offset + m.index), `JS reaches another host (${host}); theme JS is same-origin only`);
      }
    }
  };

  for (const f of text) {
    const src = read(f);
    for (const m of src.matchAll(/<script\b[^>]*\bsrc=["']?((?:https?:)?\/\/[^"'\s>]+)/gi))
      add("external-script", f, lineAt(src, m.index), `external script ${m[1]}`);
    for (const m of src.matchAll(/['"]((?:https?:)?\/\/[^'"]+)['"]\s*\|\s*script_tag/g))
      add("remote-script-tag", f, lineAt(src, m.index), `script_tag on ${m[1]}`);
    for (const m of src.matchAll(/<link\b[^>]*rel=["']?stylesheet[^>]*>/gi)) {
      const href = /href=["']?((?:https?:)?\/\/[^"'\s>]+)/i.exec(m[0]);
      if (href) add("cdn-css", f, lineAt(src, m.index), `stylesheet from ${href[1]}`);
    }
    for (const m of src.matchAll(/@import\s+(?:url\(\s*)?['"]?((?:https?:)?\/\/[^'")\s]+)/gi))
      add("cdn-css", f, lineAt(src, m.index), `CSS @import from ${m[1]}`);
  }

  for (const f of jsAssets) {
    const js = read(f);
    remoteJs(f, js, 0, js);
    const size = gzipSize(readFileSync(join(root, f)));
    if (size > FILE_BUDGET) add("js-file-budget", f, 1, `${(size / KB).toFixed(1)} KB gzipped; the budget is 30 KB per file`);
  }

  const inline = [];
  for (const f of liquid) {
    const src = read(f);
    for (const m of src.matchAll(/<script\b(?![^>]*\bsrc=)(?![^>]*type=["']?application\/(?:ld\+)?json)[^>]*>([\s\S]*?)<\/script>/gi)) {
      inline.push(m[1]);
      remoteJs(f, m[1], m.index + m[0].indexOf(m[1]), src);
    }
    for (const m of src.matchAll(/image_tag\s*:[\s\S]*?(?:}}|-%}|\n\s*-?%})/g))
      if (!/\b(sizes|width)\s*:/.test(m[0])) add("image-size", f, lineAt(src, m.index), "image_tag needs sizes, or width and height");
    for (const m of src.matchAll(/<img\s[^>]*>/gi))
      if (!(/\swidth=/i.test(m[0]) && /\sheight=/i.test(m[0]))) add("image-size", f, lineAt(src, m.index), "<img> needs width and height");
  }

  const pageTotal = jsAssets.reduce((n, f) => n + gzipSize(readFileSync(join(root, f))), 0) + gzipSize(inline.join("\n"));
  if (pageTotal > PAGE_BUDGET)
    add("js-page-budget", "assets", 1, `all theme JS and inline scripts are ${(pageTotal / KB).toFixed(1)} KB gzipped; the page budget is 160 KB`);

  for (const f of themeFiles.filter((f) => f.startsWith("assets/")))
    if (/[.-][0-9a-f]{8,}\.\w+$/.test(f)) add("hashed-asset", f, 1, "asset names stay stable (no content hash)");

  return { offences, jsGzipTotal: pageTotal, files: themeFiles.length };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const allowHosts = [];
  let root = ".";
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") json = true;
    else if (args[i] === "--allow-host") allowHosts.push(args[++i] ?? "");
    else root = args[i];
  }
  for (const h of (process.env.NF_ALLOW_HOSTS ?? "").split(",")) if (h.trim()) allowHosts.push(h.trim());
  const result = checkTheme(resolve(root), { allowHosts });
  if (json) console.log(JSON.stringify(result));
  else {
    for (const o of result.offences) console.log(`error ${o.file}:${o.line} [${o.rule}] ${o.message}`);
    console.log(`theme-checks: ${result.files} theme files, ${(result.jsGzipTotal / KB).toFixed(1)} KB JS gzipped, ${result.offences.length} offence(s)`);
  }
  process.exitCode = result.offences.length > 0 ? 1 : 0;
}
