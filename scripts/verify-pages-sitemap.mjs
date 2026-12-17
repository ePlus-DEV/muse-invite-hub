// Run the same independent bundle checks in PR validation and before publication.
import fs from "node:fs";

const entries = JSON.parse(fs.readFileSync("_site/data/invites.json", "utf8"));
const expectedUrls = [
  'https://muse.eplus.dev/',
  'https://muse.eplus.dev/countries/',
  'https://muse.eplus.dev/contributors/',
  ...entries.map(({code}) => 'https://muse.eplus.dev/codes/' + code + '/')
];
const sitemap = fs.readFileSync('_site/sitemap.xml', 'utf8');
const actualUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
if (JSON.stringify(actualUrls) !== JSON.stringify(expectedUrls)) {
  throw Error('Production sitemap must include Home, Country map, contributors and every published code exactly once');
}

for (const name of ["index.html", "badge.svg", "wall.svg", "contributors.json"]) {
  const path = "_site/contributors/" + name;
  const stat = fs.statSync(path);
  if (!stat.isFile() || !stat.size) throw Error("Missing or empty " + path);
}
console.log("Verified " + actualUrls.length + " sitemap entries and contributor assets");
