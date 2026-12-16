# Roadmap

> **Status:** Future product direction.
> Items listed here are **not implementation requirements**.
>
> A roadmap item must be promoted into `01-APP-SPEC.md` before it is implemented.
>
> The roadmap describes future product direction and sequencing. Detailed business rules, database changes, UI requirements, security requirements, and acceptance criteria belong in `01-APP-SPEC.md` only when a feature is ready for implementation.

---

## Product Direction

The long-term goal is to evolve the application from a financial tracker into a **financial planning assistant**.

Core flow:

```text
Track
↓
Understand
↓
Plan
↓
Reserve
↓
Spend
↓
Review
↓
Improve
```

The product should help users:

> Know what they have → know what is committed → plan ahead → reserve money → spend safely → review what happened.

---

# Completed

## Phase 13 — Mobile / Offline / UX Hardening — **Completed**

Delivered (see `03-CHANGELOG.md`, Phase 13, and the Phase 14 hardening entry). Remaining limitations and any follow-up polish are recorded there rather than treated as open roadmap scope.

---

# Near-Term

## Phase D — Core product contract implementation

The Phase D0 contract is now part of `01-APP-SPEC.md`. Implementation order:

1. Budget threshold fix (exactly 100% is Exceeded)
2. Dashboard metrics (Total Spent, Budgeted Spent, Monthly Income)
3. Membership foundation (invitations, remove/leave)
4. Co-member visibility and Former-member display
5. Ownership transfer
6. Who Paid / Received by
7. Transaction search and filters
8. Account deletion
9. Data export
10. Privacy Policy and Terms of Service pages

These items live in the specification, not here; this entry only tracks sequencing.

---

# Deferred from the Core Contract

Explicitly moved out of `01-APP-SPEC.md` (Phase D0). They are ideas to keep, not requirements. Each needs design and promotion into the spec before implementation.

## Split Mode

Promoted into the spec (sections 5 and 9.6): an owner-set Split mode, expense splits (equal, exact amount, percentage) stored in minor units, net balances with suggested payments, and settlements recorded without moving account money. Also promoted (sections 13.1 and 16): a *Whose share* view of Spending by member, and split notifications (owe / owed, settlements recorded by others, 30-day reminders), and (section 9.3) a split template on recurring expense rules that confirming pre-fills, and what is open between two members (pairwise, net of their settlements) in the Balances view, and the *Split* section (default *Split equally*) in wishlist purchases, fund spending, voice add and installment purchases with their fee (sections 9.4, 9.5, 12.3), and split incomes (the receiver owes the others their shares, with *Whose share* in Income by member) and a *Split* section for the fee of a converted installment expense (sections 9.5, 9.6, 13.1), and (section 13.1) a *My share* view of Income vs spending and the category reports by stored split shares, with *My share* of Net Worth adding the user's split balance, and (section 9.6) a settlement optionally recorded together with a transfer between two accounts of the same wallet, in one server call, deleted together, and (section 9.6) that transfer recorded in another wallet of the recorder, or an already recorded transfer linked instead. Possible follow-ups, not requirements: a transfer amount different from the settlement, linking a transfer to a settlement already recorded, and offline settlements.

## Transfer to Another Wallet

Promoted into the spec (section 10.1): a transfer recorded online from the transfer form between an account of one wallet and an account of another active wallet the recorder belongs to, stored as two linked rows (one per wallet), editable (amount, date, note) and deletable only by its recorder while a member of both wallets, with MW025 for direct edits. Possible follow-ups, not requirements: recurring transfers between wallets, income plans that transfer, moving an account from one wallet to another, offline recording, and editing the accounts or wallets of a recorded pair.

## Wallet Archive

Promoted into the spec (section 5, "Wallet archive") and built (see `03-CHANGELOG.md`). Possible follow-ups, not requirements: a realtime push of the archived state to members whose app is open (today they see it on the next load), and a per-user "hide from my list" that is separate from the wallet-wide archive.

## Budget Rollover

Optional carry-over of unspent (or overspent) budget into the next month.

Promoted into the spec (section 12.1) and built (see `03-CHANGELOG.md`). Possible follow-ups, not requirements: a "copy last month's budgets" action, moving leftover to a different category explicitly, and showing the not-carried note on the Dashboard as well.

## Net Worth

Promoted into the spec (section 8.1, Reports section 13.1) and built (see `03-CHANGELOG.md`): Total Balance (assets), Owed and Net Worth per wallet, and a month-end Net Worth report across selected wallets. Possible follow-ups, not requirements: a member's share of a shared wallet, dated opening balances so accounts don't count before they existed, and assets outside accounts (property, investments).

## Offline Writes for Non-Transaction Data

