# AadOS — email-first delivery roadmap

## Flutter feature parity (owner device verification pending)

1. [x] More opens Contacts, Documents, OneDrive and Assistant.
2. [x] More opens Travel and Benefits.
3. [x] Link seven web settings and rename native Dashboard views.
4. [x] Create Asana tasks from regular and shared mail and restore unread status.
5. [x] Recognize and trash card alerts, set and clear Dispute and Not sure.
6. [x] Add leads to AJOps, preview bulk Residential replies and trash confirmed sends in the combined action.
7. [x] Shop Verify & next, Verify order and Tag order.
8. [x] Correct receipt totals, parse again and group by order.
9. [x] Filter and sort loaded Shop mail by property, vendor and amount.
10. [x] Shake to undo the latest shared tag batch.
11. [x] Use z-invoice bill customers in tag suggestions.
12. [x] Open signed-in Dashboard attention, weekly review and AI briefing cards.
13. [x] Add and move subtasks, edit repeat rules and save timer notes.
14. [x] Create tasks from Messages, manage replies and sender groups, move to Spam reports.
15. [x] Create an Asana task from a Calendar event.
16. [x] Expand conversations and adjust AI draft tone and length.

## Shared mailbox filter framework (web, owner browser verification pending)
1. [x] One profile per mailbox type (`MAILBOX_PROFILES` in `lib/shared-groups.ts`) sets its views, statuses and opening filter. Shop, Invoice and Insurance moved onto it unchanged.
2. [ ] Owner: choose statuses for the mailboxes that have none (Settings → Statuses).
3. [ ] Owner: decide whether All comes first in every status row.
4. [ ] Match the Flutter app once the statuses are settled (z-invoice JUNK and All are web only).
5. [x] z-invoice: JUNK status, and All in the status row, which keeps a search and looks through every status, read and unread.
6. [x] z-invoice: read Charlotte Water eBills (amount, customer, account, dates) and suggest the FG tag for Fountaingrove.
7. [x] z-invoice: tag AquaTech Visit Summary emails JUNK in Zoho automatically (junk job every 10 min, and after Refresh).
8. [x] Refresh on every shared mailbox: complete sync of mail, deletions, read status, tags and assignees.
9. [x] z-invoice: read Duke Energy bills and tag them by account number from an editable list (Settings → Parsing Logic). The list stays in the database; the repository is public.
12. [x] Duke Energy consolidated statements: read every account and amount from the PDF and tag each listed community.
10. [ ] Owner: check Duke Energy amounts and due dates on live mail (built without a sample email).
11. [x] Hide Unread at 0 in every shared mailbox and open All mail instead.
13. [x] Parsing Logic has its own Settings page: mailboxes in a tree, each with its own tags and account numbers, Run now.
14. [ ] Parsing Logic for regular inboxes and folders (Zoho shared mailboxes only for now).
15. [x] Mailboxes with No Status open on Unread, then No Status, then All mail; No Status hides at 0.
16. [x] An email given a status leaves No Status at once, and within 2 minutes when tagged elsewhere.
17. [x] z-invoice: PENDING-BOARD status. Receipts use PAID.
18. [x] Parsing Logic takes community names: one named in the subject is tagged, one only in the text is suggested as + tag.
19. [ ] Flutter app: same opening order (with item 4).
20. [x] Flutter app: PENDING-BOARD in z-invoice (needs app build).
21. [x] Settings → Statuses: tick, order and color each mailbox's statuses. The web and the Flutter app use the same lists.
22. [x] Settings → Statuses: subject words that set a status automatically (was the AquaTech JUNK rule in code).
23. [x] Shop's marketing JUNK words and their exceptions are edited in Settings → Statuses.
24. [x] Shared sync no longer fails a mailbox when Zoho's count and list disagree; the job log names the mailbox and both numbers.

## Shared mailbox table (owner browser verification pending)
1. [x] Fix Lowe's totals: retire stale cached totals on recheck, read register receipt totals, read PDFs when the body has no total (report e92f931b-5312-4962-9d96-f51c4d297618 rechecked).
2. [x] Hide $0.00 totals.
3. [x] Offer Add total on receipts only.
4. [x] Recognise order numbers in tracking subjects, joined summary words and receipt bodies.
5. [x] Copy a new property tag to the loaded emails of the same order.
6. [ ] Choose a property from "No property" (owner undecided).
9. [x] Clean the message text in rows.
12. [x] Merge the toolbar into two rows.
13. [x] Move Actions next to Zoho tags.
14. [x] Remove the hover preview and the row's Mark read button.
15. [x] Read the total on Lowe's "Your Sales Receipt" (side-by-side columns, hidden characters) and reread receipts an older parser stored without one.
16. [ ] Owner: confirm Sales Receipt totals on live mail.
17. [x] Replace the status dots with bold Reading failed / Not read yet.
18. [x] Keep the status when a Zoho tag is chosen, count tags within that status, and add bulk Verify.

## Shared mailbox toolbar and preview (owner browser verification pending)
1. [x] Group pagination with page size and shorten search.
2. [x] Border and label View controls.
3. [x] Match Status controls and use blue for selection.
4. [x] Move suggestions and correction reports under More.
5. [x] Compact Shop quick filters.
6. [x] Show a persistent, scrollable email preview on subject hover.
7. [x] Clear tag search and restore the full picker after selection.

## iOS shared mail and Jobs (owner verification pending)
1. [x] Compare mobile mailbox rules with the web.
2. [x] Separate Shop, Invoice and Insurance status controls and leave Leads without invoice statuses.
3. [x] Display parser results, Residential drafts and grouped jobs.
4. [ ] Verify filters, drafts and Jobs on device and in the local IPA.

## Shared mailbox parsing (owner verification pending)
1. [x] Preserve Shop receipt processing and warnings.
2. [x] Separate Invoice and Leads reader fields and offer the existing Intlord Residential draft.
3. [x] Parse Insurance and Z-Insurance coverage and insured property from mail and text PDFs.
4. [x] Track Invoice/Z-Invoice, Insurance/Z-Insurance and Leads separately in Jobs on message open.
5. [x] Scope status controls by mailbox. Insurance uses POSTED for renters, UNPAID/PAID for property, AUDIT for policies and CLAIM for claims. All clears the filter.

