# Contribution and feedback flow

This page describes the review and publication rules of Muse Invite Hub. **Eligible new GitHub-owned codes, strict single-code public social-post reports, and consented bot-authored Telegram codes can publish automatically as `unverified`** after guarded checks. Existing-code updates and feedback still require maintainer review. Owner-count comment completion is reconciled by the trusted Pages deployment after an approved merge, while feedback-only discussions remain open. Publishing an entry does **not** verify that Muse will accept the code or that invitations remain.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for contributor instructions, [AGENTS.md](../AGENTS.md) for mandatory rules, and [PROJECT_GUIDE.md](PROJECT_GUIDE.md) for implementation details.

## 1. Choose the right entry point

```mermaid
flowchart TD
    A["Visitor on muse.eplus.dev"] --> B{"Is this code already published?"}
    TG["Telegram confirms consent and checks D1 before Issue creation"] --> TGI["Same [Invite] Issue Form with source Telegram and public profile"]
    TGI --> TGD{"Trusted Issue validator: consent, source, duplicates?"}
    TGD -->|"Valid new code"| TGQ["Bot Ready PR: unverified Telegram report"]
    TGQ --> S
    TGD -->|"Missing or conflicting"| J
    B -->|"No, new code"| C["Share Code GitHub Issue Form"]
    B -->|"Yes"| D["Code directory or detail"]
    D --> E["Give feedback / Worked / Didn't work / Update count"]
    E --> F["Copy report and comment on the existing canonical code Issue"]
    F --> G["Trusted issue_comment automation"]
    G --> H{"Structured, valid feedback or owner quota?"}
    H -->|"Yes"| I["Review-only Draft PR"]
    H -->|"No or disputed"| J["Manual triage, no catalog change"]
    C --> K{"Source and contributor checklist"}
    K -->|"GitHub own code + both boxes checked"| L["Check new vs existing, duplicates and quota fields"]
    K -->|"Threads / X / Facebook"| M["Validate original post URL"]
    K -->|"Missing consent or malformed"| N["Keep original Issue open; explain how to edit"]
    L -->|"New, valid, 1–10 distinct codes"| O["Bot creates Ready PR with separate JSON record per code"]
    L -->|"Existing code / ambiguity"| P["Draft PR or manual review; no auto-publish"]
    M -->|"Strict single new-code post URL + consent"| Q["Bot Ready PR: unverified social report"]
    M -->|"Ambiguous source or grouped report"| P
    M -->|"Invalid / ambiguous"| J
    I --> R["Maintainer review"]
    P --> R
    Q --> S
    O --> S["Recheck original Issue, JSON, duplicates and D1"]
    S -->|"All checks pass"| T["Current-head CI + mergeability + current main"]
    S -->|"Mismatch"| R
    T -->|"Pass"| U["Automatic squash merge to main"]
    T -->|"Fail / blocked / stale"| V["Stay pending; no publication"]
    R -->|"Approved, Ready, green CI"| W["Maintainer merge or authorized auto-merge"]
    R -->|"Not approved"| V
    U --> X["Trusted Pages deploy from main"]
    W --> X
    X --> Y{"Live deployment and code details verified?"}
    Y -->|"No"| Z["Keep acceptance pending; investigate"]
    Y -->|"Yes"| AA["Code published; appropriate Issue notification and closure"]
```

For grouped submissions (2–10 codes), each code is stored in its own `data/invite-records/<id>.json` record. A GitHub owner may include exactly one ordered remaining count per code for review in a Draft PR. Shared counts are invalid. Duplicate codes or an existing-code update are **not** eligible for automatic new-code publication.