Monthly budgets were promoted into the spec (section 14): they can be set, changed and removed offline. Reserve and release entries of reserved funds were promoted too (section 14): they are queued and replayed like budgets. What remains here: offline creation and edits for wallets, accounts, categories and membership (and other non-transaction data such as events, creating, editing and deleting funds and their schedules and skips, plans and allocations, rules, wishlist items and settlements).

## Notifications

The in-app notification centre was promoted into the spec (section 16): bills and dues, budget thresholds, wishlist events and co-member activity. Also promoted (section 16): device alerts shown by the running app while it is in the background, with an on/off and per-group setting on Profile, and the log reminder and card due reminder on this device (section 16, Reminders). **Next:** Web Push, so reminders arrive while the app is closed (needs specifying in section 16 first). Possible follow-ups, not requirements: Web Push and email reminders while the app is closed (see Push Notifications below; push needs VAPID keys, an Edge Function sender and a scheduled job, email needs a custom domain), per-group or per-wallet muting in the centre itself, read state shared across devices, and notifications for edits or deletions by others.

## Custom Categories

Income categories (spec section 11.1) and archived categories with an optional colour (section 11.2) were promoted into the spec. What remains here: members creating or proposing categories, category icons, and income subcategories.

## Recurring and Planned Purchases

Recurring transactions were promoted into the spec (section 9.3) and built (see `03-CHANGELOG.md`). Planned purchases became the Wishlist (spec section 9.4). Possible recurring follow-ups, not requirements: reminders by push or email (with Notifications), variable-amount rules (for example "last month's amount"), daily schedules, and showing a recurring commitment in Reports (the Forecast already adds recurring income and spending, spec 13.1 report 18).

## Custom Domain, SMTP and Production Google Sign-in

Register a domain, move Auth URLs, configure custom SMTP (SPF/DKIM/DMARC), then enable email delivery to arbitrary users and Google sign-in. See the free-tier production strategy in `03-CHANGELOG.md`.

## Reserved Funds, Events

Both promoted into the spec: Events (section 12.2) and Reserved funds with the *Available to spend* figure (section 12.3). The Wishlist was promoted into the spec (section 9.4). Remaining ideas are listed under Planning Features below.

---

# Planning Features

## Wishlist

Allow users to record things they want to purchase and intentionally wait before deciding to buy.

Concept:

```text
Want Something
↓
Wait
↓
Still Want It?
↓
Review
↓
Will Buy?
↓
Plan Funding
↓
Fund Gradually
↓
Buy
```

The feature should discourage impulsive purchases and unnecessary debt.

Promoted into the spec (section 9.4): waiting period, Keep or Drop, funding by real linked transfers, mark bought as a linked expense, and work-time conversion from a private income declaration. Also promoted (section 9.4): *Ask me later* on *Still want it?* (tomorrow, 7 or 30 days) and a read-only Dashboard *Wishlist* card for the selected wallet's open items. Also promoted (section 9.4): Keep, Drop, Ask me later, Add funds and Mark bought on the Dashboard card, one product link per item and a manually logged price history. Possible follow-ups, not requirements: reminders outside the app (Web Push, email, with Notifications), item photos (need private file storage, with receipt uploads), price alerts or prices read from the link, and counting funded money as Reserved once Reserved Funds exist.

---

## Purchase Budget / Reserved Funds

Introduce a planning layer for purchases that users have decided they want to make.

A Purchase Budget should allow users to:

* Define a target amount
* Track funding progress
* Reserve money toward the purchase
* See remaining funding requirements
* Contribute gradually
* Avoid silently consuming existing budgets

Purchase Budgets should eventually share the broader **Reserved Funds** concept with Events and other financial goals.

Promoted into the spec (section 12.3) as reserved funds: an earmark on one asset account, reserve and release entries, an optional link to a wishlist item or an event, spending through linked expenses, and *Available to spend* on the Dashboard. Notifications for funds and scheduled reserving (reminder, then confirm) were promoted into the same section, and a Reserved funds report (reserved, released, spent from funds and Available to spend per month) into section 13.1. Possible follow-ups, not requirements: automatic reserving without a confirmation, more schedule frequencies or several schedules per fund, a fund spread over several accounts, counting Wishlist funding transfers as reserved, and allocating income to funds (Income budgeting plans).

---

## Events / Event Planning

Events with a date range, a total and per-category budget, computed linking by date (no overlap per wallet) and a summary were promoted into the spec (section 12.2), followed by chosen accounts or categories, adding and excluding single expenses (owner, or members the owner allows), repeating events with a manual *Create next*, comparison with normal spending and the previous event, event notifications, an *Event* choice in the transaction form (queued offline with its transaction), a *Compare events* page with CSVs, and an Events report in Reports listing several wallets' events side by side. What follows here remains future work: automatic next events, overlapping events with different covers, offline adjustments from the event page, a by-category comparison across wallets, and comparing payers across events.

