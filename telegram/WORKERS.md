# Cloudflare Workers — Telegram Bot deployment (alternative to OCI)

`worker.mjs` runs the same bot as `server.mjs` — same commands, messages and
review rules — on Cloudflare Workers instead of an OCI VM. It reuses
`bot.mjs` and `github.mjs` unchanged. Webhook secret comparison is
constant-time (SHA-256 digest comparison), and update-ID deduplication plus
the per-chat write rate limit live in D1 (`BOT_DB`), so they stay durable
across Worker instances. No polling, cron or paid plan is required; the
Workers free tier is more than enough for webhook traffic.

## State storage in D1

The Worker requires BOT_DB for webhook and publication requests. The same bot_state table stores profiles, delivery markers, preferences, deduplication and expiring rate limits. The SubmissionGuard Durable Object still coordinates concurrent submissions.

Before merging into an auto-deployed branch, verify that all durable records have migrated. See [the cutover checklist](D1-CUTOVER.md). Preserve the existing database on rollback.

Merging alone does **not** deploy the bot unless Cloudflare Workers Builds is
connected to this repository. GitHub Pages and Cloudflare Workers deploy
independently.

## Automatic Cloudflare deployment from GitHub

The site is published by GitHub Pages, but that workflow does **not** deploy
the separate Telegram Worker. Cloudflare Workers Builds can deploy the Worker
on every push to `main` after one-time GitHub integration. Follow the
[Cloudflare Workers Builds guide](../docs/TELEGRAM_CLOUDFLARE_AUTODEPLOY.md)
to configure the existing Worker, preserve its private `BOT_DB` database
and verify the actual live source revision. No Cloudflare API token needs to
be stored in GitHub with this method.

## Cloudflare Preview build failure on PR #198 (diagnosed)

The test build log confirms `node prepare-deploy.mjs` **completed successfully**.
The failing command was **`npx wrangler preview`**, automatically selected
because PR #198 is on a branch other than the configured production branch.
This is a **Preview** deployment, not the production Worker deployment. A
Preview requires a `previews` configuration and its own separate `BOT_DB`
D1 database. Never bind a Preview to the production database, Telegram token
or GitHub Issues write token just to make a PR check green.

**Chosen rollout: production builds only for the Telegram bot.**

1. In Cloudflare Workers & Pages, select the actual
   `muse-invite-hub-telegram` **Worker**, not a Pages project.
2. Under **Settings → Builds → Branch control**, keep **Production branch =
   `main`** and turn **Enable Preview Builds = off**. This prevents automatic
   preview deploys on PR branches and removes the need to provision a preview database.
3. In **Settings → Builds → Build watch paths**, set **Include = `telegram/*`**,
   Exclude empty. This rule is evaluated against paths relative to the Git
   repository root and matches nested Telegram files as well.
4. In build settings, keep Root = `telegram`, Build =
   `node prepare-deploy.mjs`, and **production Deploy =
   `npx wrangler deploy --config wrangler.deploy.toml`**. The PR log's
   `npx wrangler preview` is the **separate preview command**, not evidence
   that your production deploy command is misconfigured.
5. Keep `MUSE_BOT_DB_ID` set to the existing `muse-invite-hub-bot-db`
   D1 database UUID (see "State storage" above). Merge a reviewed, CI-green `telegram/` change to `main`,
   then check Cloudflare **Production** Builds and `/version` on the actual
   webhook Worker. A PR-only build cannot prove production deployment.

A non-production branch showing a skipped/no Cloudflare Preview check after
disabling previews is **expected**. Production auto-deploy is verified only
after a merge to `main`. Keep Github Pages deployment independent.

If Preview deployments are wanted in a later phase, create an isolated
Preview-only D1 database and Preview-safe configuration **first**, then
enable preview builds and configure the Preview command explicitly. Do not
copy real Telegram webhook credentials or runtime writes into Preview.

Official references:
- https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/
- https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
- https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/

## Smoke test: build only when `telegram/` changes (2026-11-16)

This documentation-only commit intentionally changes **only**
`telegram/WORKERS.md` as a low-risk test of the existing Cloudflare
Workers Builds Git integration. The Telegram runtime and webhook are
unchanged. Once this commit is merged to the production `main` branch,
a correctly configured path filter should initiate **one Cloudflare
Workers Build** for the bot.

In **Workers & Pages → existing Telegram Worker → Settings → Builds**:

- **Git repository:** `ePlus-DEV/muse-invite-hub`
- **Production branch:** `main`
- **Root directory:** `telegram`
- **Build watch paths → Include paths:** `telegram/*` (**repository-relative**;
  **not** `/telegram`, `telegram/` or `*`)
- **Build watch paths → Exclude paths:** empty
- **Build command:** `node prepare-deploy.mjs`
- **Deploy command:** `npx wrangler deploy --config wrangler.deploy.toml`
- **Build variables** — set `MUSE_BOT_DB_ID` to the existing production D1 database UUID.
- **Preview builds:** disabled for this production-only test

The include filter matches nested paths, for example
`telegram/WORKERS.md` and `telegram/worker.mjs`; unrelated changes to
`assets/`, `data/` or `docs/` should **not** trigger this Worker build.
Setting the root directory alone does not enable filtering.

### Verify the build after merge

1. Open **Cloudflare Worker → Deployments / Builds**, verify the deployment
   corresponds to this merged `main` commit and succeeded.
2. Fetch `https://<active-telegram-worker-host>/version` and compare its
   `revision` with the exact merged `main` SHA. The SHA changes on merge.
3. In the existing Telegram private chat, send `/start`; confirm the
   persistent nine-button menu is shown. Do not click a public GitHub
   submission unless you actually intend to contribute a code.
4. Verify a later commit touching **only non-`telegram/`** files does not
   start a Cloudflare Worker build (GitHub Pages can deploy separately).

If no Cloudflare build starts, this smoke test **does not prove a code
failure**: check that Git integration and path filters are configured on
the **actual deployed Worker**, not a Pages project or another Worker.
No Cloudflare account configuration is stored in this repository.

## Manual Wrangler deployment (alternative)

### 1. Prerequisites

- A Cloudflare account and Wrangler: `npx wrangler login` (or an API token
  with Workers Scripts + D1 edit permissions).
- A Telegram bot token from @BotFather (`/newbot`).
- A webhook secret: `openssl rand -hex 32`.
- A **fine-grained** GitHub token scoped ONLY to `ePlus-DEV/muse-invite-hub`
  with **Issues: Read and write** (same credential as the OCI deployment).

### 2. Create the state stores (first installation only)

```bash
cd telegram
npx wrangler d1 create muse-invite-hub-bot-db
```

For an existing deployment, reuse the original database UUID. Set `MUSE_BOT_DB_ID`, run `node prepare-deploy.mjs` and deploy with `npx wrangler deploy --config wrangler.deploy.toml`. Keep the generated configuration private.

### 3. Set the three secrets (never commit them)

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put GITHUB_ISSUES_TOKEN
```

### 4. Deploy and verify

```bash
node prepare-deploy.mjs
npx wrangler deploy --config wrangler.deploy.toml
curl --fail https://muse-invite-hub-telegram.<your-subdomain>.workers.dev/healthz
```

Expected health response: `{"status":"ok"}`.

### 5. Register the Telegram webhook

Reuse `register-webhook.mjs` with the Workers hostname as `BOT_DOMAIN`:

```bash
TELEGRAM_BOT_TOKEN=… TELEGRAM_WEBHOOK_SECRET=… \
  BOT_DOMAIN=muse-invite-hub-telegram.<your-subdomain>.workers.dev \
  node register-webhook.mjs
```

This calls `setWebhook` for `https://<BOT_DOMAIN>/telegram/webhook` with the
secret-token header, `max_connections=1` and `allowed_updates` for
message/callback_query, then registers the private-chat command menu via `setMyCommands`. A custom domain (e.g. `bot.muse.eplus.dev`) can be
attached later as a Workers custom domain; re-run this step after changing it.

### 6. Test in a private chat

- `/start` — welcome and current persistent menu (new buttons appear after the new Worker deploy and the next /start)
- `/codes` — latest published codes
- `/status DPNIHH` — published or pending Issue status and dated **not-live** invite counts
- `/privacy` — public GitHub reporting/privacy rules
- `/cancel` — cancel an inline confirmation
- `/submit DPNIHH` — channel-subscription gate (below), confirmation prompt, then a **listed** result (no duplicate Issue)

