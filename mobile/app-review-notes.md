# App Review reply: Ducat (tax.ducat.app)

Paste the reply below into App Store Connect, and the same text into App Review Information → Notes.
Fill in everything in [BRACKETS] first. The checklist at the end lists what must be true before you send it.

---

## Reply

Plain text, under App Store Connect's 4,000-character limit for Notes. Paste everything between the lines.

---

1. SCREEN RECORDING
Attached: recorded on [iPhone model], iOS [version]. It starts at launch and shows sign-up, sign-in, the main screens, categorizing a transaction, approving a proposed change, sign-out, and deleting the account in Settings. There is no content shared between unrelated users, so no report or block controls, and nothing to buy (see 7).

2. PURPOSE AND AUDIENCE
Ducat is bookkeeping software for small businesses and their accountants. It keeps a company's books (a double-entry ledger) up to date from its bank, card and payment accounts. Small companies spend hours a month sorting transactions or pay a bookkeeper, and their books fall behind. Ducat categorizes most transactions automatically (the company's rules, its history, and an AI model) and leaves the rest for a person. Nothing an AI suggests reaches the books until a person approves it.
The iPhone app is the owner's view on the go: cash and this month's money in and out, transactions waiting for a category, changes waiting for approval, account balances, and all transactions. Banks are connected on the web. A company's data is private to it and the people it invites.

3. SETUP AND ACCESS
Email: [REVIEW ACCOUNT EMAIL]
Password: [REVIEW ACCOUNT PASSWORD]
The account has a sample company with several months of transactions; no bank connection is needed.
- Tap Continue. Ducat's sign-in page opens in a browser sheet. Sign in with the details above. (Create an account, Sign in with Apple and Google are also offered there.)
- Home: cash, this month, and what needs review.
- Review: tap a transaction, then Accept suggestion or pick a category. The second list holds AI-proposed changes to approve or reject.
- Transactions: search and filter everything. Accounts: balances.
- Settings: switch company, sign out, or Delete account (then confirm). Deleting removes the account and every company only it owns. Please expect to recreate the review account after testing this.

4. EXTERNAL SERVICES
- Bank and payment data, read only: Plaid, Mercury, Brex, Ramp, Stripe, Meow. Ducat never moves money.
- Crypto wallet balances from public addresses: Etherscan, Solscan, CoinGecko.
- AI for categorizing and answering questions: Anthropic Claude via OpenRouter; a company may use its own Anthropic, OpenAI or OpenRouter key.
- Merchant lookup: Exa. Email: Resend.
- Sign-in: Sign in with Apple, Google, email and password, passkeys.
- Optional texting with Ducat: iMessage via Photon, Telegram.
- Hosting: Render, PlanetScale, Cloudflare R2 (encrypted files), Inngest.

5. REGIONS
The app works the same in every region. Plaid bank connections cover U.S. institutions; any company can import transactions by CSV on the web.

6. REGULATION
Ducat is bookkeeping software. It is not a bank, lender, payment processor, money transmitter, broker or tax preparer. It does not hold or move money, file taxes, or give financial or tax advice. Bank connections are read only, through official APIs, with the user's authorization. No license is required, and the app contains no protected third-party material.

7. IN-APP PURCHASE
None. [CONFIRM: Ducat is free / Ducat is billed outside the app, and the app shows no prices or links to buy.]

---

## Before you send it

1. **Ship build 7.** Account deletion is in this build: Settings → Delete account in the app, and Settings → Profile
   on the web. Deploy the server first (it adds one migration), then upload build 7 and attach it to the
   submission.
2. **Make a review account on production** (api.books.ducat.tax). The demo seed refuses to run in production, so
   create a real account with a sample company and a few months of transactions (a CSV import works), and put its
   email and password in item 3. The reviewer will delete their own account in testing, so be ready to recreate it.
3. **Record the video** on a physical iPhone on the latest iOS (Control Centre → Screen Recording), in this order:
   - launch the app from the home screen (cold start, so the launch screen shows)
   - Continue → Create an account → fill it in → land on Home
   - sign out, then Continue → sign in with the review account
   - Home → Review: open a transaction, accept a suggestion → the proposals list: approve one
   - Transactions: search and filter → open a transaction
   - Accounts
   - Settings → Delete account → confirm → back on the welcome screen
   - (optional) show that signing in with the deleted account now fails
4. Fill in the [BRACKETS] and check item 4 against what production actually has turned on (for example, remove
   Telegram or iMessage if they are not live).