Treat events as **future financial commitments**, not merely calendar reminders.

Examples:

* Christmas
* Birthdays
* Anniversaries
* Trips
* Vacations
* Weddings
* School enrollment
* Insurance
* Vehicle registration

Users should be able to plan the financial requirements of an event ahead of time.

Recurring events should eventually be supported.

---

## Active Events

Allow an upcoming event to become active.

When an Event is active, new transactions may automatically associate with that Event by default.

Initially, the product should prefer:

> One active Event per wallet.

Users should still be able to manually remove or change the Event association for individual transactions.

---

## Event Reporting

After an event is completed, provide a financial report showing what actually happened.

Potential reporting dimensions:

* Planned vs actual spending
* Category
* Account
* Member
* Day
* Transaction
* Who paid
* Remaining funds

The goal is to allow users to learn from previous events and improve future planning.

---

# Income Planning

Advisory income plans were promoted into the spec (section 12.4): reusable wallet plans with percentage or fixed lines to categories, reserved funds or other labels, starters (50/30/20, Pay yourself first, Zero-based), one allocation per income, a monthly planned-vs-actual view, and an Income plans report over a period in Reports (section 13.1). Applying a plan moves no money and writes no budget; a person may tick and confirm *Reserve now* on fund lines to write reserve entries in the same step, and an income recurring rule can carry a plan that is applied automatically (advisory only) to each confirmed occurrence (sections 9.3, 12.4). What follows here remains future work: plans that budget or transfer when applied, scaling fixed amounts by pay frequency and irregular-income support, wishlist/event/debt destinations, and adaptive suggestions.

## Income Budgeting Plans

Allow users to turn incoming income into an intentional financial plan.

Instead of simply recording:

```text
Income = ₱30,000
```

the user can choose how that income should be allocated.

Potential built-in approaches include:

* 50/30/20 Rule
* Zero-Based Budget
* Pay Yourself First
* Other researched budgeting approaches
* Custom Budget Plan

The exact set of built-in plans should be determined during feature design and validation.

---

## Reusable Budgeting Plans

Users should be able to create and save reusable named plans.

Examples:

```text
Normal Salary
Tight Month
Bonus
Christmas
Freelance Income
```

A saved plan can be reused for future income events.

The goal is to allow users to establish their preferred financial system once and reuse it instead of rebuilding their allocation every month.

---

## Income Frequency Support

Income planning should eventually support different income patterns, including:

* Monthly
* Twice a month
* Weekly
* Bi-weekly
* Irregular income

The same plan may eventually be applied differently depending on the user's income frequency.

---

## Income Allocation

When a budgeting plan is applied to income, the system should calculate a proposed allocation before the user confirms it.

Potential destinations include:

* Existing category budgets
* Savings
* Reserved Funds
* Wishlist / Purchase Goals
* Events
* Debt obligations
* Other user-defined financial priorities

Important principle:

> **Planning an allocation does not automatically mean physically moving money between accounts.**

Actual account-to-account transfers should remain explicit and user-controlled.

---

## Custom Income Plans

Users should eventually be able to define their own allocation rules.

Example:

```text
Essentials          45%
Lifestyle            15%
Emergency Fund       10%
Investments          10%
Christmas Fund        5%
Travel                5%
Debt Payment         10%
```

The system should validate the allocation and clearly warn when planned allocations exceed available income.

---

## Adaptive Income Planning

A future version may recommend allocations based on the user's actual financial situation rather than blindly applying a percentage rule.

Potential factors:

* Essential expenses
* Debt obligations
* Existing budget commitments
* Savings goals
* Reserved Funds
* Upcoming Events
* Available spending capacity

The system should remain advisory rather than becoming a hard restriction on spending.

---

# Future Financial Management

## Credit Card Management

The first slice was promoted into the spec (section 7.1) and built (see `03-CHANGELOG.md`): Owed display, optional credit limit with status, optional due day, Payment label, and Dashboard alerts. Statements, minimum payment and confirmed interest charges were promoted into the spec (section 7.2). What remains here: average-daily-balance or per-purchase interest, fees, statement import, a due date changed for one statement, and due reminders by push or email (statement-based due reminders in the app are built, section 16).

---

## Installments

Promoted into the spec (section 9.5): card installments with an optional flat fee and loan schedules, confirmed as Payment transfers from Upcoming & due. Amortized loan schedules with an interest rate are built too (section 9.5). Possible follow-ups, not requirements: interest on card installments, other frequencies, editing a schedule in place, variable payments, (remaining installments are used in *Can I afford this?*, spec 13.1 report 20).

---

## Debt / Loan Management