Code contribution through the bot requires subscribing to the public channel [@muse_invite_hub](https://t.me/muse_invite_hub): `getChatMember` is checked at the Contribute prompt, the confirmation screen and the final submit, and unverifiable membership fails closed. Browsing, `/report`, notifications, watchlist and settings are not gated. The username is the `SUBMIT_CHANNEL_USERNAME` constant in `telegram/channel-gate.mjs` (no Worker env var or secret); the bot must stay an administrator of the channel for the check to work (it currently is, Post/Edit/Delete messages only). OCI behavior is identical.
- `/report DPNIHH worked` — confirmation prompt. **Only confirm a genuine attempt**,
  because doing so writes a public comment.

Public-write anti-spam uses private `BOT_DB` D1: 8 writes/hour, 12 writes/day, max 7 new-code Issues/chat/day, max 1 feedback per code/chat/day, plus a best-effort 20-new-Issues/hour and 80/day across chats. Telegram update retry IDs are idempotent. The SUBMISSION_GUARD Durable Object enforces atomic write budgets and serializes new submissions by code; new-code submissions also have a 60-second per-chat cooldown. Review and privacy rules are identical to the OCI deployment (see README.md
section 7): new codes become standard `[Invite] CODE` Issues with an internal
Telegram marker, which automatically prepare review-only Draft PRs;
feedback lands on the canonical Issue, and Telegram identity never proves
code ownership or authorizes count updates.

## Updating

After a reviewed change to `telegram/` merges to main:

```bash
git pull --ff-only
cd telegram
node prepare-deploy.mjs
npx wrangler deploy --config wrangler.deploy.toml
```

D1 state (processed update IDs, rate limits) is unaffected by redeploys.

## Signed publication notifications

After the interactive menu is merged, set `TELEGRAM_NOTIFY_SECRET` with `npx wrangler secret put TELEGRAM_NOTIFY_SECRET`. Reuse the **same private value** in the GitHub Actions repository secret and configure the repository Actions variable `TELEGRAM_NOTIFY_URL` with the HTTPS Worker `/telegram/notify` URL. This is not the public GitHub Pages host. Do not put secrets in wrangler.toml or URLs. D1 holds private `profile:` preferences, notification baseline and per-recipient delivery markers. No cron is required. The first verified deployment initializes the catalog baseline without messaging subscribers about old codes; subsequent deployments send only newly published codes. Failed/retried requests can rarely repeat a message. Senders can opt out through the bot.

### Channel digest posts

The same signed publication event also feeds the public channel
[@muse_invite_hub](https://t.me/muse_invite_hub) (`telegram/channel-digest.mjs`,
username reused from `channel-gate.mjs`; no new secret, env var or cron).
Newly listed codes — first listings only, never quota updates — accumulate
in D1 key `channel:digest` (`pending`/`posted` lists plus `lastPostAt`;
OCI keeps the same shape in `notification-state.json`), deduplicated
against both lists so publication retries never re-post a code. State
starts empty, so deploying never backfills historic codes. A digest posts
when at least 3 codes are pending or 1 hour has passed since the last
post, with a hard minimum of 30 minutes between posts (the first digest
posts on the first new listing). Posts show every pending code linked to
its detail page, up to 15, then an "…and X more" line, plus the total
listed count, a 48-hour redeem reminder, and Browse / Share buttons. Triggers only arrive on publication events, so a held digest
flushes on the next event after its window. A channel send failure keeps
codes pending and never fails subscriber delivery or the notify request;
the bot must stay a channel administrator with Post messages permission.
There is no kill-switch env var: disabling channel posts is a code change
(remove the `runChannelDigest` calls in `notifications.mjs`).

## Telegram bot languages

The Telegram bot supports **Tiếng Việt, English and 日本語** consistently
across the persistent 3×3 keyboard, invite cards, copy/report/watch buttons,
search and submission confirmations, status/privacy/help, preferences, and
opt-in publication notifications. **English is the default** for every
new chat, independent of Telegram's `from.language_code` (including
Vietnamese and Japanese Telegram interfaces).

Open **⚙️ Cài đặt / Settings / 設定 → 🌐 Ngôn ngữ / Language / 言語**
or send `/language`; choose your language. Alternatively send
`/language vi`, `/language en`, or `/language ja`.
The choice is stored privately alongside the existing bot profile and
**remains in effect** until changed, regardless of Telegram's interface language.
Older profiles with automatically detected language (without a manual choice)
also switch to English on their next interaction.
Changing the language immediately redraws the persistent keyboard, and
existing callbacks continue to work regardless of language. A previous
English or Vietnamese keyboard label is still accepted after switching.
`/delete_data` deletes the saved preference with other private settings;
the next `/start` uses the default English again.