## Shop totals and email hover (owner verification pending)
1. [x] Review report e92f931b-5312-4962-9d96-f51c4d297618 and prefer explicit Lowe’s totals over fees and card digits.
2. [x] Preview View email on hover and keyboard focus without marking mail read.

## Shop status and parser corrections (owner verification pending)
1. [x] All status restores the complete paginated Shop mailbox.
2. [x] Store a manual total per vendor order or individual ungrouped message, independently of Parse.
3. [x] Queue email samples on save and export automatically to a connected parser-reports folder.
4. [x] Document the parser feedback workflow and check the changed source.

## Shop verification and preview (browser verification pending)
1. [x] Put receipt labels beside subjects.
2. [x] Wrap recipient addresses.
3. [x] Correct the known OCR misread and exclude seller addresses from property details.
4. [x] Merge identical PO and property values.
5. [x] Highlight suggested tags.
6. [x] Increase tag text contrast.
7. [x] Confirm group verification and support undo.
8. [x] Put Tag order beside row tagging controls.
9. [x] Label the desktop sidebar toggle.
10. [x] Sum filtered amounts by identified order.
11. [x] Open emails from non-control areas of each row.
12. [x] Show tags, order details and missing data in the reader.

## Shop receipt review (browser and Zoho verification pending)
1. [x] Compact navigation, sticky headers, Date → Actions → Zoho Tags → Subject.
2. [x] Show vendor names, receipt amounts, property filters and clickable tags.
3. [x] Review suggested tags, verify and advance, show recent tags and support undo.
4. [x] Filter and sort loaded receipts, save views and restore mailbox position.
5. [x] Group orders, flag possible duplicate receipts and tag groups explicitly.
6. [x] Add keyboard shortcuts and review the source.

## Shared mailbox layout (browser verification pending)
1. [x] Narrow the mailbox sidebar and use SM NAC.
2. [x] Remove the Assignment filter from Shop.
3. [x] Group tabs and status counts in one wrapping toolbar.
4. [x] Increase message text size and emphasize Zoho tags.

## Shared email list and reader (browser verification pending)
1. [x] Right-align Zoho tags above bordered Total, PO and Property values.
2. [x] Enlarge the Tag action and move it left.
3. [x] Remove the one-line body preview.
4. [x] Add filterable Date, Subject and Zoho Tags columns.
5. [x] Keep tag search results visible outside the reader toolbar.

## Shared email header (browser verification pending)
1. [x] Show Preview in bold red on the sender line.
2. [x] Show the recipient beside the sender.

## Jobs and iOS mail follow-up
1. [x] Run individual jobs without confirmation. Keep bulk prompts.
2. [ ] Verify the failed Shop extraction with the new retry and message log.
3. [ ] Check yearly failures and missing fields after retrying the affected receipts.
4. [ ] Verify iOS tags and filters against personal and shared web mail.

## Background jobs and receipt processing
1. [x] Identify why incomplete Shop receipt rechecks were shown as finished.
2. [x] Pause under load and resume remaining messages within the same worker.
3. [ ] Verify job scopes, pause reasons and resume behavior in the browser.

### Job scheduling and parsers
1. [x] Identify scheduled, manual and event-driven jobs.
2. [x] Group jobs by purpose and show 2026 backlog coverage.
3. [x] Save editable intervals for independent timers and show the next check.
4. [x] Give jobs descriptive names and limit automatic enrichment passes.
5. [x] Show extraction failure percentages and provide failed-only and missing-detail retries.
6. [ ] Owner verification of schedules, backlog counts, retries and receipt OCR.
7. [x] Read Floor & Decor e-receipt images and extract Grand Total and PRO JobName.
8. [x] Read Home Depot PDF jobs by row, exclude store locations and include missing POs in manual retries.

## Receipt extraction
1. [x] Reuse receipt extraction and store outcomes in AadOS.
2. [x] Show hover indicators and Parse for selected Shop and invoice emails.
3. [x] Add an on-demand job for all UNVERIFIED Shop messages with progress and estimated time left.
4. [ ] Verify selection, retries, job counts and unchanged Zoho tags in the browser.

## Web email page sizes
1. [x] Regular mail supports 50, 100, 200, 500 and All across searches and pages.
2. [x] SM NAC and SM Wozig support the same sizes and automatic loading for All.
3. [ ] Verify filtered results, loading more and changing sizes in the browser.

## Speed
1. [x] Reuse the stored state until it changes, and each email's classification until that email changes.
2. [x] Web and database may use 2 CPU cores; health checks allow 5 seconds.
3. [ ] Confirm page times and throttling after deployment.

## Shop tagging backlog
1. [x] Tag Shop mail JUNK first, 100 per sync, in a worker separate from the mail sync; “All old mail” runs the whole backlog.
2. [x] Backlog finished: 2,495 tagged, 48 JUNK.

## Background Jobs: Run all and iOS
1. [x] Run all on web and app: starts at the next timer, then follows the sequence; waits for busy workers; Stop queue.
2. [x] iOS: jobs card at the top of the Dashboard, and a native Background Jobs screen (also in More).
3. [ ] Confirm Run all in the browser and on the phone.

## Background Jobs timeline and queue
1. [x] Show each timer once, with its steps in order.
2. [x] Show why a check was skipped; steps without a timer show their trigger.
3. [x] Left-side checkboxes and Run selected, run one at a time in table order.
4. [ ] Confirm timeline, selection and queue in the browser.
5. [x] Move attachments above the message body in regular and shared web readers. Browser verification pending.

## Background Jobs and Shop filters
1. [x] Add dashboard tiles that filter jobs.
2. [x] Rename jobs and show copyable event logs.
3. [x] Restore Shop’s subject-based Junk view alongside Zoho tagging.
Browser verification pending.

## Background Jobs
1. [x] Inventory timers, workers and event triggers.
2. [x] Track current and latest run, progress, errors and next checks.
3. [x] Owner-only Settings dashboard and manual controls.
4. [ ] Confirm progress, permissions and manual runs in the browser.

## Asana task changes
1. [x] Right-side mobile due date and shortcuts.
2. [x] Remove repeated mobile section labels.
3. [x] Outlined checkmarks.
4. [x] Recent, tab-specific shake undo.
5. [x] Shared 24-hour task edit history and undo. Browser and device verification pending.

