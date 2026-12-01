import { readFileSync, writeFileSync } from "node:fs";

// Hosted PRs can have a newer UI than the renderer on main. Keep the three
// root-entry views in sync with their canonical, no-JavaScript HTML pages.
const root = new URL("../", import.meta.url);
const layouts = {};
for (const name of ["random", "directory", "contribute"]) {
  const html = readFileSync(new URL(name + "/index.html", root), "utf8");
  const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
  const main = html.match(/<main id="main-content">([\s\S]*?)<\/main>/)?.[1];
  if (!title || !main) throw Error("Missing title or main in " + name + "/index.html");
  layouts[name] = {
    title,
    main: main.trim().replace(/\b(href|src)="\.\.\//g, '$1="./')
  };
}

const output = new URL("assets/preview-views.js", root);
const source = "// Generated from the three route pages by node scripts/preview-views.mjs.\n" +
  "window.MusePreviewViews = " + JSON.stringify(layouts, null, 2) + ";\n";
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== source) throw Error("Run node scripts/preview-views.mjs after changing a route page.");
} else {
  writeFileSync(output, source);
}