After deploying a new version, re-run
`telegram/register-webhook.mjs` **in your existing private runtime** to
update the Telegram slash-command picker descriptions for English,
Vietnamese and Japanese. It does **not** require a new bot, a new D1
database, token rotation, or a different webhook. Slash-command names
such as `/submit` and callback payload values remain language-neutral;
GitHub Issues and moderation flows are not translated or weakened.

## Choose your purpose on first start

On the first `/start`, the bot no longer presents every contribution and
consumer action at once. It asks what the user needs, with an **intent**
selector and a separate Refresh button (translated into English, Vietnamese
and Japanese):

- **🙋 I need a code:** A 3×3 reader menu for Browse codes, New codes, Search,
  Need a code, opt-in Alerts, Watchlist, Report, Settings and Switch role.
  The **Need a code** action lets the user browse immediately, start searching
  or explicitly enable alerts when **new** codes are published. It does not
  reserve a code, guarantee redemption, create a GitHub Issue or silently
  enroll anyone into subscriptions.
- **🤝 I have a code to share:** A 3×3 contributor menu for Submit a public
  code, My submissions from this Telegram chat, Check review/publication status,
  New codes, Browse, Report, Alerts, Settings and Switch role. Public GitHub
  submissions still require an explicit confirmation and human review.

- **🔄 Refresh** (also `/refresh`): a dedicated fourth row below the original
  nine role-menu actions, available on onboarding and both roles. Fetches the
  latest published community codes again, newest first. Refresh is read-only:
  it never opens GitHub Issues, submits feedback, redeems codes, opts in to
  alerts or changes a role/language. It dismisses an unfinished text-entry
  prompt to avoid accidental submissions.
- **Paged Browse/Search:** one compact Telegram message displays up to five
  published codes with buttons to open each code. **Previous / Next** pages
  retain the user's last search and sort in the private chat profile, and
  **Back to codes / Main menu** provide explicit navigation. Refresh starts
  at the newest published page. Opening a code displays the available
  catalog status, platform, contributor (when supplied), added date and
  last dated remaining-count report, with Copy, Watch, Report, Refresh
  and navigation buttons. The public code detail link opens the website.
  None of these data is live Muse redemption verification.

This is **not a permission or ownership role**. Users can change their
preferred menu with **🔄 Switch role**, `/role`, or the corresponding button
under Settings at any time; existing private opt-in subscriptions, watchlists,
and submission history survive changes. `/start` shows the last chosen menu;
a newly created profile gets the choice prompt. Legacy commands like
`/submit CODE` and `/get CODE` still work for everyone without forcing
an onboarding choice.

The preference is stored only in the existing private chat profile in the
Worker's `BOT_DB` D1 (or OCI private profile file), together with
language. `/delete_data` clears this preference; the welcome choice is
shown again. Inline callbacks are language-independent to keep older buttons
working after a locale switch.


## Keeping Telegram menu buttons current

Telegram stores persistent Reply Keyboards on the client; a new Worker deploy
does not overwrite an already displayed keyboard. The bot now uses **lazy
menu synchronization**: the current keyboard fingerprint is derived from its
role-specific translated buttons and saved privately as `menuVersion` in
`BOT_DB` D1, only after a successful Telegram `sendMessage` reply-keyboard
request. When a user next interacts through an old menu, or has a saved older
fingerprint, the bot sends the new keyboard once **before** handling the action.
The action is not dropped, and no message is broadcast to dormant chats.

For a one-off refresh, open **Settings → 🔄 Refresh menu** or use `/menu`.
`/start`, role changes and language changes already send a current keyboard
without an extra synchronization message. The bot recognizes older menu labels
so users can still navigate. `/delete_data` erases the stored fingerprint and
does not recreate a profile merely to save a menu version.

**Operational check:** the Telegram webhook runtime must first deploy the
merged `main` code. Verify its `/version` endpoint and the configured
Webhook's actual host; publishing GitHub Pages alone is insufficient. No
Telegram tokens or GitHub credentials need to change. A bot with old runtime
cannot send new buttons. The menu fingerprint intentionally does not use the
Git commit SHA, so catalog-only releases do not resend keyboards.

## Telegram navigation and notification batching (2026-11-18)

