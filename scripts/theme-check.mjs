// Shopify's Theme Check (@shopify/theme-check-node, the engine behind `shopify theme check`) over a
// tenant theme repo, so CI needs no Shopify login. The package isn't vendored (a theme repo holds no
// package.json): the workflow installs it into a scratch directory and passes it with --modules.
//   node scripts/theme-check.mjs [theme root] --modules <dir containing node_modules> [--json]
// Prints every offence; exits 1 on any error (severity 0). Config: .theme-check.yml at the theme root.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
let root = ".";
let modules = process.env.NF_THEME_CHECK_MODULES ?? ".";
let json = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") json = true;
  else if (args[i] === "--modules") modules = args[++i] ?? modules;
  else root = args[i];
}
const themeRoot = resolve(root);
const { themeCheckRun } = createRequire(join(resolve(modules), "package.json"))("@shopify/theme-check-node");
const config = join(themeRoot, ".theme-check.yml");
const ERROR = 0;

const { offenses } = await themeCheckRun(themeRoot, existsSync(config) ? config : undefined, () => {});
const rows = offenses.map((o) => ({
  check: o.check,
  severity: o.severity,
  file: relative(themeRoot, fileURLToPath(o.uri)),
  line: o.start.line + 1,
  message: o.message,
}));
if (json) console.log(JSON.stringify(rows));
else {
  for (const o of rows) console.log(`${o.severity === ERROR ? "error" : o.severity === 1 ? "warning" : "info"} ${o.file}:${o.line} [${o.check}] ${o.message}`);
  const errors = rows.filter((o) => o.severity === ERROR).length;
  console.log(`theme-check: ${errors} error(s), ${rows.length - errors} other offence(s)`);
  process.exitCode = errors > 0 ? 1 : 0;
}
