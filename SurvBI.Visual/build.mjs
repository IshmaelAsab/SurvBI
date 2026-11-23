// Offline packager: produces dist/<guid>.<version>.pbiviz without powerbi-visuals-tools.
// Bundles src/plugin.ts with esbuild and writes the same package layout `pbiviz package` emits:
//   package.json + resources/<guid>.pbiviz.json (visual metadata, capabilities, js, css, icon).
// Usage: npm install && npm run build      (uses the local esbuild package)
//    or: node build.mjs --esbuild /path/to/esbuild
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const argIdx = process.argv.indexOf("--esbuild");
const ESBUILD = argIdx > 0 ? process.argv[argIdx + 1] : process.env.ESBUILD;
const PYTHON = process.platform === "win32" ? "python" : "python3";
const pbiviz = JSON.parse(readFileSync("pbiviz.json", "utf8"));
const caps = JSON.parse(readFileSync("capabilities.json", "utf8"));
const css = readFileSync(pbiviz.style, "utf8");
const icon = "data:image/png;base64," + readFileSync(pbiviz.assets.icon).toString("base64");
const { guid, displayName } = pbiviz.visual;

mkdirSync(".tmp", { recursive: true });
const defines = {
  __PLUGIN_NAME__: JSON.stringify(guid),
  __DISPLAY_NAME__: JSON.stringify(displayName),
  __API_VERSION__: JSON.stringify(pbiviz.apiVersion),
};
if (ESBUILD) {
  execFileSync(ESBUILD, [
    "src/plugin.ts", "--bundle", "--format=iife", `--global-name=${guid}`, "--target=es2019",
    ...Object.entries(defines).map(([k, v]) => `--define:${k}=${v}`),
    "--legal-comments=none", "--outfile=.tmp/visual.js",
  ], { stdio: "inherit" });
} else {
  const esbuild = await import("esbuild");
  esbuild.buildSync({
    entryPoints: ["src/plugin.ts"], bundle: true, format: "iife", globalName: guid, target: "es2019",
    define: defines, legalComments: "none", outfile: ".tmp/visual.js",
  });
}
const js = readFileSync(".tmp/visual.js", "utf8");

const visual = { ...pbiviz.visual };
const resource = {
  visual,
  apiVersion: pbiviz.apiVersion,
  author: pbiviz.author,
  assets: pbiviz.assets,
  externalJS: [],
  style: pbiviz.style,
  capabilities: caps,
  dependencies: null,
  stringResources: {},
  content: { js, css, iconBase64: icon },
  visualEntryPoint: "",
};
const pkg = {
  visual,
  metadata: { pbivizjson: { resourceId: "rId0" } },
  resources: [{ resourceId: "rId0", sourceType: 5, file: `resources/${guid}.pbiviz.json` }],
  author: pbiviz.author,
};

const stage = ".tmp/pkg";
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "resources"), { recursive: true });
writeFileSync(join(stage, "package.json"), JSON.stringify(pkg, null, 2));
writeFileSync(join(stage, "resources", `${guid}.pbiviz.json`), JSON.stringify(resource));
mkdirSync("dist", { recursive: true });
const out = `dist/${guid}.${visual.version}.pbiviz`;
rmSync(out, { force: true });
execFileSync(PYTHON, ["-c",
  "import sys,zipfile,os\nz=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED)\n" +
  "for f in ['package.json','resources/'+sys.argv[3]+'.pbiviz.json']: z.write(os.path.join(sys.argv[2],f),f)\nz.close()",
  out, stage, guid], { stdio: "inherit" });
console.log(`Packaged ${out} (${(js.length / 1024).toFixed(1)} KB js, api ${pbiviz.apiVersion})`);