- A **Reply Keyboard** button (Get codes, New codes, Search, Settings, etc.)
  creates a **fresh inline panel at the bottom of the chat**, best-effort
  removing the previous bot-owned panel. The same applies to typed query
  results and slash commands; this prevents editing content far above new
  notifications and makes each tap visibly actionable.
- An **Inline Keyboard** callback (pagination, code details, Refresh, settings
  submenus) edits the message carrying that callback, not the global saved
  panel. Unchanged Refresh produces a callback toast, not a duplicate card.
- Opted-in new-code notifications from separate Pages deploys within a fixed
  **30-minute window by default** coalesce by editing a recent bot notification.
  Subscribers can choose immediate delivery or a one-hour window instead.
  The first event sends a normal push, later events update the same message
  (Telegram may **not** push another alert for an edited notification).
  After the chosen window, or if editing fails because the message was deleted,
  the next event sends a fresh message. Every published code retains its own
  deduplication marker, and failed deliveries can be retried.
- On Workers, a 60-second D1 lease serializes delivery per chat before checking
  sent markers. A busy chat returns HTTP 503 so the signed page can retry.
  A successful delivery saves all markers and the latest digest in one SQL
  statement. The existing BOT_DB binding and bot_state table need no migration.
  A crash after Telegram accepts a send and before D1 commits can still cause
  a duplicate on retry. Invalid catalog rows, duplicate codes or malformed
  quota snapshots stop reconciliation without advancing the baseline.
- Digest state is private and bounded: Worker D1 uses
  `notify:digest:<chat-id>` with a one-hour TTL; OCI stores the last
  digest in `notification-state.json`. No invite records, chat IDs or
  subscriber preferences are published in GitHub.
- **After merge:** deploy the actual Telegram Worker or OCI service. A
  successful GitHub Pages deployment does not guarantee the Telegram
  webhook runtime was updated. Verify the live runtime before testing.

## D1 GitHub history index (Pages and post-publication reconciliation)

The existing BOT_DB database stores private `github-index:v1:` keys. No second database or new GitHub token is required. The Pages workflow uses the existing TELEGRAM_NOTIFY_URL (HTTPS /telegram/notify) and TELEGRAM_NOTIFY_SECRET to authenticate domain-separated HMAC requests to /internal/github-index/v1. History snapshots are single-generation and hard-bounded (max 32 chunks of 240KB per kind, 2-day TTL for issues/closed-prs; promoting a snapshot deletes the previous generation, and staging a new one prunes all non-head generations). The route accepts issues, closed-prs and contributors snapshots; it does not access bot profiles, perform GitHub writes, or expose an unsigned endpoint.

- First use or missing/incomplete snapshot: full live GitHub history audit. Later runs read D1 and fetch only recent updated rows, with two-minute overlap. At the next build after 45 minutes a full audit reconciles deletions and pagination drift. A deleted historical Issue can remain in a candidate index until that audit; do not treat the index as a permanent verification ledger.
- The issues index includes mapping fields, public GitHub author IDs and logins, plus lightweight PR entries with merge flags. The closed-prs index contains only eligible merged PR candidates. Each of these snapshots has an immutable generation and an expiring manifest; interrupted writes do not replace it. TTL is one hour. The two Actions writers are independently serialized by existing concurrency groups.
- A fresh GitHub delta is required; no stale-cache fallback on GitHub errors. Post-publication mutation additionally re-fetches the exact PR and retains the existing live Issue, ancestry and public-site checks. D1 outage falls back to a full live scan, preserving existing operation during a staggered Worker rollout.
- Rollout: merge CI-green change, verify Cloudflare Git integration deploys the Worker with the same BOT_DB and notification secret, then verify a Pages run logs a full audit and a subsequent run inside 45 minutes logs incremental refresh. Check both index kinds. If logs show D1 cache miss HTTP 404 or 503, Worker/configuration is not yet ready. Do not attach production database or secrets to Preview deployments.
- Scope: this indexes the expensive history reads. Auto-merge still verifies candidates and performs mutations on GitHub; a separate event-driven durable queue migration is not included in this change.

### Troubleshooting publication alerts

Check **Telegram delivery status** in the Pages run. After production verification,
missing configuration or exhausted retries fail that check independently of the
deployment and Issue reconciliation. The deploy log reports completed pages and
acknowledged sends or edits. A lost response can make that count an underestimate.
An edit within a subscriber's digest window may not trigger a new device push.