Telegram accepts six-character codes and records the **sender's Telegram @username** from Telegram's private-chat update **only after explicit public attribution and sharing/privacy consent**. Numeric Telegram IDs and per-chat Issue history remain private. A new Telegram contribution uses the **same `[Invite] CODE` title, section order and Contributor checklist wording** as a GitHub Share Code Issue. `Code source` is Telegram, the public `t.me/username` profile is in the existing **Public confirmation or context** field and the contributor is noted in the existing **Notes** field. Only an internal marker signals that GitHub's Issue author is the service bot. A Telegram profile URL is not proof of ownership or original public post. The **GitHub Issue author is the bot**; the trusted Issue-to-PR workflow parses the same form headings while checking the Telegram provenance marker before evaluating ownership. The trusted Issue-to-PR workflow checks the sender's consented public username, source URL, Issue marker, bot author and duplicates, then automatically **creates a Ready PR** for a structurally valid new Telegram code. An independent trusted main-branch gate revalidates the exact Issue and generated record, all current-head CI checks and mergeability before auto-merging **as unverified**. A Telegram profile does not independently prove that the sender owns the invite, that it works, or that any quota remains. Missing attribution, consent, source mismatch, duplicates, existing-code changes and quota/feedback claims remain in manual review. Repeat submissions to a closed, unpublished Issue return the closed link without duplication. After accepted live publication, comment the canonical code link before closing the Issue.

## D1 duplicate checks for new invites

A person can open a GitHub Issue directly. The first automated check for that route happens **after** submission. The Cloudflare Telegram bot also checks before it creates an Issue. A reservation coordinates competing writers. It never confirms ownership, remaining invitations or redemption.

```mermaid
flowchart TD
    A["Telegram confirmation"] --> B{"Catalog, GitHub and D1 clear?"}
    B -->|No| C["Show existing record or retry"]
    B -->|Yes| D["Reserve code and create Issue"]
    D --> E["Validate Issue, source and consent"]
    F["Direct GitHub Issue"] --> E
    E --> G{"Valid new codes and no conflicting PR?"}
    G -->|No| H["Existing code workflow or manual review"]
    G -->|Yes| I{"Claim all codes in D1"}
    I -->|Conflict| J["Keep original Issue or PR"]
    I -->|Success| K["Prepare branch and open Ready or Draft PR"]
    K --> L{"GitHub checks, required review, CI and D1 pass?"}
    L -->|No| M["Leave pending for review or retry"]
    L -->|Yes| N["Merge to main"]
    N --> O["Deploy Pages and verify production"]
    O -->|Verified| P["Sync published codes and canonical Issues"]
    O -->|Failed| Q["Keep publication pending"]
```

| Registry state | Meaning |
|---|---|
| `reserved` | The Telegram Worker has up to two minutes to create the Issue. An expired reservation can be reclaimed after fresh checks. |
| `issue_open` | An eligible Issue tracks this code. A proposal writer holds a two-minute lock while preparing a PR. |
| `pr_open` | The code is associated with a specific Issue and PR, including a review-only Draft PR. |
| `merged` | GitHub confirmed the merge. Publication is still pending. |
| `published` | The code appears in the verified production artifact with its canonical Issue. |
| `rejected` | A previously active proposal no longer has an eligible open Issue or listing. This describes workflow state only. |
| `withdrawn` | The Issue was marked withdrawn or the code left the production catalog. |

The Issue planner reserves a group of up to ten new codes in one conditional SQL statement. If any version changed, the entire claim fails. The merge job rechecks the Issue and PR identity for verified automated additions. Existing owner-count updates and feedback keep their own review paths. Reopening a published Issue for a new report does not reserve the code again.