## Shop email statuses
1. [x] Add Shop defaults and status filters.
2. [x] Save Zoho status tags and counts. Auto-tag JUNK only; UNVERIFIED is the default (no tag).
3. [ ] Verify status changes and automatic tagging in the browser and Zoho.
4. [x] Shop on web and iOS: Unread, All mail, Lowe's, HD, F&D, Junk; statuses VERIFIED, UNVERIFIED, JUNK. Opens on UNVERIFIED in Unread, or in All mail when nothing is unread (Unread then hides).
5. [x] Keep existing Zoho tags visible. Shop status is UNVERIFIED only when neither VERIFIED nor JUNK is present.

## M0 — Initial GitHub bootstrap (v0.1.0)
- [x] Separate AadOS monorepo, API, and web app skeleton
- [x] Email overview endpoint that does not fabricate messages
- [x] Dashboard showing account connection state and basic inbox layout
- [x] Safe Git workflows and OpenShift/iOS entrypoint scripts
- [x] OpenShift deployment with HTTPS route for `os.aadnanda.com` and baseline CI
- [x] Password-protected owner login with explicit credential reset
- [ ] Install dependencies and run full build on a connected runner

## M1 — Secure personal mail connections
- [x] Owner identity/session authentication and CSRF-safe OAuth state (Gmail PKCE done; Zoho PKCE unsupported)
- [x] Read-only Zoho OAuth, personal-folder discovery and encrypted token storage
- [x] Folder-driven pipelines with Shop, Health and generic parsers
- [x] Manual and hourly incremental Zoho folder synchronization
- [x] Gmail `gmail.readonly`, user-label discovery and folder-driven synchronization
- [ ] Encrypted tokens in Postgres, per-account access isolation, revocation
- [ ] CloudNativePG deployment and Ecto migrations, Row-Level Security
- [ ] Oban incremental sync, dedupe, cursor/checkpoint and retry safety
- [x] Unified inbox, search, sender/account/thread grouping and pagination (unverified build, see development-handoff.md)
- [x] Show unread dashboard counts accurately
- [x] Make account inboxes and saved views first-class on the Emails page (owner browser verification pending)
- [x] Unread-first inbox, bulk local actions, and full-screen sequential email reader (owner browser verification pending)
- [ ] Show actionable and account connection errors accurately

## M2 — AI email triage
- [ ] Newsletter/promotion/receipt/bill/appointment/travel classification beyond initial Shop and Health rules
- [ ] Clear explanations, confidence, importance and action needed
- [ ] Draft response suggestions with human review (no automatic sending)

## M3 — Operational hardening and mobile
- [ ] Owner-controlled workflows for any mail modifications
- [x] Initial SwiftUI iOS workspace app and Xcode project (owner build verification pending)
- [x] Unsigned IPA packaging, local AltStore manifest, and IPA-only rolling GitHub release aligned with ajopsios (owner verification pending)
- [ ] App Store signing and release workflow
- [ ] Backup/restore, monitoring, OpenShift GitOps and staged promotion

Keep scope small: deliver useful inbox access before extending to household tasks, calendars, finance, health, files or smart-home integrations.

## Phase 2 — Calendar, Tasks & Reminders (v0.1.29 – v0.1.30)
- [x] Google + Zoho Calendar (read-only): consent flow, discovery, per-calendar enable, incremental sync, recurrence/DST, attendees, meeting links (mock-tested; live verification pending owner consent)
- [x] Calendar UI: month / week / day / agenda, filters, colours, event panel
- [x] Tasks: notes, due time, tags, search, email/event links, duplicate prevention
- [x] Reminders: durable server-side scheduling, snooze/dismiss/done, notification center, history
- [x] Dashboard: today, next appointment, 7-day schedule, reminders, quick actions
- [x] PostgreSQL primary storage (local Docker), vault-encrypted credentials
- [ ] Live Google/Zoho calendar verification and browser review
- [ ] Relational tables + Oban jobs for calendar/tasks/reminders

## Phase 3 — AI, documents and notifications (v0.1.32)
- [x] AJMCP client (auth, limits, timeouts, bounded retries, error classes, capabilities) + Settings → AI (privacy controls, test connection, status)
- [x] AI Assistant: persistent conversations (PostgreSQL), search/rename/delete, cancel/retry, grounded answers with source links
- [x] Permission-aware retrieval (email, calendar, tasks, reminders, documents) with prompt-injection defences
- [x] Email insights (summary, category, importance, reply, deadlines/payments/renewals/appointments, suggested task) with fingerprint caching and opt-in background triage
- [x] AI reply drafts (generate/shorten/formal/friendly/regenerate, edit, save, copy) — never sent
- [x] AI daily briefing on the dashboard (cached, owner-triggered, conflicts detection)
- [x] RustFS adapter + Settings → Storage; Documents module (upload with progress, folders, filters, rename, delete, authenticated download)
- [x] Text extraction (TXT, DOCX, native PDF) + PostgreSQL full-text search; document questions/compare with citations
- [x] Save selected Gmail/Zoho attachments to Documents (deduplicated)
- [x] Browser notifications for due reminders (opt-in, deduplicated)
- [ ] Live AJMCP tenant for AadOS (owner creates the site/token) and live RustFS bucket/credentials
- [ ] OCR for scanned PDFs/images; Web Push (VAPID) while the browser is closed
- [ ] Move sync/triage/extraction to Oban; normalise calendar/tasks/reminders into relational tables

## Mail speed — live sync like a mail client (in progress)

1. [x] Auto sync of the open folder/inbox: on open, on folder change, every 2 min while visible (`/sync/live`); newest page only
2. [x] Phone deletes/moves leave AadOS (Gmail history removals + newest-page check, Gmail and Zoho)
3. [x] No sync buttons; Purge is separate and purge-only (open folders refill themselves)
4. [x] 15-min scheduler syncs calendars only (no background walk of every view)
5. [x] Preview: mailbox call outside the state lock; body cache; next email prefetched
6. [x] Delete: row disappears at once; 1 read + 1 write; parallel provider calls
7. [ ] One row per email in PostgreSQL instead of the single `app_state` blob (needs migration + backup; owner approval)
8. [x] Preview: one action row (Delete, Mark read/unread, Keep unread ↓, Reply, Rules, Find, More from sender, ↑ ↓)
9. [x] "More from sender" as a right-side column with per-row and bulk read/delete
10. [x] Narrower list while previewing; bigger ✉/🗑 row icons