The first signed request reads the published catalog. Further pages reuse a
private one-hour D1 snapshot for the same deployment SHA. Each request handles
up to three profiles and batches delivery-marker reads and writes per chat.
A timeout retries the same page. The final page advances the baseline.
The next verified Pages run can resume outstanding changes using existing
markers. Do not clear the baseline or subscriber state to retry. After deploying
the Worker, verify its /version revision and inspect the next Pages run.

## Invite registry

The Worker creates `invite_registry` on first use in the existing production `BOT_DB`. The primary key is the six-character code. Rows contain workflow state, public Issue and PR numbers, a version and a lock expiry. The registry stores no subscriber profiles, Telegram IDs, usernames, Issue bodies or tokens. The existing Durable Object still serializes Telegram confirmations.

1. Deploy the Worker from trusted main with the existing D1 binding. Keep preview storage isolated. The OCI server does not host the registry.
2. GitHub Actions reuses the repository variable `TELEGRAM_NOTIFY_URL` ending in `/telegram/notify` and its matching `TELEGRAM_NOTIFY_SECRET`. The URL must point to this Worker. The client calls `POST /internal/invite-registry/v1` on that origin with a separate HMAC domain and a five-minute timestamp window. Actions needs no Cloudflare API token or database ID.
3. Verify that the first successful production deployment reports the registry row count. Pages reads the production artifact and canonical Issue map after live verification. Later runs write only changes. A sync error leaves the deployed site intact and is retried on the next verified deployment.
4. Verify the scheduled lifecycle run logs its reconciled row count. Dry runs and closure-only runs skip registry writes. To recover after an outage, rerun normal lifecycle reconciliation and a trusted production publish. Check the original GitHub Issue or PR before retrying a write with an uncertain outcome. Never clear the table to retry a submission.

A 403 suggests a signing or clock mismatch. Check the Worker route and deployment revision for a 404, and the binding and secret for a 503. Keep secret values out of logs. The history index is a separate cache. See the [new-code flow](../docs/CONTRIBUTION_FLOW.md#d1-duplicate-checks-for-new-invites) for lock expiry, group claims and merge checks.

## Community contributors

The trusted Pages build reuses the existing paginated all-state Issues response, including PRs, to backfill public authors. An old projection without authors triggers a full refresh. Subsequent deltas replace rows by repository number and full audits drop deleted entries. The normal hourly interval exceeds the 45-minute audit window. No extra Issue, PR, comment or individual user API requests are needed.

- Group by numeric GitHub ID. Count each issue or PR once, including closed and unmerged work. An automated PR leaves the original reporter's Issue credit intact. Exclude bot accounts, eplus-bot and ghost. Never join a Telegram or social handle to a GitHub profile.
- Codes count published catalog records with a GitHub submitter ID. Feedback counts the latest reviewed result per account and published code. A feedback-only ID may have no known login. Neither metric proves ownership or redemption.
- Commit counts come from GitHub's repository contributors endpoint. Only associated accounts returned by GitHub are included. Cache the last complete counts from published JSON for 24 hours. Refresh up to ten 100-entry pages, checking for more than 150 remaining core requests before each page. On an incomplete refresh retain prior counts where available and retry on a later build. Anonymous commits and comment-only activity outside reviewed feedback are omitted.
- Rank by Issues + PRs + reviewed feedback + commits, breaking ties by published codes then ID. HTML, JSON, the count badge and the transparent 15-column SVG are static. The build reuses embedded raster portraits for seven days and fetches missing images from the avatar CDN with eight workers and a 45-second deadline. Initials stand in for unavailable images. Offline and PR previews use catalog attribution only.

Deploy the Worker with the existing BOT_DB binding and notification credentials. No new secret, migration or scheduled workflow is required. The next successful trusted build writes signed, short-lived staging chunks and promotes the whole generation in one D1 batch. The durable `github-index:v1:contributors:head` points to chunks keyed by generation and zero-based index. Each row's `number` is the GitHub user ID. Incomplete writes expire, and replacement removes old chunks. This display index grants no publishing authority. If the Worker is unavailable Pages can still render from the live scan. Check build warnings and the next successful build for recovery.

After deployment compare the count in `/contributors/badge.svg` with `people.length` in `/contributors/contributors.json`. Check `updated`, `commitsAt`, the gallery and the D1 head timestamp. The snapshot reflects the build and may precede a successful deployment.