Loans now show what is owed, an optional due day and count in Owed and Net Worth (spec sections 7.1, 8.1). Fixed monthly loan schedules, optionally amortized with an interest rate, are built (spec section 9.5). Add-on (flat) interest, extra and early payments and terms up to 360 months are promoted into the spec (section 9.5, Loan follow-ups). Shortening the term after an extra payment (a choice per extra payment) and the undo-payoff safety rule are promoted too (section 9.5, Loan safety and shortening the term). Loan payments, card balances and card installment payments are used in *Can I afford this?* (spec 13.1, report 20). What remains here: variable rates.

---

## Dark Mode

Promoted into the spec (section 4.1): light and dark schemes with a per-device System / Light / Dark choice on Profile. Possible follow-ups, not requirements: keeping the choice in the account across devices, a high-contrast scheme and a scheduled switch.

---

## Push Notifications

Future notifications for relevant financial events, reminders, commitments, and planning activities.

---

## Receipt Uploads

Allow users to attach receipts or supporting documents to financial records.

A first slice, **receipts on saved transactions** (photos or PDFs, private storage, limits, clean-up on delete), was promoted into the spec (section 9.7). Also promoted (section 9.7): attaching receipts while adding a transaction (uploaded once the server has it), receipts in the data export (details in the JSON, files in a ZIP) and keeping receipts picked for a queued transaction on the device until it syncs (section 9.7.2). Still open here, and not requirements: receipts on wishlist items or events, and reading amounts from a receipt.

---

## Advanced Reports

Expand reporting beyond the current dashboard and event reporting.

Potential areas include:

* Spending trends
* Historical comparisons
* Category analysis
* Account analysis
* Income vs spending
* Budget performance

A first slice, **Basic reports** (income vs spending, spending and income by category, and budget performance over six months), was promoted into the spec (section 13.1) and built (see `03-CHANGELOG.md`). The follow-ups **Advanced reports** (6 / 12 months and Year periods, same month last year, spending and income by member, account analysis) are now in spec section 13.1 and built. Report CSV export, custom month ranges, an equal *My share* of the Net Worth report and a live-update Refresh banner were promoted into the same section. A *My share* view of Income vs spending and the category reports by stored split shares, and the split balance in *My share* of Net Worth, were promoted into the same section. A three-month Forecast from history and *My part* of Budget performance were promoted into the same section, and the Forecast now also adds recurring rules, loan interest, installment and loan payments and income plans, with a 3 / 6 / 12-month horizon, an opt-in budget view, advisory reserved-funds lines and a per-category table, and a *My share* of the Forecast (stored split shares in Split wallets, equal shares in Shared Log wallets) that Can I afford this? also uses. Still open here, and not requirements: a forecast past 12 months or of income by category, budgets in My share of the forecast, ownership-percentage shares and shares in Account analysis.

---

## Advanced Financial Insights

Provide higher-level financial guidance based on the user's financial history and plans.

Potential future capabilities include:

* Financial safety indicators
* Spending pattern analysis
* Affordability guidance
* Forecasting
* Upcoming commitment awareness
* Planning recommendations

These insights should remain advisory and should not prevent users from making legitimate financial decisions.

A first slice of **affordability guidance**, *Can I afford this?* (an amount checked against spendable money minus reserved funds, card balances and the Forecast's commitments, with a safety buffer, opened from Reports or a wishlist item), was promoted into the spec (section 13.1, report 20), with a Dashboard entry point, one-account checks, card minimum payments and a My share answer. Still open here: financial safety indicators, spending pattern analysis and planning recommendations.

---

# Product Principles for Future Features

Future features should continue to follow these principles:

### 1. Planning before spending

The application should encourage users to plan for known obligations before spending available money elsewhere.

### 2. Reserved money is intentional

Money reserved for a future purpose should be treated differently from money that is genuinely available to spend.

### 3. Don't silently move money

Planning and allocation should not automatically cause physical account transfers unless the user explicitly requests the transfer.

### 4. Don't silently cannibalize existing plans

New goals, purchases, or events should not automatically consume existing budgets or reserved funds without the user's knowledge.

### 5. Guide, don't shame

Financial recommendations should be advisory and supportive rather than punitive.

### 6. Avoid unnecessary debt

The product should encourage users to delay or plan for purchases rather than turning wants into debt simply because the user wants them immediately.

### 7. Preserve the financial engine

Future UI and planning features must build on the existing financial domain model rather than introducing competing balance, budget, or transaction calculations.

### 8. Security remains server-side

Future features must preserve the existing authorization model, RLS protections, secure mutation architecture, and wallet isolation.

---

# Implementation Rule

A roadmap feature must **not** be implemented solely because it appears in this document.

Before implementation:

```text
Roadmap
↓
Feature research / design
↓
Business rules defined
↓
Promoted to 01-APP-SPEC.md
↓
Implementation
↓
Testing
↓
Verification
↓
03-CHANGELOG.md
```

This roadmap is therefore a **product direction document**, not an implementation specification.
