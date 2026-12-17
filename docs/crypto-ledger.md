# Crypto ledger: Awaken transfers, cost basis and ledger mapping in Ducat

Status: built in stealth-projects/awaken#5496 and stealth-projects/florin#15.

Decisions made when building it:
- A fully mapped transaction posts on its own; one with an unmapped account waits as "needs mapping".
- Realized gains have their own account (7300); 7310 is only the fair-value revaluation.
- Recalculation is found by comparing **ledger versions**, not timestamps: Awaken deletes and rewrites a
  transaction's entries when it recalculates, so each transaction carries a hash of what it books (its lines'
  accounts, wallets, assets, amounts and values, not their ids). Once a day Ducat sends the versions it booked to
  `POST /ledger_sync`, 200 to a call; Awaken answers each batch with the transactions that changed, whole, and the
  keys it no longer has.
- **Paging and re-imports:** Awaken pages transactions by when they happened (`created_at`, on its existing
  `(client_id, created_at)` index; `added_at` has no index). A re-import or a new account's history can add
  transactions with earlier dates, behind Ducat's cursor, so the daily check is two-way: Ducat reads Awaken's whole
  list of keys and versions (`GET /ledger_versions`, 5,000 a page) and compares it with what it holds. Keys it lacks on
  its own chains are new and are read with their rows, and a different version is rebooked. A key missing from
  the list may only have moved while the pages were read, so Ducat asks `POST /ledger_sync` about it and reverses it
  only when Awaken confirms it is gone. Spam is kept, excluded and without rows, so it is not read again every day.
- **Sync ledger** (a wallet's menu on the web and the phone, `POST /connections/:id/ledger-sync`, MCP
  `sync_crypto_ledger`) sends every key with no version, so every transaction comes back, 200 to a call. What moved
  and Awaken's lines are stored again even at the same version, Awaken is asked to read the wallets again, and only
  what changed is reversed and booked again.

## What Awaken sends today, and what is missing

| | Today (#5496) | Missing |
|---|---|---|
| Transaction | id, stable key, hash, chain, time, label, title, spam, hidden, `valued` | Awaken's ledger entries themselves |
| Transfer | direction, from/to Awaken account, asset, amount, value, proceeds, **basis, gain, income** | the counterparty address for a transfer to someone outside the user |
| Fee | payer account, asset, amount, value | the ledger account it was booked to |
| Holdings | amount, price, value per token per wallet | **cost basis** (we pass `assetBasisByGroupKey: {}`) |
| Chart | nothing | Awaken's ledger accounts, for mapping |

So cost basis and gain come through per transfer, but the ledger impact does not. That is Awaken's balanced
debits and credits for the transaction, each against one of its ledger accounts (classification, type, subtype).
Ducat today keeps one net-dollar row per wallet per transaction and throws the rest away.

## Part 1: Awaken (a follow-up to #5496, also behind Full API)

1. **`entries[]` on each transaction** in `GET /users/{ref}/transactions`. This comes from the
   `LedgerEntryService.findForTransactionLookup` result the endpoint already loads.
   ```
   { id, direction: 'debit' | 'credit', accountId /* wallet */, ledgerAccountId,
     asset, amount, fiatAmountCents, transferId /* relatedTransferId */, feeId /* relatedFeeId */,
     lots: [{ fromEntryId, fromTransactionId, fiatAmountUsedCents, cryptoAmountUsed }] /* LedgerEntryLink: the basis consumed */ }
   ```
   These lines balance per transaction. They are the ledger impact Ducat maps.
2. **`GET /users/{ref}/ledger_accounts`** returns Awaken's chart for the user: `{ id, name, slug, classification, type,
   subType, path, parentId, isArchived }`. Ducat maps from this list.
3. **Cost basis on holdings.** Fill `assetBasisByGroupKey` from `BasisService.getBasisMappingForAssets`, as the
   portfolio snapshot report already does. Then each holding gains `costBasisCents` and `unrealizedGainCents`.
4. **`counterparty` on transfers** gives the other address, or the exchange's name, when the other side is not the user's own account.
5. **`ledgerVersion` on each transaction** is a hash of its entries. It changes when Awaken recalculates, for
   example when an earlier lot changes the basis. Ducat uses it to know a transaction it already holds needs rebooking.
   `GET /transactions?changedSince=<time>` returns those. The cursor only moves forward over new
   transactions, so recalculated old ones would otherwise be missed.

## Part 2: Ducat storage

Three new tables, alongside `source_transactions` (which stays as the feed: search, review queue, receipts).

```
crypto_transactions
  id, company_id, connection_id,
  awaken_key text            -- provider:idempotency, unique (company_id, awaken_key)
  chain, tx_hash, occurred_at, label, title,
  ledger_version text        -- Awaken's hash of its entries; a new one means rebook
  entry_id uuid null         -- the Ducat journal entry posted for it
  status: 'needs_mapping' | 'ready' | 'posted' | 'excluded'
  raw jsonb

crypto_transfers                      -- what moved: shown on the transaction
  id, crypto_transaction_id, awaken_id unique,
  kind: 'transfer' | 'fee'
  direction: 'in' | 'out' | 'internal'
  from_source_account_id null, to_source_account_id null   -- our wallets, when ours
  counterparty text null                                    -- an address or exchange otherwise
  asset_symbol, asset_id, token_address, amount numeric,
  value_cents, basis_cents, proceeds_cents, gain_cents, income_cents

