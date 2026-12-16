// Retry only safe GitHub GETs when the upstream API is temporarily unavailable.
// Never retry ordinary authentication/permission errors or GitHub writes.
const TRANSIENT_HTTP = new Set([500, 502, 503, 504]);
const MAX_THROTTLE_WAIT_MS = 60_000;
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 25_000;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function retryDelay(attempt) {
  return Math.min(10_000, 750 * 2 ** attempt);
}

export class GitHubRateLimitError extends Error {
  constructor(status, path, reason, reset, retryAfter) {
    super("GitHub API " + status + " (" + reason + "): " + path +
      "; reset=" + (reset || "unknown") + "; retry-after=" + (retryAfter || "unknown") +
      ". Defer until GitHub allows requests; no unverified publication.");
    this.name = "GitHubRateLimitError";
  }
}

// Optional absolute deadline shared by every request in a caller's operation.
export class GitHubRequestDeadlineError extends Error {
  constructor() {
    super("GitHub request deadline exhausted; reprocess the original event.");
    this.name = "GitHubRequestDeadlineError";
  }
}
export function githubRequestTimeout(deadline = Infinity, now = Date.now) {
  const remaining = deadline - now();
  if (!(remaining >= 1)) throw new GitHubRequestDeadlineError();
  return Math.min(REQUEST_TIMEOUT_MS, Math.floor(remaining));
}

function throttleInfo(response, message, now) {
  if (![403,429].includes(response.status)) return null;
  const header = name => response.headers?.get?.(name);
  const remaining = header("x-ratelimit-remaining");
  const reset = header("x-ratelimit-reset");
  const retryAfter = header("retry-after");
  const primary = remaining === "0" || /API rate limit exceeded/i.test(message) && !/secondary/i.test(message);
  if (!primary && response.status !== 429 && !retryAfter &&
      !/secondary rate limit|abuse detection|rate limit exceeded/i.test(message)) return null;
  const after = retryAfter && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000
    : retryAfter ? Math.max(0, Date.parse(retryAfter) - now) : NaN;
  const untilReset = reset && /^\d+$/.test(reset) ? Math.max(0, Number(reset) * 1000 - now) + 1000 : NaN;
  // Primary exhaustion requires waiting until reset. Unknown reset means defer.
  // For secondary throttling, GitHub recommends at least one minute absent Retry-After.
  const delay = primary ? (Number.isFinite(untilReset) ? Math.max(untilReset, Number.isFinite(after) ? after : 0) : Infinity)
    : Number.isFinite(after) ? Math.max(750, after) : 60_000;
  return {reason: primary ? "primary rate limit" : "secondary rate limit / HTTP 429",
    reset: reset && /^\d+$/.test(reset) ? reset : null,
    retryAfter: retryAfter && /^\d+$/.test(retryAfter) ? retryAfter : null, delay};
}

function transientNetworkError(error) {
  return error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError";
}

export async function fetchGitHubJson(path, token, { fetchImpl = fetch, sleep = wait, warn = console.warn, now = Date.now, deadline = Infinity, maxAttempts = MAX_ATTEMPTS } = {}) {
  if (!/^repos\/ePlus-DEV\/muse-invite-hub\/[a-zA-Z0-9_/?=&.\/-]+$/.test(path)) {
    throw Error("Invalid GitHub API path");
  }
  if (!token) throw Error("Missing GitHub API token");

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS)
    throw Error("Invalid GitHub GET retry attempts");
  const pause = async (delay, error = new GitHubRequestDeadlineError()) => {
    if (delay >= deadline - now()) throw error;
    await pause(delay);
  };
  let throttleWait = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const timeout = githubRequestTimeout(deadline, now);
    let response;
    try {
      response = await fetchImpl("https://api.github.com/" + path, {
        method: "GET",
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28"
        },
        signal: AbortSignal.timeout(timeout)
      });
    } catch (error) {
      if (now() >= deadline) throw new GitHubRequestDeadlineError();
      if (attempt === maxAttempts - 1 || !transientNetworkError(error)) throw error;
      const delay = retryDelay(attempt);
      warn("Transient GitHub API connection error; retry " + (attempt + 1) + "/" + (maxAttempts - 1));
      await pause(delay);
      continue;
    }

    if (response.ok) {
      try {
        const value = await response.json();
        githubRequestTimeout(deadline, now);
        return value;
      } catch (error) {
        if (now() >= deadline) throw new GitHubRequestDeadlineError();
        throw error;
      }
    }
    let message = "";
    if ([403,429].includes(response.status)) {
      try { message = String((await response.json())?.message || ""); } catch { /* Headers may still identify throttling. */ }
    }
    const throttle = throttleInfo(response, message, now());
    if (throttle) {
      const error = new GitHubRateLimitError(response.status, path, throttle.reason, throttle.reset, throttle.retryAfter);
      const delay = Math.max(throttle.delay, retryDelay(attempt));
      if (attempt === maxAttempts - 1 || throttleWait + delay > MAX_THROTTLE_WAIT_MS || delay >= deadline - now()) throw error;
      throttleWait += delay;
      warn(error.message + " Retrying safe GET after " + delay + " ms.");
      await pause(delay, error);
      continue;
    }
    if (!TRANSIENT_HTTP.has(response.status) || attempt === maxAttempts - 1) {
      throw Error("GitHub API " + response.status + ": " + path);
    }
    const delay = retryDelay(attempt);
    warn("GitHub API " + response.status + "; retry " + (attempt + 1) + "/" + (maxAttempts - 1));
    await sleep(delay);
  }
}