### Toolbox features chosen for AadOS (2026-11-17)
11. [ ] AI triage bar (Urgent / Delete / Mark read suggestions, review, apply, Re-run)
12. [ ] Auto-read senders
13. [ ] Auto-delete senders
14. [ ] Block sender
15. [ ] Spam / Not spam
16. [ ] Conversation mode + delete whole conversation
17. [ ] Group by sender + delete group
18. [ ] Day headers + Newest/Oldest sort
19. [ ] Canned replies
20. [ ] Send-as + signatures
21. [x] Email → Asana task: preview button, AI draft (title/due/project/notes), attachments, marks email read
22. [x] Zoho shared mailboxes with the same right-side “More from sender” experience as regular email and saved views (owner browser verification pending)

### Asana module (live from Asana, token encrypted; nothing mirrored)
23. [x] Connect with personal access token; Refresh; Disconnect
24. [x] My Tasks: Incoming/Overdue/Today (+Upcoming/No date with Show all), complete with Undo, Acknowledge (+all), due badges, Add/Edit time, next-7-days + Next month reschedule chips with day load, repeat chip editor, bulk actions
25. [x] Board: My Tasks sections as columns, drag & drop (Done completes), Start / Start timer / Done, collapsible columns
26. [x] Calendar: month grid, drag to reschedule
27. [x] People & Teams: everyone in my teams with overdue/today/upcoming/no-date counts and task lists
28. [x] Recurring: repeating tasks with editable rule
29. [x] New Task (name, description, project, due day/time, repeat)
30. [x] Timers: Start/Stop, work note, time logged to the task as a comment
31. [x] AI: Plan my day, Summarize view, Help me do this
32. [x] Show all; "Dashboard due tasks only" (home dashboard Asana card)

### Phase 5 — Finance & Investments (AJAdvisor port) — see docs/finance.md
39. [x] PostgreSQL `fin_*` schema (Ecto migration), NUMERIC money, ids preserved, source tracking
40. [x] Finance model ported (cost-basis rules, buckets, auto categories, insights engine, real estate, CSV, ranges) + tests
41. [x] Prices (Yahoo, previous-session close), earnings, stale/missing flags, benchmarks, daily snapshots
42. [x] Dashboard: net worth, investments, cash, RE equity, gains, allocation (type/owner/category/asset class), history chart + ranges, period changes
43. [x] Accounts & holdings CRUD, owners/types/brokerages/categories, CSV import/export
44. [x] Watchlist, investment plans, decision journal (open/scheduled/completed/dismissed), insights + muting
45. [x] Real estate: properties, equity, cash flow, valuation history
46. [x] E*TRADE OAuth 1.0a read-only sync (sandbox/production) — needs owner keys to verify live
47. [x] Plaid Link, items, reconnect, unlink, duplicate protection — needs owner keys to verify live
48. [x] Finance alerts through AadOS notifications on the existing scheduler, configurable
49. [x] AI assistant finance facts behind explicit consent
50. [x] AJAdvisor migration: dry run, idempotent apply, rollback, reconciliation report (dry run verified on real data; apply pending deploy)
51. [x] Navigation, Finance permission, iOS via WebView shell, docs

