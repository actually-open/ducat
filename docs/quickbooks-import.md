# Import QuickBooks transactions into Ducat

## What is available now

On the web, choose **Import from QuickBooks** at the top of **Accounts**, or find it with ⌘K. Owners and accountants can update existing USD transactions. One import handles every bank, card and treasury account in the QuickBooks file or company, over any period. It matches bank transactions that are already in Ducat and never creates them, so connect each bank and card first, and bring in its older history. Nothing is sent back to QuickBooks.

1. **Upload an export** accepts UTF-8 CSV or a single-sheet XLSX register or General Ledger. Include Date, Account, Split or Category, and either Debit and Credit or a signed Amount. Use negative amounts for spending and positive amounts for receipts, even on a card. Include Name, Transaction Type, Num, Memo, Class, Location and Currency when available. Use US or ISO dates. For splits, repeat the account, date, payee, memo and Transaction ID on each category row. Summary-only splits stay in review. A file can contain up to 20,000 rows, 4 MB on disk and 3 million characters after conversion. Workbooks are read in the browser.
2. **QuickBooks Online** requires Intuit app credentials. Set `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET` and `QUICKBOOKS_ENV` on the API server. Use `sandbox` for development or `production` with live keys. Register the exact `PUBLIC_API_URL` plus `/api/quickbooks/callback` as the redirect URI. Restart the API. Connect from the import page, confirm the company and scan its whole history, a year, or the dates you choose, up to 20,000 purchases and direct deposits. Before each batch is applied, the days it covers are read again.
3. **Map** the source account, categories, classes and locations. A first pass fills in the gaps for you to check. Banks and cards are paired by payments with the same amount and date. Categories are matched by the company's AI model, which is sent the category names, how often each was used and its most common payees. It leaves out what it is unsure of. **Review** shows candidate matches within three days. Check any duplicate, changed or previously approved item yourself. Optionally copy the payee and memo. **Confirm** shows category, bank and net income changes. Approve as many matches as you like at once. They are applied 100 at a time, each batch whole or not at all, under one entry in **Recent imports**. A stale match stops its batch and the ones after it. What was applied before stays, and the import can be continued or undone.
4. **Recent imports** shows the last 30 scans. Reopen a draft within 24 hours to restart mapping. Applied imports link to journal entries. Preview undo reverses the ledger impact for the entire batch if all changes are still eligible. It leaves contacts and the audit trail in place.

**Payments that need a journal.** QuickBooks often books a payment to payroll liabilities, prepaid expenses or a similar current account, and moves the cost to the profit and loss with journal entries. The import does not read journal entries, so using QuickBooks for the payment alone would take the cost off the profit and loss. These are never selected for you. Review lists them under **Needs a journal**.

**From an MCP client.** A client with `ledger:post` can run the import with `quickbooks_status`, `quickbooks_scan`, `quickbooks_map`, `quickbooks_preview`, `quickbooks_apply` and `quickbooks_undo`. The mapping and the previewed batches are kept on the scan. Apply takes the approval from the latest preview and posts only what that preview showed, about 40 seconds at a time, until nothing remains. It leaves out payments that need a journal. Connecting QuickBooks still takes a signed-in person, and the import is not available by text message.

The current scope is up to 1,000 source movements per mapped account per scan. Re-scan to handle a different account or remaining rows. Use the existing workflows for open proposals, transfers, amortization, signed statements, closed periods, foreign currencies and complex settlements. The comparison is limited to supported movements. It does not certify that the two ledgers reconcile.

## Product design and longer-term plan

The following design includes future work such as linked settlements, scheduled scans and report comparisons. The usage guide above describes the implemented scope.

An accountant has already categorized November in QuickBooks. The owner has already connected the same checking account to Ducat. They should be able to pick November, see which records refer to the same money, and apply the accountant’s work to those existing transactions. Every change should open back to its source and be reversible where the books allow.

**Start with “Update existing transactions”.** Import the accounting decisions against real bank and card activity. Keep QuickBooks unchanged. Never create a second bank feed, silently add a missing payment, or mark a statement reconciled. A successful import can still leave differences between the two sets of books.