If D1 is unavailable, new automated submissions through the Worker, new-code PR creation and the automated new-code merge gate wait for a retry. An accepted GitHub write can survive a failed registry update. The [lifecycle job](../.github/workflows/issue-lifecycle.yml) reconciles eligible open Issues, bot PRs and current main twice hourly. The [Pages job](../.github/workflows/pages.yml) imports the production catalog after verification and repairs publication state on subsequent deployments. Issue closure still requires the existing live checks. See the [Worker rollout instructions](../telegram/WORKERS.md#invite-registry).

## 2. Auto-publish vs review

| Submission or PR | Result |
| --- | --- |
| New **GitHub (my own code)** Issue; both contributor confirmations checked; no duplicate; exact bot-generated record(s) | Bot creates a **Ready PR**. Trusted automation verifies the original Issue, current catalog, all changed JSON files, green CI and clean merge before **automatic merge**. Entries publish as `unverified`. |
| New public code from **Threads, X (Twitter), Facebook** | A single new code with a strict supported direct post permalink and contributor confirmations can auto-publish **as an unverified public report** after trusted checks. Ambiguous, grouped or conflicting reports require review. |
| New Telegram code from a structurally valid, bot-authored Issue | Create a **Ready PR** with public Telegram attribution. Independently validate the Issue marker, username/profile, exact generated JSON, no owner quota, duplicates, current main and green CI, then auto-merge **as unverified**. This does not prove Muse redemption or ownership. |
| Existing-code quota update, report, duplicate, source mismatch, ownership dispute | **Draft PR or manual triage**. Never auto-publish merely because CI succeeds. |
| Missing permission/privacy checklist or invalid form fields | **Original Issue remains open.** Bot explains how the contributor can edit that Issue; do not invent consent or require a new Issue. |
| Non-Draft documentation-only PR by **@hoangsvit** (`README.md`, `CONTRIBUTING.md`, Markdown under `docs/`; up to 15 files, no rename/deletion) | Separate low-risk default auto-merge policy after CI and mergeability checks. |
| Other code, workflow, configuration, mixed or third-party PR | Requires **@hoangsvit** approval on the current head or `/automerge FULL_40_CHARACTER_HEAD_SHA`; a new commit invalidates prior authorization. |

A `do-not-merge` label, `/automerge off` from @hoangsvit, Draft status, outstanding `CHANGES_REQUESTED`, failed/in-progress current-head validation, conflict or a branch behind `main` blocks automation. GitHub's native repository **Allow auto-merge** switch is separate: the trusted workflow enforces these custom conditions directly.

**Meaning of `unverified`:** A public code was submitted and passed repository validation; it is **not** independently redeemed, confirmed as working by Muse, or guaranteed to have remaining invites.

## 3. What happens to the GitHub Issue?

| Entry point | Before publication | After successful verified Pages deployment |
| --- | --- | --- |
| New-code Issue | Keep the original Issue open while an eligible Ready PR (GitHub, strict public post, or Telegram bot) or review-only Draft PR is processed | Post one acceptance comment with the canonical `https://muse.eplus.dev/codes/CODE/` link **before closing** the original Issue. That Issue remains the canonical feedback thread. |
| Structured comment on an **existing** code's canonical Issue | Human writes on the mapped Issue; trusted handler reopens it if needed and may propose a review-only Draft PR | **Owner-count comment PRs:** verify merged PR, dated catalog snapshot and live production data, post the detail link then close if no newer human feedback. **Feedback-only or pending reports:** keep open for review. New comments may reopen a closed canonical Issue. |
| Legacy standalone count/feedback Issue Form | Review-only Draft PR, sometimes linked as a sub-issue of the original code Issue | Once the change is live and verified, post the code link **then close the legacy report Issue**. The original code thread remains canonical. |
| Missing fields, conflicts, failed deploy, unverified source | Hold for manual review with the original discussion history | No automatic closure or claim of publication. |

The website uses `data/code-issues.json` to keep **one canonical GitHub Issue per published code**. A new form should be used for a new invite, not a duplicate feedback thread for an existing code.

**Anonymous Telegram feedback:** bot-authored redemption reports are retained as comments on the canonical Issue for manual review, even when it is closed. They do not reopen a published Issue, generate an automatic status or feedback-ledger PR, or block completion of a separately reviewed report. The bot's GitHub identity is not the Telegram user's identity. Previously reopened Issues containing only these anonymous reports may be reconciled after live publication checks; the comments remain intact. Genuine GitHub feedback continues to use the normal review flow.

## 4. Existing-code feedback example

```mermaid
flowchart TD
    A["Code DPNIHH → canonical Issue #14"] --> B["Visitor posts feedback or owner-count comment"]
    B --> C["Trusted comment handler reopens Issue if needed"]
    C --> D{"Eligible structured report?"}
    D -->|"Yes"| E["Independent review-only Draft PR"]
    D -->|"No"| F["Human discussion, no catalog update"]
    E --> G["Maintainer review, current-head CI, merge"]
    G --> H["Trusted Pages deploy + live verification"]
    H -->|"Success: reviewed owner quota, latest report"| I["Post published detail + close Issue"]
    H -->|"Success: feedback-only or new pending report"| K["Keep canonical Issue open"]
    I --> L["Later human report can reopen canonical Issue"]
    H -->|"Failure"| J["Investigate; don't claim publication"]
```

The [historical report in Issue #86](https://github.com/ePlus-DEV/muse-invite-hub/issues/86) was handled through [PR #157](https://github.com/ePlus-DEV/muse-invite-hub/pull/157). Later reports belong on [canonical Issue #14](https://github.com/ePlus-DEV/muse-invite-hub/issues/14). Historical counts are dated snapshots.

## 5. Trusted automation boundaries

- [Issue to Draft PR](../.github/workflows/issue-to-pr.yml) / `scripts/issue-to-pr.mjs`: despite the historical workflow name, **new validated GitHub-owned, strict public-post and Telegram bot codes create Ready PRs**, while ambiguous source and existing-code updates create review-only Draft PRs. GitHub's `GITHUB_TOKEN`-created PRs explicitly dispatch validation.
- [Conditional PR auto-merge](../.github/workflows/auto-merge.yml) / `scripts/auto-merge.mjs`: trusted `main` code independently compares the current contributor Issue, exact per-code JSON records, PR provenance, checks and mergeability. It never executes unmerged PR scripts with write permissions.
- [Reopen Code Feedback Issue](../.github/workflows/reopen-code-feedback.yml): processes human comments on canonical Issues; only eligible structured reports propose review-only Draft PRs.
The Pages workflow starts **Recheck published Issues** after live verification. It checks out the verified commit, checks the live Issue map against the deployed file hash and reads merged PRs once. When eligible Issues remain open, it waits 60 seconds and makes one more targeted pass with fresh Issue state and comment markers. Later verified deployments revisit deferred work. The job runs separately from Telegram delivery and never republishes the site.

- [Deploy website to GitHub Pages](../.github/workflows/pages.yml) / `scripts/close-accepted-issues.mjs`: deploys from `main`, verifies live output, posts canonical code links and closes eligible new-code/legacy Issues **after** successful deployment. `scripts/close-published-comment-counts.mjs` additionally verifies and reconciles completed owner-count comment PRs; it never closes unresolved feedback-only threads. Auto-merge dispatches Pages explicitly because merges made using `GITHUB_TOKEN` do not trigger a normal `push` workflow.
- [Issue auto-triage](../.github/workflows/issue-auto-triage.yml) labels and assigns Issues separately from duplicate checks and publication.
- GitHub Issue labels, contributor self-reports and CI results are **not evidence of live Muse redemption**.

[Back to README](../README.md) · [Contribution instructions](../CONTRIBUTING.md) · [Project guide](PROJECT_GUIDE.md)

## Public listing timeline

Production builds generate `data/invite-lifecycle.json` as a display-only projection; they do not change source invite records, quota reports or deterministic auto-merge checks. The directory keeps legacy `addedAt` dates if precise evidence is unavailable, otherwise it shows relative time for the initial merge, main record addition or original submission and a later record update. Hover a relative time to see the exact instant in the viewer's local time. The detail page distinguishes submission, explicit GitHub approval (only when observed for the merged PR head), merge, main record integration, observed publication and record update. `Published by` means the code was present in an observed successfully deployed catalog, not necessarily its first-ever publication; it is recovered on a later build and is not a new listing timestamp. Optional metadata queries are bounded and fall back safely to existing dates; they do not affect publication or approval decisions.