### Email views — remove, weekly review, tutoring trends (2026-11-18)
52. [x] Settings → Views: Remove a view (clears its stored copies, remembered deletions and review results; mailbox untouched) — awaiting owner test
53. [x] "Weekly review (AI)" view type with editable focus (default: Aad, 5th grade; ignore elementary/high school/other classes) — per-email AI review incl. PDF/DOCX attachments, cached, deterministic merge — awaiting owner test
54. [x] Review items on the Dashboard attention list (open actions + dates in next 14 days); done / dismiss / + Task — awaiting owner test
55. [x] Mathnasium "Session Summary" emails → structured sessions + trend tab inside the review view (weekly chart, mastered / needs practice, AI note) — awaiting owner test
56. [ ] Unit tests for ai/weekly-digest.ts and ai/session-tracker.ts
57. [ ] Decide: mark Mathnasium reports read in the mailbox after extraction (owner question)
58. [x] Email Reply menu: "✦ Reply using AI" / "Reply All using AI" always listed; disabled with the exact reason + Settings link when AI isn't ready — awaiting owner test
59. [ ] Owner: create a dedicated AadOS site + assistant in AJMCP, paste URL + site token in Settings → AI, Test connection
60. [x] AI errors show AJMCP's HTTP status + error code / network code (e.g. "AJMCP is unavailable (HTTP 502 · no_provider)") — awaiting owner test
61. [x] Compose: "Draft with AI" polishes the owner's typed text instead of replacing it ("Polish with AI") — awaiting owner test
62. [x] Triage "Run now" message names the real blocker (gateway vs. PostgreSQL storage) — awaiting owner test
63. [x] Production PostgreSQL: `aados-db` (PG16, 5 Gi) + api migrations + web `AADOS_STORAGE=postgres`; secret keys postgres-password / credential-encryption-key / internal-api-token added by hand — `bin/oc-deploy.sh` should create them on fresh namespaces (owner edit)
64. [x] AJMCP via in-cluster Service (http://ajmcp-server.ajmcp.svc) instead of the public host — public route timed out from pods
65. [ ] Messages: Send follows SMS after a failed iMessage (iMessage/SMS chip per chat); Retry as SMS shows progress, falls back to /chat/new service SMS, rechecks delivery. Untested — owner to verify.
66. [ ] Messages: spam senders whose stop reply was delivered move from Spam to Spam reports (state.messageSpamDone); Spam keeps only unhandled senders (may hold genuine messages); Not spam works from both. Untested.
67. [ ] Messages: right-click a conversation → Move to Spam reports / back to Spam / Not spam / Move to Spam (op spam.done). Untested.
68. [ ] Messages SMS on macOS 26: AppleScript into the merged chat sends iMessage. sendSms now uses the BlueBubbles Private API when on, else /chat/new service SMS, then SMS;-; id; warns when SMS was not forced; Settings → Messages → Test shows Private API status. Untested.
69. [ ] Messages: senders reported to 7726 go to Spam reports at send time; existing reports backfilled from the numbers you texted 7726. Untested.
70. [ ] Messages folders match the Mac: Messages · Unknown Senders (BlueBubbles isFiltered) · Spam · Spam reports, + Unread only. Loads 1000 chats (BB lastmessage sort is not newest-first; 150 dropped known senders → "Needs you 0"). Badge = known-sender unread. Untested.
71. [ ] Zoho reply "Invalid Input": action sent as "Reply" → now "reply"; Zoho errors show errorCode/moreInfo. Untested (no test send by agent).
72. [x] Email Reply menu: residential reply loads “Schedule Your Showing – Text Us Directly” from the live Zoho Templates folder and composes from/Cc `leads@intlord.com`. Awaiting owner verification; no message sent by agent.
73. [x] AAD action report: AJMCP reviews every PDF attachment in the view (plus email body and bounded non-PDF attachments); cached reviews versioned for refresh. Awaiting owner verification.
74. [x] Dashboard receives only open AAD actions; dates, updates, and FYIs remain in the full AAD report. Awaiting owner verification.
75. [x] Emails header: account and unread-folder pills collapse by default behind an Accounts toggle on desktop and mobile. Message sender/subject/preview typography enlarged for scanning. Awaiting owner verification.
76. [x] API OpenShift build: Hex/Rebar/dependency downloads use a 180-second Hex timeout, lower concurrency, and three bounded attempts. Awaiting owner deployment verification after build 56 timed out.
77. [x] AAD intelligence page: legacy AAD view auto-upgrades from generic to digest; report requires priority, owner, category, direct link and operational details; action overview is primary and source emails collapse as evidence. Awaiting owner verification.
78. [x] AAD report cleanup: remove legacy folder/parser header, move a large green Review now button left, and suppress stale AI-setting errors once current settings satisfy the review gate. Awaiting owner verification.
79. [x] Email action parity: Delete/Unread advance with hover/focus “& close” alternatives; custom views default to Unread and use the full sequential reader; shared mailboxes add advancing preview, reply, find, sender filtering, Asana and navigation. Awaiting owner verification.

### Native mobile app — Flutter, iOS + Android, Email first (2026-11-23) — see docs/mobile.md
80. [x] Server: bearer-token auth (same signed session token), 401 JSON for app/API calls — untested
81. [x] Server: `/api/mobile/login` (shared lockout via `lib/server/login.ts`), `/api/mobile/me` — untested
82. [x] Server: `/api/mobile/emails` + `/api/mobile/emails/mark`; list/mark logic shared with `/emails` via `lib/server/email-list.ts` — `npm run check` 0 errors; owner to verify the web Emails page is unchanged
83. [x] `apps/mobile` Flutter project (iOS + Android), bundle id `com.aadnanda.aadosapp` — owner: `flutter pub get && flutter analyze` (never compiled yet)
84. [x] Sign-in, Keychain/Keystore token, server address, auto sign-out on 401
85. [x] Inbox: view chips + counts, folder/views/categories drawer, search, pull to refresh, 2-min live sync + on resume, infinite scroll, cached first page
86. [x] Swipe read/unread and delete; long-press multi-select bulk actions
87. [x] Reader: HTML (JS off, CSP), swipe between emails, Delete/Unread advance, “& close” variants, next prefetched
88. [x] Reply / Reply all / Forward / Residential template; AI draft & polish; Send
89. [x] More from sender (sender/domain, per-row + bulk), including shared-mailbox reader access; details, unsubscribe, find (highlight) — shared reader awaiting owner device verification
90. [x] AI insight card, Summarize, Suggest follow-up; Important / Follow-up / Needs action / Reviewed
91. [x] More tab: other sections (Calendar, Tasks, Finance, …) in a signed-in web view; settings; sign out; version; dark mode
92. [ ] Owner: build + run the Flutter app on iPhone and Android; report issues
93. [x] `bin/build-ipa.sh` builds the Flutter iOS app and packages its unsigned Runner.app for AltStore — awaiting owner verification
94. [ ] Native next: shared mailboxes, Email → Asana, attachments, then Calendar/Tasks
95. [x] Mobile Mail: hide accounts and folders with zero unread messages — awaiting owner verification
96. [x] Mobile Mail: remove the top smart-view chips until replacement navigation is specified — awaiting owner verification
97. [x] Mobile Mail: detect event-like email details and add an editable event to Apple Calendar through EventKit — awaiting owner verification
98. [x] Mobile Mail: mark one or many messages as Pending action, show the persistent label, and clear it from the reader — awaiting owner verification
99. [x] Saved email value: automatic Coupon detection requires expiry language + a concrete parsed date; Gift Card is manual with no expiry — awaiting owner verification
100. [x] Conditional Coupon/Gift Card tiles appear only in the Shopping view on web and Flutter; each hides independently when empty — awaiting owner verification

### Native app tabs (2026-11-24) — see docs/mobile.md
101. [x] App icon badge = unread mail (iOS native channel, badge-only permission; Android via app_badge_plus) — updates only while the app runs (no push). Awaiting owner verification
102. [x] AadOS “a” app icon for iOS and Android (from the retired SwiftUI shell artwork) — awaiting owner verification
103. [x] Native Calendar tab: Month / Week / Day / List, swipe between periods, event details, create/edit/delete on editable calendars, calendar filter — awaiting owner verification
104. [x] Native Conference Room tab (inside Calendar): free/busy now, day timeline, 14-day list, pick room calendar, Book — awaiting owner verification
105. [x] Native Asana tab: Due / Incoming / To do / Doing / Upcoming / No date / All, swipe complete / next stage, task detail (notes, due, subtasks, comments, timer), new task, AI plan/summary — awaiting owner verification
106. [x] Messages: native client over BlueBubbles (iOS does not let third-party apps read or send iMessage/SMS); folders, unread, thread, photos, canned replies, AI suggest/summary, SMS threads — awaiting owner verification
107. [x] Native Shared mailboxes: boxes with unread counts, Unread/All list, swipe read/trash, reader with Delete/Unread advance, reply from the box — awaiting owner verification
108. [x] Native Finance: Overview (net worth, chart, allocation, alerts), Positions, Accounts, Watchlist, Real estate, Insights (mute); price refresh. Editing holdings/accounts/connections stays on the web — awaiting owner verification
109. [x] Server: JSON `GET /calendar/data`, `/room/data` (+POST pick), `/asana/data`, `/finance/data`, `/messages/data` reuse each page's load; session 401s carry `x-aados-signin` so Asana/BlueBubbles 401s no longer sign the app out — `npm run check` not run by agent

### Inbox property tiles (2026-11-24)

110. [x] Inbox view **Leads**: listing-site prospects (Zillow/Trulia/HotPads relays, Apartments.com, Rent.com, Zumper, Realtor, Redfin, TurboTenant, ShowMojo …) and Rentec applications, any age — awaiting owner verification
111. [x] Inbox view **Scanned Docs**: subject "Scan from …" or sender sandip.smtp@itspector.com — awaiting owner verification
112. [x] Inbox view **Rent Payments**: money received via Cash App (cash@square.com "sent you $" / "You accepted $"), Zelle, Venmo "paid you", PayPal, Rentec EasyPay — awaiting owner verification
113. [x] Needs attention / People / Bills & renewals / Bulk removed from the inbox tabs (web) and app Dashboard tiles; `?view=` links still work — awaiting owner verification
114. [x] Mobile app: native Settings (all web tabs) via `/settings/app`; Gmail/Zoho reconnect in the in-app browser with auto-return — awaiting owner verification


### Email reader, speed and body search (2026-11-27)

115. [x] Preview: "Delete & close" / "Unread & close" always visible (no hover); full action row (incl. Reply, Rules, Find, More from sender, ↑ ↓) repeated below the body — awaiting owner verification
116. [x] Images: frame allows http: images, no referrer; Gmail cid: inline images embedded; next email's images warmed — Zoho cid: images not handled yet — awaiting owner verification
117. [x] Background read-only prefetch of every unread email body (all accounts) after each sync; nothing marked read — awaiting owner verification
118. [x] Emails page shows one search bar (global top search hidden there) — awaiting owner verification
119. [x] Body full-text search: PostgreSQL `mail_bodies` (API migration 20261127000001) filled in the background (300/run, text only, read-only); Emails search and /search match body text — awaiting migration + owner verification
120. [ ] Zoho inline (cid:) images
121. [ ] Image proxy (fetch remote images server-side so senders never see the browser; makes wider image prefetch safe)
122. [x] Settings → Rules: one page for Suggestions, AadOS rules, native Gmail filters (list/create/delete), Zoho (link to Zoho filters; not readable via API), built-in AadOS rules (read-only), activity log — awaiting owner verification
123. [x] Rule suggestions from stored mail (bulk senders piling up unread); owner picks action, where it lives (Gmail filter · AadOS this account · AadOS all accounts) and Auto vs Ask first; Hide — awaiting owner verification
124. [x] AadOS rule engine: Auto acts only on mail received after the rule exists (runs after live sync adds mail); Ask first waits for Apply/Skip; existing mail only via Apply now; delete = mailbox Trash; logged — awaiting owner verification
125. [x] Rules links: sidebar (under Emails), Emails header, reader "☰ Rules" (Zoho → prefilled AadOS rule; Gmail panel → All rules) — awaiting owner verification
126. [ ] AI-evaluated rule suggestions (beyond the bulk-sender heuristic)
127. [ ] Gmail native Delete/Important via filters (TRASH / IMPORTANT labels) — not offered until verified against the Gmail API
128. [x] AadOS rules: up to 3 conditions (From/Subject/To contains) with all/any; actions Mark read · Delete (Trash) · Important · Follow-up · Pending action · Reviewed; rules never act on the same email twice; reader ☰ Rules prefills sender + subject — awaiting owner verification
129. [x] Zoho native filters: not possible — Zoho Mail REST API has no filter endpoints (checked 2026-11-27); Zoho users use AadOS rules or Zoho Mail → Settings → Filters
130. [x] Undo: delete (Gmail untrash; Zoho move back to its folder), mark read (incl. by opening), mark unread; rule actions too; last 20 changes kept (server `mail-undo.ts`, `/api/mobile/emails/undo`, `/emails/undo`) — Zoho restore by message id unverified — awaiting owner verification
131. [x] Web: ↶ Undo in the Emails header and ⌘/Ctrl+Z — awaiting owner verification
132. [x] Phone: shake to undo (sensors_plus, deliberate two-swing shake, foreground only) → confirm dialog → result snackbar — needs `flutter pub get` + app build — awaiting owner verification
133. [x] Phone: Settings → Rules (opens the web Rules page in the signed-in web view) — awaiting owner verification
134. [x] Fix: Settings → Rules 500 when a Gmail filter has no action/criteria (forward-only/legacy filters) — awaiting deploy
135. [x] Rule conditions: Body field (search index; new mail read from the mailbox when a rule needs it) and "matches pattern" (case-insensitive regex) — web form + engine — awaiting owner verification
136. [x] Create rule from emails: `/api/mobile/rules` draft (common sender/domain/name, shared recipients, subject exact/prefix/pattern from similar subjects; body text for one email), preview count, create at AadOS (account/all) or Gmail filter; Zoho listed disabled (no API) — awaiting owner verification
137. [x] Phone: "Create rule…" in the reader menu and the selection menu → rule screen (tick/edit conditions, pick a phrase from the body, all/any, action, where it lives, Ask/Auto, apply to existing, Check matches) — needs app build — awaiting owner verification
138. [x] Rule builder (web, `RuleBuilder.svelte`): create from the reader (☰ Rules, Gmail + Zoho), from selected emails (☰ Create rule), or blank (Settings → Rules → + New rule); edit any AadOS rule (Edit · Dry run) — awaiting owner verification
139. [x] Dry run: matches in all stored mail, last 7 days first, then 30/90/365/All ("Look further back" when none); per email "would change" / "already done"; web builder + phone rule screen — awaiting owner verification
140. [x] Phone: Settings → Rules (web view) gets Edit · Dry run; Gmail filter rows no longer wrap "Delete" letter by letter — awaiting owner verification
141. [x] Phone inbox header: **R** button (left of search) opens Settings → Rules — needs app build — awaiting owner verification
142. [x] Phone More: web links removed; Settings pages listed directly in More with Rules, Shared mailboxes, Messages, Finance; ordered by how often each is opened on this phone (starts Rules first); reconnect warning on Emails & Calendar; old Settings screen moved to Trash — needs app build — awaiting owner verification
143. [x] Web: Settings tabs and the header ⚙ Settings menu list the most-opened pages first (per browser; starts Rules first); Emails header Rules button is now **R** — awaiting owner verification
144. [x] Web: ⚙ Settings back in the header (between Purge and Sign out), opening on hover/focus (click = Settings home; most-opened first); sidebar Settings group removed; header ⚙ Settings dropdown removed; duplicate Rules link under Emails removed — awaiting owner verification
145. [x] Phone More: RECENT section (last 3 opened, newest first) above ALL · MOST USED FIRST — needs app build — awaiting owner verification
146. [x] Coupons: expiry optional ("no expiry"; sorted last); phone reader ⋯ and selection ⋮ menus get Save as coupon (No expiry / Pick date) and Save as gift card — needs app build — awaiting owner verification
147. [x] Smart rules: action "Save as coupon" + "Keep only the newest N matching emails" (older → Trash, logged, undoable); runs when new matching mail arrives (Auto) and on Apply now / apply-to-existing; dry run marks "→ Trash (older)"; builder suggests coupon + keep 2 for promotional emails (web + phone) — awaiting owner verification
148. [x] Inbox tab rules on Settings → Rules: Leads / Scanned Docs / Rent Payments show their built-in detection (switch off), owner include/exclude conditions (contains or pattern), Edit · Dry run (why each email is in the tab), Open tab; used by tab lists and counts on web, phone and dashboard — awaiting owner verification
149. [x] Phone badges: Mail tab = shared mailboxes unread on the left (blue) and all unread mail on the right (red), growing outward so they never overlap; home-screen icon = both added; shared count refreshed every 5 min and on resume — needs app build — awaiting owner verification
150. [x] Web browser tab title: "(all unread mail · shared) Page" — same numbers as the phone badges; shared refreshed every 5 min — awaiting owner verification
151. [~] Removed 2026-11-28 (unsigned sideload builds get no App Group, so the widget could never read app data). Was: iPhone mail widgets (WidgetKit): Small / Medium / Large (full screen = Large + Medium); sections counts (mail · shared), latest unread, 7-day received chart, per account, Leads/Scans/Rent, rules today; server `/api/mobile/widget`; app pushes data via app group `group.com.aadnanda.aados`; More → Widgets to pick/reorder sections and email count — needs owner Xcode step (Widget Extension target `AadOSWidget` + App Group on Runner and widget), then widget code moved in from `ios/AadOSWidget-src/` — untested
152. [~] Dropped with 151. Was: Widget taps: deep links (aados://email/<key>, aados://mail) open the app today; routing to the exact email not wired yet
153. [x] Rent Payments tab split into **🏦 Rentec** and **💵 Cash App** (web, phone strip, dashboard tiles, Settings → Rules). Rentec: Rentec Direct payment mail; ACH failures (failed/returned/rejected/declined/NSF/reversed) show unread and first until "✓ Handled", other notices (autopay enabled/changed/cancelled, received) show as read; count = open failures. Cash App: Cash App, Zelle, Venmo, PayPal, tenant rent emails; "✓ Posted" per row and in bulk; count = not posted. Old `view=rent` links and the saved Rent rule (now Cash App's) still work — awaiting owner verification
154. [x] Email row buttons trimmed: no Reviewed / Not needed / Not important / Needs action / Follow-up (web + phone); "→ Asana" on each row opens the existing Create Asana task form, which now leaves the email unread by default; older follow-ups can still be removed; payment tabs show only Posted/Handled + Asana — awaiting owner verification
155. [x] Fix Rentec/Cash App tiles: Rentec open count/list follows AadOS Handled state instead of mailbox unread; Cash App recognizes its actual `Payment received` subject plus legacy formats while excluding `Payment sent` and statements; opening either payment tile imports matching read/archived history through provider-wide search; tab hover text states the exact matching criteria — awaiting owner verification
156. [x] Email selection toolbar attaches directly to the message list and aligns “Select all shown” with the row checkboxes instead of occupying a detached full-width card — awaiting owner verification
157. [x] Personal Google Contacts cleanup: duplicate review/merge (same phone, email or distinctive name; removed records recoverable from Google Contacts Trash) and previewed US phone normalization; writable Contacts reconnect required — awaiting owner verification
158. [x] Cash App tab renamed **💸 P2P** (web, Settings → Rules, phone strip/dashboard). Adds Zelle: subject “Money was sent to you with Zelle” sent to mansasinghllc@gmail.com; hover lists what it includes; history sync searches cash@square.com and alertnotifications@message.truist.com. Internal id stays `cashapp`, so saved rules, links and Posted flags carry over — awaiting owner verification
159. [x] Email connections: shared server-managed Microsoft OAuth supports personal Outlook/Live and Microsoft 365 accounts without per-user Entra credentials; a left provider/email tree selects one account or provider for the compact right-hand controls; one top-right Add menu offers Zoho, Gmail, Outlook.com and Microsoft 365 and marks Microsoft unavailable until shared credentials exist — awaiting shared Microsoft app credentials, deployment and owner verification

### Microsoft personal accounts and OneDrive (2026-12-05)
- [x] Connect ssnanda@live.com through the Outlook.com app (Azure app "AadOS", Default Directory, Personal accounts only; Mail.ReadWrite, Mail.Send, User.Read)
- [x] Rewrite the Outlook.com setup steps in Settings → Mail & People with Azure's current screen labels ("Try Azure for free", "Personal accounts only", Manage → API permissions, Overview → "Add a certificate or secret")
- [ ] Microsoft 365 Family members (personal accounts): connect each with ＋ Add → Outlook.com when wanted; same app registration
- [~] Microsoft 365 integration (files, not mail): Documents → ☁ OneDrive — connect accounts (same Azure app as Outlook.com, scope Files.ReadWrite, redirect /oauth/microsoft365/callback), quota bar, browse, search, preview, download, upload (≤ 25 MB), new folder, rename, delete to the OneDrive recycle bin. Built; waiting on verification
- [x] Outlook.com settings: Test button for the app credentials, save rejects a swapped ID/secret, saved ID shown, ＋ Add menu stays open on hover
- [~] Outlook.com mail in Emails: live sync deleted every message it fetched (removeFromFolder got the present ids); fixed to prune like Zoho. Waiting on verification
- [~] App: Outlook.com in Settings → Mail & People (connect, Reconnect always offered, no calendar switch), Outlook badge/colour/name everywhere
- [~] Outlook inbox rules like Gmail filters (Settings → Rules, Create rule…, suggestions); needs MailboxSettings.ReadWrite → Reconnect once
- [~] Family: Benefits is its own section (members who had Finance keep Benefits)
- [~] Sideloop (moved from TapTether's SideLoader, 2026-12-05): app ☰ → Sideloop, Lockdown Probe under its ⋯ menu; hourly background renewal check (Workmanager, BGTask com.aadnanda.aados.sideloop-refresh) with failure alerts. Waiting on device verification
  - [~] 2026-12-23 functional pass (untested): job polled every 2–4 s until done (Apple code prompt shows at once, no 90 s one-shot); Automatic renewal card (Renew now → /api/auto/run, due list, last run, next check, failures); apps sorted soonest expiry first, red <1 d / orange <2 d; "Update to X" when a source is newer; Re-sign allowed from Sideloop's install record when the iPhone scan fails; background alert once per signing when <1 d left. Server gap: the automatic job is not exposed on /api/job, so its Apple code prompt cannot show on the phone
- [~] App: Settings → Mail & People → Outlook.com app (Azure) panel: Application (client) ID, secret Value (saved hint), Secret ID, redirect URI copy, Save, Test (same web actions)
- [~] Microsoft 365 setup moved to Settings → ☁ Microsoft 365 (Azure steps, connect, reconnect, disconnect); Documents → ☁ OneDrive only browses files
- [ ] Later Microsoft 365 ideas: OneDrive files in AadOS search and the Assistant, save email attachments to OneDrive, mobile-native OneDrive screen

### School hot lunch (2026-12-11)
- [~] Dashboard: today's and next hot lunch (item, price) from "Your Lunch Order Confirmation"; on hold until the "Online Lunch System Receipt" arrives
- [~] Dashboard → Aad → Lunch: current month schedule
- [~] Dashboard: red reminder from "… Hot Lunch Ordering is Now Open!" until that month has a paid order or the deadline passes
- [~] Receipt matching: a receipt pays the order before it even when total, order number or sender differ
- [~] Web + app Dashboard: today's lunch until 4 PM, then the next day's (Monday's over a weekend)
- [~] App: lunch card, red order reminder, and iPhone alerts at 4 PM (next day) and 6 AM (same day), scheduled on the phone
- [ ] Check the order parser against a real orgsonline.org email (built on assumed layouts)

### Purge keeps local email data (2026-12-17)
- [~] Purge emails / Clear data keep what was set in AadOS (Handled, Posted, Dispute, Not sure, coupons and gift cards, follow-up, importance, reviewed, categories, opened, lead contact and AJOps lead id) and put it back when the email syncs again (`mailMarks`, lib/server/mail-marks.ts); emails removed in AadOS stay removed

### Focused AI: Aad dashboard (2026-12-18)
- [~] Settings → AI → Focused AI (replaces the Email triage card; its Run now stays in Background Jobs): per folder a switch, what to look for, assistant, Read now. Full text of that folder only; the general full-text setting can stay off
- [~] Whole emails with PDFs go to AJMCP in one internal job (`/v1/assistant`, no transcript), with the instructions of the folder's own assistant; older gateways still get small pieces
- [~] Aad page reading controls (owner): Read with AI, Stop, hourly on/off, and how far back (7 to 180 days, 30 by default). Older mail is not read; results already read stay in History. The whole folder is fetched only when stored mail doesn't cover the window
- [~] Breaks (first day and the day school resumes) and sign-up deadlines such as clubs are always picked up, and stay on the page until they pass, even from old emails
- [~] Email reads go to AJMCP as `email-review`: they wait for a free slot (up to 290 s) instead of failing after 15 s; needs the matching AJMCP version
- [~] Settings → AJMCP: one AJMCP admin sign-in (saved encrypted) replaces the integration token and the login per Connect
- [~] Aad page: "right now" lines, To pay, paid marks, and History (one row per topic with every email, date, payment and receipt)
- [x] Unit tests `tests/weekly-digest.test.ts`
- [~] Settings → AI no longer shows an old setup error after the settings are fixed; a new read clears the last error
- [ ] Try against real emails; AJMCP assistant `aad` must be pushed and chosen first

### Email reader matches Gmail (2026-12-17)
- [~] Web: bare web addresses in an email are clickable, and logos sized only by height keep their size (`lib/email-html.ts`, Emails and shared mailboxes)
- [ ] App: same two fixes in `email/body_view.dart`

### Weekly review: past due (2026-12-19)
- [~] Past-due actions in their own collapsed group (30 days, "All not needed"), no longer urgent and not on the Dashboard; money still owed stays open; passed dates leave by themselves. Waiting on verification

### Rules in GitHub (2026-12-17)
- [~] Settings → GitHub: Parsing Logic and Statuses kept as `rules.json` in a separate private repository. Every save is committed, every copy of AadOS checks for changes every 5 minutes (job "Sync Parsing Logic and Statuses with GitHub"), older versions can be restored. A repository that is not private is refused. Waiting on verification
- [~] `release-all.sh` clones or pulls the local copy (`../aados-rules`) before the release table
- [~] Statuses: the tick list shows the mailbox's own Zoho tags apart from other mailboxes' statuses, and no built-in status that is a tag nowhere in Zoho. Waiting on verification
- [ ] Other settings in the same file (Rules, Views)
- [~] Parsing Logic: "Emails from" per mailbox (All years or a first year; was: bills of 2026 only), count of bills read, Run now goes on until all are read. Waiting on verification