[User flow](#what-the-user-sees) · [Worked example](#a-concrete-november-import) · [Field ownership](#source-and-field-ownership) · [Connection and files](#how-data-gets-in) · [Matching](#find-the-right-ducat-transaction) · [Apply and undo](#apply-verify-and-undo) · [Repeat imports](#repeat-imports-and-changes-upstream) · [Engineering plan](#implementation-map-for-this-repo) · [Release checks](#delivery-order-and-release-checks)

## What the user sees

| Step | Screen and action | What happens |
| --- | --- | --- |
| 1 | **Transactions → Import → QuickBooks** or **Settings → Connections → QuickBooks** | Show the current Ducat company, previous imports, and any drafts. Offer **Connect QuickBooks Online** and **Upload an export**. |
| 2 | **Confirm company** | After Intuit consent, show the QuickBooks company name, company ID suffix and home currency alongside the destination. Require confirmation. On the file path, show file names, detected company and a sample of rows. A different company requires a separate setup. |
| 3 | **Choose scope** | Default to the last completed month, with an inclusive custom range. Pick the bank and card accounts. Show last bank sync, coverage, closed months and signed statements. Refresh stale feeds before matching. The user can scan closed months for differences. |
| 4 | **Map accounts and names** | Confirm each QuickBooks payment account against an existing Ducat bank or card. Map category accounts, vendors, customers, classes and locations. Show how many rows each choice affects. Offer **Save and resume**. |
| 5 | **Find matches** | Stage a read-only snapshot with progress by account and type. Report fetched documents, distinct movements, unsupported records and incomplete pages separately. A failed page can be retried. An incomplete scan cannot be applied. |
| 6 | **Review differences** | Group exact matches, ambiguous matches, protected records and missing items. Show current and proposed values next to each other, the reason for the match, and the effect on the books. Select a subset. Nothing posts while reviewing. |
| 7 | **Confirm changes** | Show company, period, selected rows, first postings, corrections, links, superseded proposals and dollar changes by account. Expand any count to see its rows. **Apply 2 updates and 1 link** approves only that frozen set. |
| 8 | **Import results** | Show actual counts and differences, links to transactions and journal entries, and next actions for unresolved rows. Offer **Download differences**, **Check for changes** and **Preview undo**. Open a past run from either entry point. |

A signed-in owner or accountant may connect, map, apply and undo. An MCP client they granted `ledger:post` may scan, map, apply and undo, but not connect. Enforce session or token, company membership and posting checks on the server. Viewers can see applied results and linked transactions they normally have access to. Credentials, uploaded originals, draft edits and approval actions stay restricted. Background jobs may stage data. Only an approval of the current preview can cause a posting.

## A concrete November import

Illustrative USD records for Northwind Labs, checking ending 4410. Six QuickBooks movements are in scope. These amounts use the sign of the bank movement.

| QuickBooks | Ducat before | Decision | Result |
| --- | --- | --- | --- |
| Nov 3 · Figma · −$450 | Posted to Software, same fields | Link only | Save the match. No new entry. |
| Nov 4 · Slack · −$875 | Posted automatically to Marketing | Use QuickBooks | Move $875 to Software. The same transaction retains its receipt. |
| Nov 9 · Harbor Supply · −$240 | In review | Use QuickBooks split | Post $180 to Office Supplies and $60 to Software against one $240 bank credit. |
| Nov 12 · Blue Bottle · −$18.50 | Two equal charges on the same day | Choose a match or defer | Show both, including bank references and receipts. Neither is preselected. |
| Nov 18 · Metro Hardware · −$125 | No corresponding bank line | QuickBooks only | Check coverage, refresh the feed or find an existing line. Leave out until resolved. |
| Nov 24 · Annual Cover · −$1,200 | Active amortization schedule | Protected | Open the existing schedule. The import cannot unwind it. |

Selecting the first three rows **updates two transactions and links one unchanged transaction**. There are zero new bank records. One reversal and two new postings produce these net changes.

| Account or measure | Change |
| --- | ---: |
| 6300 Marketing and Advertising | −$875 |
| 6200 Software and Subscriptions | +$935 |
| 6510 Office Supplies and Equipment | +$180 |
| Posted checking balance | −$240 |
| Net income | −$240 |
| Bank feed amount, dates and row count | Unchanged |

The $240 was already visible in the bank feed. Posting it moves it out of review. The Slack correction has zero net cash impact. If one coffee charge is confirmed as a new Meals posting, the other remains untouched and net income falls by another $18.50. If all three initial decisions are imported again without changes, the second run writes zero entries.

**What the receipt shows for Slack.** The November 4 bank line still reads −$875. The reversal debits Checking $875 and credits Marketing $875. The replacement debits Software $875 and credits Checking $875. Opening that transaction shows the QuickBooks purchase, original journal entry, reversal, replacement, approver and attached receipt.

The six source payments total $2,908.50. The three approved records cover $1,565. The $1,343.50 left for review describes the value of the deferred records. It does not measure a cash discrepancy. For example, Annual Cover may already be reflected in both ledgers.

## Source and field ownership

| Field | Default behavior | Review rule |
| --- | --- | --- |
| Ducat transaction ID, provider ID, source account, amount, currency, posted date, timestamp, statement text, raw payload and chain references | Keep the bank record intact. | A different account, currency, amount or direction blocks the match. Compare dates separately. A correction to bank data belongs in the source workflow. |
| QuickBooks document type, ID, number, version, transaction date and links | Store as import provenance, separate from bank identifiers. | A check date can precede settlement. Show both dates. Keep the existing Ducat book date for a correction and bank date for a first posting. Flag period differences. |
| Category or splits | Replace the complete category side with the approved mapped lines. | Show each account, amount and tracking field. Require an exact balance. Never flatten splits or guess an amount to absorb a difference. |
| Vendor or customer | Use a confirmed contact mapping for the entry. | Show the mapped payee and original bank description in transaction details and search. Resolve merged names to the kept contact. Preserve logos, aliases and unrelated contact data. Never rename or merge contacts implicitly. |
| Class and location | Map QuickBooks class to class and location to department. Respect line-specific values before document defaults. | Preserve existing values when the source omits a field. A changed split without a clear allocation requires review. [Intuit documents class tracking at different levels.](https://static.developer.intuit.com/output_html/qbo/docs/workflows/categorize-income-and-expenses.html) |
| Memo, line descriptions, tags and attachments | Fill an empty memo from QuickBooks when selected. Keep local notes, tags and receipts. | Offer explicit replacement of a populated memo. Missing source data never clears local data. Changing splits requires a decision about any line-specific notes or tags that cannot be paired. |
| Cleared state, reconciliations, rules, historical approvals and posting policy | Preserve them. | QuickBooks clearance is evidence. Ducat statement sign-off remains a separate human action. Never create a recurring rule as a side effect. |

**Mapping order.** Reuse an approved mapping by external ID. Otherwise suggest compatible full account path, code and type, or an exact normalized contact name and known aliases. Require confirmation of payment accounts even when names look identical. Show the institution, last four digits, account kind, currency, local ledger account and overlapping feeds. Different accounts can share a mask. Ambiguous or inactive mappings block affected items.

Map each payment account to an existing `source_accounts.id` and verify its `ledger_account_id`. Category accounts map to active posting accounts. Keep parent and child accounts distinct. Flag any many-to-one category mapping that changes report granularity. To create a missing category, contact, class or department, preview the new record and approve it explicitly. Keep creation outside a read-only scan. Remapping invalidates affected decisions and regenerates their preview.

## How data gets in

### QuickBooks Online

1. Register separate sandbox and production Intuit apps and exact callback URLs. Request `com.intuit.quickbooks.accounting`. Generate a short-lived, single-use `state` bound to the signing user, session, Ducat company and environment. Validate the callback, exchange the code server-side, and confirm the returned `realmId` using company information. Intuit’s accounting scope is broad. Limit the adapter to authorized reads and queries, with no QuickBooks accounting write operations. [OAuth flow](https://static.developer.intuit.com/output_html/qbo/docs/develop/authentication-and-authorization/oauth-2.0.html) and [available scopes](https://static.developer.intuit.com/output_html/qbo/docs/learn/scopes.html).
2. Seal credentials with Ducat’s existing credential encryption. Serialize refreshes per connection, store the latest token pair atomically and prompt for reconnect on revocation. A reconnect to another realm cannot reuse this company’s links. Disconnect revokes access, clears secrets and cancels pending work while preserving approved audit history. [Intuit’s token guidance](https://static.developer.intuit.com/output_html/qbo/docs/develop/authentication-and-authorization/faq.html).
3. Read company preferences, accounts, vendors, customers, supported classes and departments, plus referenced items as needed. Fetch supported transaction types independently. Follow referenced documents across date boundaries for context. Only movements within scope are eligible. Keep source IDs as strings and distinguish entity types. [Intuit identifiers](https://static.developer.intuit.com/output_html/qbo/docs/learn/learn-basic-field-definitions.html).
4. Checkpoint each entity, date window and page. Use supported filters and `STARTPOSITION` with `MAXRESULTS`, up to 1,000 results per query. Deduplicate by source identity, detect moving pages and recheck changes since scan start. On throttling wait at least 60 seconds, respect longer provider guidance, then retry with backoff. Surface quota exhaustion. [Query syntax](https://static.developer.intuit.com/output_html/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries.html) and [limits](https://static.developer.intuit.com/output_html/qbo/docs/learn/limits-and-throttles.html).
5. Cross-check movement totals against QuickBooks ledger detail for the mapped accounts. Inspect report headers and basis. Use comparable accounting periods and basis, and split long ranges into windows of six months or less. Report rows serve as checks, never as a second set of transactions. [Intuit Reports API](https://static.developer.intuit.com/output_html/qbo/docs/workflows/run-reports.html).

### Upload an export

Use the same review flow without an Intuit connection. Ask for an **accrual General Ledger** export covering all sides of the transactions, with debit and credit columns, plus the chart of accounts if available. Accept individual XLSX files or CSV equivalents. Users can extract the relevant sheets from QuickBooks’ Excel bundle. [Export instructions](https://quickbooks.intuit.com/learn-support/en-us/help-article/list-management/export-reports-lists-data-quickbooks-online/L1xleDrLp_US_en_US) and [ledger columns](https://quickbooks.intuit.com/learn-support/en-us/help-article/profit-loss-reports/create-report-shows-debits-credits-transaction/L1zvqNX0e_US_en_US).

- Preview the worksheet, header, date and decimal conventions, currency and signs. Map date, type, reference, bank or card account, counter-account, debit, credit, payee, memo and optional tracking columns. Keep source sheet and row numbers. Support a flat register only when the payment account, signed total and complete category side are known.
- Exclude report headings, running balances, opening figures, subtotals and totals from transaction rows. Use those balances as checks. Rebuild entries only when the grouping is unambiguous and balanced. A row labeled “Split” without its detail needs another export. Report each rejected row with a reason.
- Record a file hash and a normalized document fingerprint. An identical file resumes its prior run. Across different exports, compare the full line set, dates, references and duplicate counts. A fingerprint proposes an identity. Two identical purchases remain distinct. Without a stable ID, edited records require reconfirmation. A file omission never signals deletion.
- Parse bounded file sizes, sheet dimensions and decompressed data. Do not run macros or formulas, follow external workbook links or send source files to a model. Reject unsupported workbooks. Escape formula-like text when exporting differences. Purge temporary files after parsing or expiry.

## Turn accounting documents into bank movements

Match the **bank or card side of an entry**. A document can contain many category lines, no payment, or two sides of a transfer. Keep the parent document, line IDs, linked records and the mapping that produced each proposed movement. The source key is Ducat company + environment + QuickBooks realm + entity type + ID + payment leg. Use a stable leg identifier, never the array position or amount. Losing a leg’s identity requires a new review.

Record the document version, last update time, transaction date, source account, currency, signed total, payee, memo, normalized lines and linked document versions. Hash the complete accounting content separately from volatile metadata. Convert decimal strings to integer minor units without floating point rounding. Start with USD companies and USD settlements. Reject unsupported precision and unsafe totals. Use **debit minus credit** on the payment account. A credit card charge is negative and a payment onto the card is positive. Display liability balances in the card’s own direction in reconciliation.

| Input | Treatment |
| --- | --- |
| `Purchase`, including checks and card purchases, and simple purchase credits | Match one settlement. Derive direction from the bank or card posting. Allow one category or fully mapped same-direction splits that total the absolute amount. Refunds reduce the original expense where appropriate. |
| Direct `Deposit` with independent, fully explained lines | Match the net bank debit once. Use the actual counter-accounts. Do not infer income from a positive bank amount. |
| `Transfer` or credit card payment | Pair equal and opposite settlements on different mapped accounts. Show both sides together. If already booked together, just link both. Otherwise require an explicit paired confirmation. Hold if either side is missing, grouped elsewhere or protected. |
| `Invoice`, `Bill`, credit memo or vendor credit | Keep as supporting records. No standalone bank movement. |
| `Payment`, `BillPayment` and linked deposits | Follow [Intuit’s linked transactions](https://static.developer.intuit.com/output_html/qbo/docs/workflows/manage-linked-transactions.html). Follow payments through Undeposited Funds to their deposit. Count only actual bank legs. Where the books use receivables or payables, confirm the underlying balance and clearing entry. Never book the invoice and its collection as two sales. Hold these chains for specialist review in the first release. |
| Processor payout, batched settlement, partial payment or one payment covering multiple documents | Show a grouped explanation. A $1,000 receipt less $30 in fees yields one $970 deposit. Check existing Stripe activity and clearing accounts. A mixed debit and credit entry cannot go through the ordinary split form. Defer until every leg and existing counterpart can be proved. |
| Sales and refund receipts, item or inventory detail, tax, payroll, FX, manual journal or unsupported type | Show available supporting entries and the reason for exclusion. Count any bank impact in the comparison. Keep these read-only until a dedicated translation preserves all posting lines. |

Build the comparison from distinct movements. If a report reveals bank activity missing from the supported entities, show the unexplained amount and reference. Never attribute a difference to an arbitrary category.

## Find the right Ducat transaction

1. **Honor a prior link.** Load existing links before date searches, including linked documents moved outside the period. Revalidate the company, source account, signed amount and currency. A changed amount, removed bank leg or conflicting link goes to **Changed since last import**. Never fall through to another transaction automatically.
2. **Build the candidate set.** Among unlinked, settled lines require the same company, mapped source account, currency and exact signed minor units. Start within three calendar days either side of the QuickBooks date. Load the extra days at both range edges and check for competing source documents there too. A match outside the requested period needs individual approval and both periods in the preview.
3. **Suggest only unique matches.** An exact trusted reference or a confirmed payee on the same date is strong evidence. Require a single eligible counterpart in both directions before offering bulk selection. Common descriptions or similar names only help rank candidates. Two equal charges or two documents competing for one line require a human choice. Never assign in row order.
4. **Resolve exceptions.** Open a side-by-side view with account, dates, amount, reference, original description, existing journal, approval history and receipt. Allow **Choose this transaction**, **Reject match** or **Decide later**. A wider date search can find an outstanding check. It cannot bypass financial constraints. Reserve both ends of a chosen match and recompute competing suggestions.
5. **Explain gaps on each side.** For **QuickBooks only**, show last sync, unconnected accounts, pending authorizations and possible coverage gaps. Offer refresh, remap or find an existing transaction. For **Ducat only**, leave the transaction in its current state. Neither absence nor exclusion authorizes a new entry, deletion or unexclude action.

### Decide what changes

Compare the full current journal with the proposed lines, including contact, tracking and tags. Compare line collections with multiplicities so two identical splits survive. Show a single before/after diff per field, plus the exact proposed debits and credits. A reviewer can **Use QuickBooks**, **Keep Ducat**, adjust a mapping or **Skip**. Keep the category allocation as one balanced choice. Validate any edited allocation again.

| State | Available action |
| --- | --- |
| Same accounting values | **Link only** saves provenance with no journal change. An identical active link is already current. |
| `needs_review` | Preview the first posting. A row left in review stays there. |
| `proposed` | Compare the outstanding proposal too. Require explicit approval to supersede it and show any other affected records. Block a proposal that affects unreviewed transactions. |
| `posted`, one bank transaction, eligible journal | Show the reversal and replacement. Require an individual decision for a previous human posting or a changed local field. Bulk actions apply only to selected, unambiguous, eligible rows. |
| `pending` or `excluded` | Wait for settlement or use the existing exclusion workflow separately. Re-scan afterward. |
| Closed dates, signed statement, active amortization, existing multi-transaction entry, forward-dated correction or lossy translation | Explain the specific lock or unsupported fields. Offer the relevant period, statement, schedule or journal to inspect. Do not reopen, move dates, detach another bank line or cancel a schedule from this flow. |

**Keep Ducat** records a linked, intentional difference for the reviewed field values. **Skip** records a decision for this run only and creates no new link. A partial approval never applies hidden, newly discovered or subsequently remapped rows.

## Apply, verify and undo

**Freeze the preview.** Store the chosen action and field set, source and dependency versions, current transaction and journal hashes, proposal versions, mappings, policy checks, expected entries and totals. Bind the confirmation to a server-generated revision and the exact selected group IDs. Discard stale confirmations. The client sends choices and opaque IDs. Rebuild financial inputs from server data.

**Apply each independent group atomically.** A group is one ordinary bank match or all members of a supported linked operation. Refresh QuickBooks source versions immediately before applying, outside database locks. For a file, recheck the immutable snapshot. If the source is unavailable, pause. Record the last verified time, since an external edit can still arrive after the check.

1. Recheck the approving user’s membership, role, connection and permissions. Lock the group, affected bank records in stable ID order, original entries, account mappings and relevant period or sign-off state. Coordinate the same locks with concurrent close, sign-off and correction paths.
2. Rebuild the preview under those locks. Recheck eligibility, balances, existing links and uniqueness. If a feed sync, a human or another run changed a dependency, mark the group **Needs new review** without posting.
3. Post through Ducat’s existing accounting primitives. Write the active link, prior and resulting values, old, reversal and new entry IDs, affected proposals, approval identity, audit record and event in that same transaction. An idempotency key per approved revision, group and operation makes a retry return the prior receipt.
4. Checkpoint committed groups. Retry transient failures only. Cancellation stops the next group. A partial run lists exactly what posted, what failed and what remains. Resume only uncommitted groups after revalidation. Never report the whole batch as rolled back after a partial commit.

**Prove the result.** Re-read the affected journals and compare actual versus approved deltas. Show each mapped account’s opening balance, activity, ending balance, pending review amount and remaining difference. Count unique matched, unmatched, protected and unsupported movements on each side with signed totals and drill-downs. Separate timing differences, missing coverage, mapping differences, intentionally kept values and unexplained residuals. Compare the same reporting basis and dates before showing a tie-out. Recheck total debits against credits and show category and profit changes. A balanced trial balance alone cannot prove the category was correct.

**Preview undo** uses the committed receipt. Recheck permissions, period, links, statement dates, schedules and every resulting version. A later change blocks that group with a link to the intervening change. For an unchanged first posting, reverse it and return the bank transaction to review. For a correction, reverse the replacement and re-post the prior lines as a fresh entry. Never reverse a reversal. Retire new links or restore their previous version, including prior keep decisions. Do not reactivate stale proposals, remove shared contacts or erase audit records. Give undo its own idempotent confirmation and receipt.

## Repeat imports and changes upstream

Keep both the reviewed QuickBooks values and the resulting Ducat values as the baseline for each link. Compare fields independently on the next scan.

| Since the last approval | Next preview |
| --- | --- |
| Neither side changed | Already current, including intentional differences. Zero posting work. |
| QuickBooks changed | Propose only the changed mapped fields and keep unrelated local edits. |
| Ducat changed | Preserve local edits. Show the difference and offer a fresh decision. |
| Both changed | Converged values need no posting. Conflicting values need a choice. Treat an allocation as a unit. |
| Source voided, deleted, moved, changed amount or direction, or disappeared from an export | Flag the link and show the original values. Require investigation. Never assume a settled bank line went away. |
| Mapping changed | Preview the affected past and current links explicitly. Changing a mapping alone does not rewrite history. |

Start with manual **Check for changes**. Later, a scheduled read may prepare a review queue. For supported entities, checkpoint a successful scan with an overlap and deduplicate by identity and version. [Intuit change data capture](https://static.developer.intuit.com/output_html/qbo/docs/learn/explore-the-quickbooks-online-api/change-data-capture.html) covers the last 30 days and caps responses at 1,000 objects. Fall back to a full comparison on stale or capped windows, gaps and unsupported types. Re-read known linked IDs for moves and deletions. A failed scan never advances the checkpoint.

## Implementation map for this repo

The current [CSV importer](../packages/core/src/connections.ts) creates a CSV source account, calls `ingestTransactions` and runs categorization. Sending the QuickBooks export there could duplicate bank activity. Give both QuickBooks inputs a dedicated staging and comparison service. Keep them out of the scheduled bank sync.

### Storage to add

Use [registered migrations](../packages/core/src/migrations/index.ts). Scope every record and relationship by `company_id`, including composite foreign keys where needed. Include these tables and temporary files in company deletion. Keep credentials, raw financial data and account details out of logs, job payloads and analytics.

| Proposed table | Key data and invariants |
| --- | --- |
| `quickbooks_connections` | Company, environment, realm, status, encrypted credentials, last complete checkpoint. One active connection per company and realm in each environment. Use `encryptCredentials` and register the column in [key rotation](../packages/core/src/encryption.ts). |
| `quickbooks_mappings` | Source namespace, object kind, external ID, local ID, confirmed by, version and effective time. Preserve referenced revisions. A file source gets its own confirmed namespace. |
| `quickbooks_runs` and `quickbooks_pages` | Actor, source, scope, import mode, file hash, page coverage, checksums, report totals, scan cutoff, revision, state, cancellation and errors. Store minimal immutable source snapshots with expiry. |
| `quickbooks_items` and `quickbooks_decisions` | Movement key, group, dependencies, source and local hashes, candidates and reasons, decision per field, selected target, preview and approval revision. Record unmapped and excluded items too. |
| `quickbooks_links` | Current pairing and baselines. Enforce a unique active link per company and source leg, and a unique active link per `(company_id, source_transaction_id)` across API and file inputs. Once confirmed, a file match can gain an API identity without re-posting. |
| `quickbooks_outcomes` | Append-only group receipts for apply and undo. Unique on company, run, approval revision, operation and group. Keep enough before and after data to reconstruct the decision after source expiry. |

### Server and client boundaries

- Add import endpoints to [company routes](../server/src/routes.ts) under `/api/c/:companyId/quickbooks`. Use `requireSession` and [core checks](../packages/core/src/ctx.ts) including `requireHumanAdmin` and `requirePost` for approval. Resolve the OAuth callback from validated state and recheck the session. Never accept a company or realm supplied by an unverified redirect.
- Provide `POST /connect`, `DELETE /connections/:id`, `POST /uploads`, `POST /runs`, `GET /runs`, `GET /runs/:id` and paginated `GET /runs/:id/items`. Within a run, support versioned mapping and decision edits, preview, apply, cancel, resume, export, undo preview and undo. Return a conflict and the affected groups for stale revisions. Replaying an accepted approval returns its status.
- Use [jobs](../server/src/jobs.ts) in both Inngest and inline modes. Pass IDs only. Persist checkpoints for recovery, serialize scans per connection and allow at most one applying run per company. Use the approver’s current privileges when executing a frozen selection. A general system actor cannot authorize new work.
- Add public types to [type generation](../scripts/sync-types.mjs) and methods to the [shared client](../packages/shared/src/index.ts). Launch the same resumable import from [Transactions](../web/src/screens/Transactions.tsx) and [Settings](../web/src/screens/Settings.tsx). Show the linked source and effective payee alongside the original description in transaction details and search. Refresh [company state](../web/src/state/company.tsx) for affected transactions, vendors, proposals, ledger, reports and reconciliation after commits.

### Ledger integration

1. Read full entries through [`getEntry`](../packages/core/src/entries.ts). Check all bank rows sharing the journal before any reversal. `reverseEntryIn` detaches every associated bank transaction. Preserve the existing `source_transactions.id`, provider identity and the invariant that only posted rows have an entry ID.
2. Build a transaction-scoped import operation around [`categorizeIn` and `recategorizeIn`](../packages/core/src/transactions.ts). Keep bank provenance. Add explicit validated contact IDs to avoid name-based creation or misclassifying a vendor refund as a customer. Support exact restoration of per-line metadata or block the change. Validate splits using `linesForCategorization`. Supersede affected proposals in the same transaction, as the public `postCategorization` wrapper does. Do not credit a local rule for an import.
3. Use `matchTransferIn` only for verified pairs, previewing the later posting date. Require separate approval for rebooking already posted single-category sides. Keep transfer undo atomic. Keep mixed-direction settlements out of this path until a dedicated balanced operation can represent them.
4. Run [`assertOpenDates`](../packages/core/src/periods.ts) for all affected dates during preview, apply and undo. Check [statement sign-offs](../packages/core/src/reconciliations.ts) directly. Their `changedSince` measure can miss a correction with zero net cash effect. Enforce `assertNotAmortized` too. Forward corrections stay in their separate workflow.
5. Use [audit and events](../packages/core/src/audit.ts) alongside ledger writes. Exclude import-derived examples from [history-based categorization and automatic corrections](../packages/core/src/categorizer.ts) by default so one historical decision cannot rewrite unrelated rows. Verify results with [general ledger, trial balance and profit and loss](../packages/core/src/reports.ts). Compare actual entry dates and explain QuickBooks basis differences.

## Delivery order and release checks

1. **Read-only comparison.** Use saved fixtures and an Intuit sandbox for connection, mappings, complete scans and candidate review. Show coverage and differences even when nothing can be applied. Prove no writes to bank rows, journals, proposals or contacts during a scan.
2. **Update existing transactions.** Enable approvals for simple USD purchases, credits, direct deposits and exact same-direction splits. Include history, corrections, conflict detection, retry, comparison and undo from day one. Enable per company after the tests below pass.
3. **Expand coverage.** Add export parsing through the same service, paired transfers and manual change scans. Keep complex settlements in review until each has a tested accounting translation. Scheduled scans can follow. Creating missing transactions or writing back to QuickBooks would require distinct product decisions.

| Acceptance test | Required outcome |
| --- | --- |
| Northwind example, repeat, then undo | Two updates, one unchanged link, three deferred, net income −$240 and no extra bank rows. Repeat posts nothing. Undo restores the earlier allocation and review count without deleting history. |
| Same amount twice, competing documents, month edge, pending to settled | No arbitrary match. One confirmed coffee changes the result to −$258.50. The other charge is untouched. A date across months requires approval. |
| Linked invoice, payment and deposit, or existing processor payout | Exactly one external bank movement appears in coverage. No duplicate income. Unsupported accounting stays deferred. |
| Card purchase and refund, paired transfer, split short by one cent, different currency | Correct sign, both transfer sides or neither, and zero posting for invalid totals or unsupported currency. |
| Closed period, signed statement, schedule, shared journal, proposal, edited receipt or tags | Respect protections. Preserve local metadata or require a new decision. Show which proposal will be superseded. |
| Concurrent human change, two runs, double click, worker failure after commit, interrupted undo | Reject stale approvals, resume from receipts and leave exactly one committed result per group and operation. |
| Invalid OAuth state, changed company, revoked access, missing page, role downgrade, viewer or agent | No cross-company data, no posting and a clear reconnect, retry or permission message. |
| Repeated export, duplicate identical rows, changed source, deleted or voided payment | Preserve multiplicity and prior links. Re-review differences. Never delete bank activity based on source absence. |
