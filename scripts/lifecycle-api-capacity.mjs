// GitHub's rate_limit endpoint does not consume core REST quota.
// Only explicitly identified throttling is deferred; permissions and other
// errors remain visible failures. Never switch credentials to evade limits.
export const MIN_CORE_REQUESTS=100;
export function isRateLimited(status,headers,message="") {
  return status===429 || (status===403 && (
    headers?.get("x-ratelimit-remaining")==="0" ||
    Boolean(headers?.get("retry-after")) ||
    /(?:API rate limit exceeded|secondary rate limit|rate limit exceeded)/i.test(message)
  ));
}
export function capacityDecision(payload,min=MIN_CORE_REQUESTS) {
  const core=payload?.resources?.core;
  if(!Number.isSafeInteger(core?.remaining)||core.remaining<0||
    !Number.isSafeInteger(core?.reset)||core.reset<=0)throw Error("Invalid GitHub core rate limit response");
  return {ready:core.remaining>=min,remaining:core.remaining,reset:core.reset};
}
export class RateLimitDeferred extends Error {
  constructor(message) {super(message);this.name="RateLimitDeferred";}
}
export async function ensureCoreCapacity(token,request=fetch) {
  const response=await request("https://api.github.com/rate_limit",{
    headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},
    signal:AbortSignal.timeout(15000)
  });
  if(!response.ok) {
    const body=await response.text();
    if(isRateLimited(response.status,response.headers,body))throw new RateLimitDeferred("GitHub throttled capacity check");
    throw Error("GitHub rate_limit HTTP "+response.status);
  }
  const capacity=capacityDecision(await response.json());
  if(!capacity.ready)throw new RateLimitDeferred("Core API remaining "+capacity.remaining+
    "; resets at "+new Date(capacity.reset*1000).toISOString());
  return capacity;
}
