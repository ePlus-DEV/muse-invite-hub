import { withdrawalSignal } from "./catalog-publication.mjs";
import { account, aggregate } from "./contributors.mjs";
import { projectIssue, writeSnapshot } from "./d1-github-index.mjs";

export function projectActivity(row, {resolveLinks=true}={}) {
  const base = row.pull_request
    ? {number:row.number, updated_at:row.updated_at, merged:Boolean(row.pull_request.merged_at)}
    : {...(resolveLinks ? projectIssue(row) : {
        number:row.number,created_at:row.created_at,updated_at:row.updated_at
      }),withdrawn:withdrawalSignal(row)};
  return {...base, pr:Boolean(row.pull_request), author:account(row.user)};
}

const origin = "https://muse.eplus.dev/contributors/";
const day = 86400000;
const warn = message => console.warn("::warning title=Contributors::"+message);

async function previous(path, request) {
  const res = await request(origin+path,{redirect:"error",signal:AbortSignal.timeout(6000)});
  if (!res.ok) throw Error("No previous deployment");
  return res;
}

export async function commitStats(api, remaining, request, now) {
  let entries = [], at = null;
  try {
    const saved = await (await previous("contributors.json",request)).json();
    const date = Date.parse(saved.commitsAt);
    if (Number.isFinite(date) && date <= now && Array.isArray(saved.people)) {
      entries = saved.people.map(p=>({type:"User",id:p.id,login:p.login,contributions:p.commits}));
      at = new Date(date).toISOString();
      if (now-date < day) return {entries,at};
    }
  } catch { /* First publication or a missing cache. */ }
  const fresh = [];
  try {
    for (let page=1; page<=10 && remaining()>150; page++) {
      const batch = await api("repos/ePlus-DEV/muse-invite-hub/contributors?per_page=100&page="+page);
      if (!Array.isArray(batch)) break;
      fresh.push(...batch);
      if (batch.length<100) return {entries:fresh,at:new Date(now).toISOString()};
    }
  } catch { /* Never publish half a paginated result. */ }
  warn("Commit refresh deferred, keeping the last complete count when available.");
  return {entries,at};
}

export async function portraits(people, request, now) {
  const images = new Map();
  // Reuse only bounded, inert raster data. Never copy markup from a prior site.
  try {
    const svg = await (await previous("wall.svg",request)).text();
    for (const [,id,time,data] of svg.matchAll(/<image data-id="(\d+)" data-time="(\d+)" width="44" height="44" clip-path="url\(#round\)" xlink:href="(data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{1,22000})"/g)) {
      if (+time<=now && now-time<7*day) images.set(+id,{time:+time,data});
    }
  } catch { /* No cached portraits. */ }
  const queue = people.filter(p=>!images.has(p.id));
  const deadline = AbortSignal.timeout(45000);
  async function load() {
    while (queue.length && !deadline.aborted) {
      const {id} = queue.shift();
      try {
        const res = await request("https://avatars.githubusercontent.com/u/"+id+"?s=48",{
          redirect:"error",signal:AbortSignal.any([deadline,AbortSignal.timeout(4000)])
        });
        const mime = res.headers.get("content-type");
        if (!res.ok || !["image/png","image/jpeg","image/webp"].includes(mime)) continue;
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length && bytes.length<=16000)
          images.set(id,{time:now,data:"data:"+mime+";base64,"+bytes.toString("base64")});
      } catch { /* Show initials until the next build. */ }
    }
  }
  await Promise.all(Array.from({length:8},load));
  return images;
}

export async function syncContributors({history,catalog,feedback,api,remaining,client,request=fetch,now=Date.now()}) {
  const {entries,at} = await commitStats(api,remaining,request,now);
  const people = aggregate(history,catalog,feedback,entries);
  if (client) {
    try {
      await writeSnapshot(client,"contributors",people.map(({id,...rest})=>({number:id,...rest})),now,now);
    } catch { warn("D1 snapshot deferred. Check the deployed Worker version."); }
  }
  const images = await portraits(people,request,now);
  return {people,images,updated:new Date(now).toISOString(),commitsAt:at};
}
