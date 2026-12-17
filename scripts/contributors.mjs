import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const positive = n => Number.isSafeInteger(n) && n > 0;
export function account(user) {
  if (user?.type !== "User" || !positive(user.id) || typeof user.login !== "string" ||
      !/^[a-z\d][a-z\d-]{0,38}$/i.test(user.login) || /^(eplus-bot|ghost)$/i.test(user.login)) return null;
  return { id: user.id, login: user.login };
}

export function aggregate(history, catalog, feedback, commits) {
  const people = new Map();
  function person(id, login = null) {
    if (!people.has(id)) people.set(id, { id, login, issues:0, prs:0, merged:0, codes:0, feedback:0, commits:0 });
    const row = people.get(id);
    if (login) row.login = login;
    return row;
  }
  for (const item of catalog) {
    const user = account({ type:"User", id:item.submittedById, login:item.submittedBy });
    if (user) person(user.id, user.login).codes++;
    for (const id of Object.keys(feedback(item.code)?.users ?? {})) {
      if (positive(Number(id))) person(Number(id)).feedback++;
    }
  }
  for (const entry of commits) {
    const user = account(entry);
    if (user && positive(entry.contributions)) person(user.id, user.login).commits = entry.contributions;
  }
  // Issue and PR numbers share one namespace. The latest observation wins.
  const unique = new Map(history.map(row => [row.number, row]));
  for (const row of [...unique.values()].sort((a,b) => Date.parse(a.updated_at) - Date.parse(b.updated_at))) {
    const user = account({ ...row.author, type:"User" });
    if (!user) continue;
    const p = person(user.id, user.login);
    if (row.pr) {
      p.prs++;
      if (row.merged) p.merged++;
    } else p.issues++;
  }
  const total = p => p.issues + p.prs + p.commits + p.feedback;
  return [...people.values()].sort((a,b) => total(b)-total(a) || b.codes-a.codes || a.id-b.id);
}

const svg = (w,h,content) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="system-ui,sans-serif" text-anchor="middle">${content}</svg>`;

export function wall(people, images) {
  const cells = people.map(({id,login},i) => {
    const image = images.get(id);
    const face = image
      ? `<image data-id="${id}" data-time="${image.time}" width="44" height="44" clip-path="url(#round)" xlink:href="${image.data}"/>`
      : `<circle cx="22" cy="22" r="22" fill="hsl(${id%360},52%,36%)"/><text x="22" y="29" fill="white" font-size="20">${login?.[0].toUpperCase() ?? "✦"}</text>`;
    return `<g transform="translate(${4+i%15*52} ${4+Math.floor(i/15)*52})"><title>${login ?? id}</title>${face}</g>`;
  });
  return svg(780, Math.max(1,Math.ceil(people.length/15))*52,
    '<defs><clipPath id="round"><circle cx="22" cy="22" r="22"/></clipPath></defs>'+cells.join("\n"));
}

export function writeContributors(root, data, preview = false) {
  const {people, images, updated, commitsAt} = data;
  const dir = join(root,"contributors");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"contributors.json"),JSON.stringify({updated,commitsAt,people})+"\n");
  writeFileSync(join(dir,"wall.svg"),wall(people, images));
  writeFileSync(join(dir,"badge.svg"),svg(166,24,`<rect width="166" height="24" rx="5" fill="#196757"/><path fill="#273348" d="M0 0h108v24H0z"/><g fill="white" font-size="12"><text x="54" y="16">Contributors</text><text x="137" y="16">${people.length}</text></g>`));
  const rows = people.map((p,i) => `<tr><td>${i+1}</td><th scope="row">${p.login ? `<a href="https://github.com/${p.login}">@${p.login}</a>` : `GitHub #${p.id}`}</th>${["issues","prs","merged","codes","feedback","commits"].map(k=>`<td>${k==="commits" && !commitsAt ? "—" : p[k]}</td>`).join("")}</tr>`);
  writeFileSync(join(dir,"index.html"),`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${preview ? '<meta name="robots" content="noindex,nofollow">' : '<link rel="canonical" href="https://muse.eplus.dev/contributors/">'}
<title>Community contributors · Muse Invite Hub</title>
<style>
:root{color-scheme:light dark;font:16px/1.55 system-ui;--accent:light-dark(#146954,#78e4c5)}
main{max-width:58rem;margin:auto;padding:2rem 1rem}a{color:var(--accent)}h1{line-height:1.1;letter-spacing:-.04em;font-size:clamp(2rem,6vw,3.5rem)}
img{display:block;max-width:100%;margin:2rem auto}div{overflow:auto}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:.65rem;text-align:right;border-bottom:1px solid #8895aa55}tbody th{text-align:left}tbody tr:hover{background:#8597ae18}small{opacity:.85}
</style><main><a href="../">← Muse Invite Hub</a>
<h1>${people.length} community contributors</h1>
<p>${updated ? "Thanks to everyone who opened issues, proposed changes, committed code or shared reviewed feedback." : "Catalog preview only. GitHub activity is available on the production site."}</p>
<img src="wall.svg" alt="Contributor portraits in ranking order">
<h2>Contributions by GitHub account</h2>
<p>Ranked by issues, pull requests, commits and reviewed feedback combined. Merged PRs and published codes are shown separately to avoid counting them twice.</p>
<div tabindex="0" role="region" aria-label="Contributor statistics"><table><thead><tr><th>#</th><th>Account</th><th>Issues</th><th>PRs</th><th>Merged</th><th>Codes</th><th>Feedback</th><th>Commits</th></tr></thead><tbody>${rows.join("\n")}</tbody></table></div>
<p><small>${updated ? "Updated "+updated+" · Commits "+(commitsAt ?? "unavailable")+" · " : ""}<a href="contributors.json">JSON</a></small></p></main></html>`);
}