crypto_ledger_lines                   -- Awaken's ledger impact, as Awaken booked it
  id, crypto_transaction_id, awaken_entry_id,
  awaken_ledger_account_id → crypto_awaken_accounts
  debit_cents, credit_cents, asset_symbol, amount,
  crypto_transfer_id null, wallet_source_account_id null

crypto_awaken_accounts                -- Awaken's chart for this company, and where each goes in Ducat
  id, company_id, awaken_id unique, name, slug, classification, type, sub_type, path
  ducat_account_id null      -- the mapping; null = not mapped yet
  mapped_by: 'default' | 'person' | 'rule'
```

`source_transactions` gains `crypto_transaction_id`, so a feed row opens its transfers and ledger lines.

## Part 3: Mapping Awaken's chart to Ducat's

Each Awaken ledger account maps to one Ducat account. Defaults come from subtype, and a person can change any of them.

| Awaken | Ducat |
|---|---|
| `coin_asset`, `nft_asset`, `liquidity_pool_asset`, `vault_asset` on a wallet | that wallet's own account under 1400 Digital Assets (by `wallet_source_account_id`) |
| `cash_assets` (fiat at an exchange) | the matching bank or exchange account, else 1410 Crypto Clearing |
| transfer, gas, swapping, bridging, approval, protocol, failed-txn fees | 6820 Blockchain Network Fees |
| staking, rewards, airdrops, mining, interest income | 7200 Crypto Income |
| realized gain or loss | 7300 Realized Gain (Loss) on Digital Assets (new) |
| contributions / distributions, peer-to-peer | 1410 Crypto Clearing; the transfer matcher pairs it with the bank side, else it goes to review |
| `scams_or_fraud`, `impermanent_loss`, liquidation | 8100 Other Expense |
| anything else | unmapped: the transaction waits in review as "needs mapping" |

Account rules let a person say "this Awaken account → that Ducat account", the same way merchant rules work, and the
rule re-books every transaction waiting on it. A person maps an account once, not once per transaction.

## Part 4: Booking

- **One journal entry per Awaken transaction.** It is built by translating `crypto_ledger_lines` through the mapping,
  with idempotency key `awaken:<awaken_key>:<ledger_version>`. It balances because Awaken's lines balance.
  Wallet-to-wallet moves become 14xx → 14xx with no P&L. A sale books proceeds, basis out of the wallet and realized
  gain to 7300, exactly as Awaken calculated.
- **Recalculation:** a new `ledger_version` reverses the old entry and posts the new one. Ducat never edits a posted
  entry. Closed periods are respected: a change inside a closed month waits in review rather than posting.
- **Proposals, not auto-posting**, at first. A fully mapped transaction posts automatically like a confident
  categorization. One with any unmapped line becomes a proposal or review item listing what needs mapping.
- **Fair value (ASU 2023-08):** Awaken books at cost. `propose_crypto_revaluation` (from #15) stays, and moves each
  wallet from cost to what it holds, against 7310 Unrealized Gain (Loss). With holdings' `costBasisCents`, Ducat can show
  unrealized gain per token without asking Awaken again.
- The net-dollar feed row from #15 stays for display and search, marked `ownTransfer`/`excluded_from_posting` once
  the transaction is booked from lines, so nothing is counted twice.

## Part 5: What people see

- **Transaction drawer (web and phone):** a "Transfers" block lists each movement: token logo, amount, from → to
  (our wallet name, or the counterparty's short address), value, basis and gain. Below it, a "Ledger impact" table
  shows each line as Awaken account → Ducat account (a picker), with debit and credit. Changing a picker offers
  "Always map this Awaken account here", which makes an account rule.
- **Settings → Crypto → Account mapping:** Awaken's chart beside a Ducat account picker. Unmapped accounts show first,
  each with how many transactions wait on it.
- **Review queue:** a "Needs mapping" group, one row per unmapped Awaken account, rather than one per transaction.
- **Accounts page:** a wallet's holdings gain cost basis and unrealized gain columns.
- **MCP tools:** `list_crypto_transfers`, `get_crypto_ledger` (one transaction's lines and mapping), `map_awaken_account`.

## Order of work

1. Awaken: entries, ledger accounts, holdings basis, `ledgerVersion` and `changedSince` (one PR, behind Full API).
2. Ducat: tables and import of transfers, lines and Awaken's chart on each sync (nothing posts differently yet).
3. Ducat: mapping defaults, account rules and the mapping screen.
4. Ducat: booking from lines, rebooking on recalculation, and retiring net-dollar posting for wallets.
5. Ducat: transfers and ledger impact in the transaction drawer (web and phone), and the MCP tools.

## Open questions

- Should a fully mapped transaction post on its own, or always wait for approval the first month?
- Realized gain in its own account (7300), as above, or folded into 7310 with the revaluation?
- For an exchange account Awaken reads that is also connected directly (Coinbase), which side is the source of truth?
  Proposal: Awaken, and the direct connection stays balances only.
