# Money Tracking PWA
## Application Specification & Build Contract

> **Document:** `01-APP-SPEC.md`  
> **Purpose:** Defines the current application that should be built.  
> **Status:** Living specification  
> **Rule:** The AI agent must treat this document as the current source of truth for implementation.  
> **Companions:** `02-ROADMAP.md` (future scope) and `03-CHANGELOG.md` (implementation history). All three live in the repository root.  
> **Contract:** The Phase D0 product contract is finalized in this document (see `03-CHANGELOG.md`). Items marked **Deferred** are *not* required; see section 25.

---

# 1. Product Vision

Build a modern Progressive Web App (PWA) for **personal and shared financial management**.

The application should help users:

- Track income and expenses
- Manage multiple wallets and accounts
- Manage household/shared finances
- Create and monitor budgets
- Understand what money they have across accounts
- Avoid overspending and unnecessary debt
- Work offline and synchronize when connectivity returns
- Eventually (**Deferred**, section 25) understand what money is *available* after reservations, plan future purchases, and track predictable future financial events

The product should not feel like a traditional accounting system.

It should feel like a **financial decision assistant**.

The core philosophy is:

> **Know what you have → Know what is committed → Plan ahead → Spend safely → Review what happened**

---

# 2. Product Model

The application uses four financial concepts, all implemented. The dashboard shows *Total Balance* (the sum of the asset accounts' actual balances), *Owed* and *Net Worth* (section 8.1), and, once a wallet has reserved funds, *Reserved* and *Available to spend* (section 12.3).

## Actual Balance

Money that actually exists in an account.

Example:

```text
GCash = ₱20,000
```

## Budgeted

Money allocated to normal spending categories.

Example:

```text
Food Budget = ₱5,000
Transportation Budget = ₱3,000
```

## Reserved

Money intentionally protected for a future purpose, held on an account as a reserved fund (section 12.3). It stays in the account.

Examples:

```text
Christmas = ₱8,000 reserved
Laptop Purchase = ₱5,000 reserved
```

## Available

Money that can reasonably be spent without violating the user's financial plan: **Available to spend** = Total Balance − Reserved (section 12.3).

An **income plan** (section 12.4) says how an income should be split between categories, funds and other purposes. It is advisory: it changes none of the four figures above, unless the person explicitly chooses and confirms *Reserve now* for a fund line when applying it, which writes normal reserve entries (Reserved goes up, Available to spend goes down, no money moves).

The UI should make these concepts understandable without requiring accounting knowledge.

---

# 3. Target Users

The application supports:

### Personal users

Users managing their own:

- Cash
- Bank accounts
- E-wallets
- Credit cards
- Loans
- Budgets

Purchase planning and financial goals are **Deferred** (section 25).

### Shared/household users

Users managing finances together through a wallet.

Examples:

- Couples
- Families
- Roommates
- Small groups

---

# 4. Authentication

Support:

- Email/password authentication
- Password recovery (email link; production delivery to arbitrary users needs custom SMTP, see section 17)
- Google authentication (production use is **Deferred** until a custom domain exists, see section 17 and `03-CHANGELOG.md`)
- Display name
- Profile avatar

Users must be able to:

- Export their data (section 17.1)
- Delete their account (section 17.2)

Authentication and authorization must always be enforced server-side.

Never rely exclusively on frontend permission checks.

## 4.1 Appearance (light and dark)

- **Setting.** Profile has an **Appearance** section with three choices: **System** (the default), **Light** and **Dark**. *System* follows the device's light or dark setting and switches with it while the app is open.
- **Per device.** The choice is kept in this browser (local storage), not in the account: it needs no connection, also applies to the sign-in screen, is kept after sign-out, is not exported and another device has its own. No database change.
- **No flash.** The saved choice is applied before the app's first render. When the browser's storage cannot be read, *System* is used.
- **Dark scheme.** One override of the `--c-*` colour tokens; layouts do not change. Dark surfaces are navy-based; the header and desktop sidebar stay Deep Navy. Every text token keeps at least 4.5:1 on the surfaces it sits on, input borders and other UI-component edges at least 3:1, and the category colours (section 11.2), chart series and status colours at least 3:1, so some shades are tuned for dark; stored colour names do not change. Gold stays decorative only and the full-colour logo is unchanged. Native controls (inputs, date pickers, scrollbars) follow the scheme.
- **Unchanged:** receipt files and images converted for upload, exports and CSVs, and the browser's theme colour (the header is navy in both schemes).
- **Not in this slice:** keeping the choice in the account across devices, a high-contrast scheme and a scheduled switch (section 25).

## 4.2 Back button (installed app and browser)

The app has no address routing, so the system Back button (Android, browser) is handled by the app while a user is signed in. Each press does the first of these that applies:

1. **An overlay is open** (a dialog or the notification panel, the invitation screen): the top one closes, exactly as its Close button does; the page beneath is unchanged. While a dialog is not dismissible (saving) Back does nothing. No confirmation is added: an overlay with unsaved input is discarded as its Close button does.
2. **A sub-page is showing** (an opened wallet, an event, a fund, Compare events, Balances, or Budgets, Events, Plans or Reserved opened from the Dashboard): Back does what that page's **← Back** button does. With pages inside pages the innermost goes first. Switching a wallet's sections (Transactions, Accounts, Budgets...) is not a step.
3. **On another main tab:** Back returns to the tab the user was on before (kept in the app, at most 20 steps), or to the Dashboard when there is none, with the same resets as tapping that tab.
4. **On the Dashboard:** a notice *Press back again to exit* shows for about 2 seconds and the app stays.
5. **Back again while the notice shows** leaves the app (an installed app closes; a browser tab goes to its previous page). After the 2 seconds, or after any tap or key press, Back shows the notice again instead.

A refresh starts at the Dashboard as before. Sign-in, password-recovery and the public Privacy and Terms pages keep the browser's default Back. Going back only closes screens as the buttons do; nothing is saved or discarded beyond that, and queued offline changes are untouched.

---

# 5. Wallets

A user can create multiple wallets.

Examples:

```text
Personal
Family
Travel
Household
```

Each wallet has exactly **one currency**.

Default currency:

```text
PHP
```

Wallet ownership:

```text
Owner
Member
```

## Wallet mode

A wallet is in one of two modes, stored as `wallets.mode`:

- **Shared Log** (`shared_log`, the default): transactions remain individual entries; there is no balancing between members. Each income/expense records a payer (section 9.1). The owner and members can both create transactions.
- **Split** (`split`): everything in Shared Log, plus each expense or income can be **split** between members, and the wallet shows who owes whom and lets members **settle up** (section 9.6).

Only the owner changes the mode, online, and not while the wallet is archived. The change is **forward-only**: turning Split on splits no existing expense or income, and turning it off removes no split or settlement (section 9.6).

## Wallet lifecycle

- A wallet is **active** or **archived**. A wallet can be created, renamed, archived, unarchived and **deleted** by its owner. Deleting a wallet permanently deletes its accounts, categories, budgets, transactions and receipts (section 9.7) for all members.

### Wallet archive

Archiving is a reversible, **wallet-wide** read-only state for transactions. It applies to every member, not only to the owner.

- **Who:** the owner only archives and unarchives. Both actions need a connection and are never queued in the offline outbox. The server records the state as `wallets.archived_at` (null means active).
- **Blocked while archived (server-enforced):**
  - creating, editing or deleting transactions, online or replayed from the offline outbox; this includes a **transfer to another wallet** (section 10.1), which is refused while **either** of its two wallets is archived
  - creating invitations and accepting them. Archiving revokes every open invitation in the same server transaction. Unarchiving does not restore them; the owner creates new ones.
- **Still allowed while archived:**
  - viewing everything, for all members
  - data export (17.1)
  - owner management of accounts, categories and budgets, and renaming
  - recording and deleting split settlements (section 9.6), except a settlement **with a transfer**, which is a transaction write and is refused like one (recording one, and deleting one whose transfer is deleted with it, section 9.6); the mode itself cannot be changed while archived
  - managing income plans and allocations (section 12.4)
  - removing a member, leaving, transferring ownership (the new owner may unarchive) and deleting the wallet
  - unarchiving
- **No financial effect:** archiving changes no transaction, balance, budget or dashboard figure. Unarchiving restores transaction writes exactly as before.
- **Archive precondition on this device:** archiving is refused while this device's outbox holds any item for the wallet, in any status. This is the same guard that wallet delete uses. Pending changes are never discarded by archiving.
- **Rejection:** a blocked write fails with a distinct server error. The UI shows *"This wallet is archived. The owner can unarchive it to add or change transactions."*
- **Where archived wallets appear:**
  - the Wallets list, in a collapsed **Archived** section below the active wallets, with an *Archived* badge
  - export and the account-deletion plan, like any other wallet
  - not in the Dashboard wallet selector or the voice-add wallet picker
  - in the Reports wallet choice, listed but not selected by default (section 13.1)

---

# 6. Wallet Permissions and Membership

## 6.1 Roles

Every wallet has **exactly one Owner** at all times, plus zero or more Members. Authorization is enforced server-side (RLS / secure RPCs); the UI only mirrors it.

| Action | Owner | Member |
|---|---|---|
| View wallet, accounts, categories, budgets, transactions, co-members | Yes | Yes |
| Add transactions | Yes | Yes |
| Edit / delete **own** transactions (`created_by` = self) | Yes | Yes |
| Edit / delete **another member's** transaction | Yes (not a transfer to another wallet, section 10.1) | No |
| Edit / delete a transaction whose `created_by` is anonymized (former account) | Yes (not a transfer to another wallet) | No |
| Record a **transfer to another wallet** (section 10.1) | Yes, if they are also a current member of that wallet | Yes, if they are also a current member of that wallet |
| Edit / delete a **transfer to another wallet** (section 10.1) | Only the person who recorded it, and only while a current member of **both** wallets. An owner cannot, unless they recorded it | Only the person who recorded it, and only while a current member of **both** wallets |
| Manage accounts, categories (including archive and colour, section 11.2), budgets (including budget rollover, section 12.1) | Yes | No |
| Create recurring rules (section 9.3) | Yes | Yes |
| Edit / pause / delete **own** recurring rules | Yes | Yes |
| Edit / pause / delete **another member's** or an anonymized recurring rule | Yes | No |
| Confirm or skip any rule's occurrence | Yes | Yes |
| Create installment plans and loan schedules (section 9.5) | Yes | Yes |
| Change / end / resume / delete **own** plans | Yes | Yes |
| Change / end / resume / delete **another member's** or an anonymized plan | Yes | No |
| Confirm any plan's payment | Yes | Yes |
| Create a wishlist item in the wallet; edit, fund, withdraw from or mark bought any of its items (section 9.4) | Yes | Yes |
| Delete, unassign or move **own** wallet wishlist items | Yes | Yes |
| Delete, unassign or move **another member's** or an anonymized wishlist item | Yes | No |
| Log a price on any wallet wishlist item; delete **own** price entries (section 9.4) | Yes | Yes |
| Delete **another member's** or an anonymized price entry | Yes | Only on an item the member created |
| Create reserved funds; edit, reserve into, release from or spend from any fund of the wallet; set, change or remove its reserve schedule, reserve or skip its occurrences (section 12.3) | Yes | Yes |
| Delete **own** reserved funds | Yes | Yes |
| Delete **another member's** or an anonymized reserved fund | Yes | No |
| Create, edit, end, delete events and create the next one (section 12.2) | Yes | No |
| Add or exclude expenses for events, on the event page or in the transaction form (section 12.2) | Yes | Only when the owner allowed it for that member |
| Allow or stop a member adjusting event expenses | Yes | No |
| Switch the wallet between Shared Log and Split (section 5) | Yes | No |
| Set or change the split of an expense or income they may edit (section 9.6) | Yes | Yes (own transactions) |
| Record a settlement they pay or receive (section 9.6) | Yes | Yes |
| Record a settlement between two other members, including a former member | Yes | No |
| Delete **own** settlements | Yes | Yes |
| Delete **another member's** or an anonymized settlement | Yes | No |
| Record a settlement **with a transfer** between two accounts of the wallet (section 9.6) | Yes (whoever may record that settlement) | Yes (whoever may record that settlement) |
| Record a settlement with a transfer between two accounts of **another wallet** (section 9.6) | Yes, if they are also a current member of that wallet | Yes, if they are also a current member of that wallet |
| Link a transfer **already recorded** to a settlement (section 9.6) | Yes, for a transfer they recorded, or any transfer of a wallet they own | Yes, for a transfer they recorded |
| Rename wallet | Yes | No |
| Invite members / revoke invites | Yes | No |
| Remove a member | Yes | No |
| Transfer ownership | Yes | No |
| Archive / unarchive wallet (section 5) | Yes | No |
| Delete wallet | Yes | No |
| Leave wallet | No (transfer ownership or delete the wallet first) | Yes |

Members cannot modify another member's transactions unless a future permission system grants it.

While a wallet is archived, nobody (Owner or Member) can add, edit or delete its transactions, create invitations, or join it (section 5), and the owner cannot change its mode. Settlements can still be recorded and deleted, except a settlement with a transfer (section 9.6). A transfer to another wallet is refused while either wallet is archived (section 10.1). Every other row of the table is unchanged.

## 6.2 Invitations

```text
Owner creates invite → secure random token → link shared by owner
→ recipient signs in and accepts → membership created → invite consumed
```

- Delivery is **copy-link**; email delivery is not required (custom SMTP is deferred).
- The token is random and high-entropy. **Only a hash of the token is stored**; the raw token is shown once, at creation.
- Expires **7 days** after creation. Single-use. Revocable by the owner.
- Acceptance requires an authenticated user. An invalid, expired, revoked or already-used token yields one generic error that does not reveal which case applied.
- A user who is already a member accepting a valid link is a harmless no-op that does not consume the token.
- Invite creation and acceptance attempts are **rate limited**.
- All invitation logic is server-enforced.
- An archived wallet cannot be invited to or joined; archiving revokes its open invitations (section 5).

## 6.3 Removing and leaving

- The owner may remove any other member. A member may leave. The owner cannot leave.
- Removal or leaving ends access immediately. It does **not** change transaction history: `created_by` and `paid_by_user_id` are retained (see 6.5).
- **Open split balance (section 9.6):** when the member's net balance in the wallet is not zero, the leave or remove confirmation shows it (*You owe ₱X* / *Bella is owed ₱X*) and still allows the action. Nothing is blocked or settled automatically; the balance stays with the former member and can be settled afterwards.

## 6.4 Ownership transfer

- Only the current owner can transfer.
- The destination must already be a member of that wallet, and not the owner.
- The transfer is **atomic**: the old owner becomes a Member and the destination becomes Owner in one transaction, so there are never zero or two owners.
- The destination must be a **current** member of the same wallet (not an outsider, a former member or a member of another wallet); nothing is created as a side effect. The old owner stays a member.
- Transaction history (`created_by`, `paid_by_user_id`) and all wallet data are unchanged; it is the same wallet.
- Online only; never queued in the offline outbox.
- If the owner is the only member there is no destination, so transfer is rejected (the owner may delete the wallet instead).

## 6.5 Co-member visibility and former-member privacy

- Members of a wallet can see each other's **display name** and **avatar URL** (if present) and nothing else. Email addresses, authentication identifiers and other profile fields are never exposed to co-members.
- When a user's membership ends (left or removed), their profile is no longer visible to that wallet. Historical `created_by` / `paid_by_user_id` references remain, and the UI shows **Former member**. A profile is never exposed merely because a historical record references it.
- The UI shows the member's name wherever the member can be safely identified (replacing any generic "Another member" label).
- A **transfer to another wallet** (section 10.1) shows a member of only one of its two wallets the **recorder's** name, who is a co-member of that wallet, and nothing else about the other wallet.

---

# 7. Accounts

Wallets contain financial accounts.

Supported account types:

- Cash
- E-wallet
- Bank
- Credit Card
- Loan

Cash, E-wallet and Bank are **asset** accounts. Credit Card and Loan are **credit** accounts, with the display and optional details in section 7.1. Every account uses the same balance formula (section 8).

Each account should support:

```text
Name
Type
Opening Balance
Holder
Currency
```

Current Balance is **computed** (section 8), not a stored field.

The holder field is optional.

Example:

```text
GCash
Holder: Russel

GCash
Holder: Trisha
```

This prevents confusion when multiple members use the same account type.

## 7.1 Credit cards and loans

**Display.** A credit account shows its balance as what is owed, never as a minus amount:

- a negative balance shows as *Owed ₱12,000*
- a zero balance shows as *Paid off*
- a positive balance (overpaid) shows as *In credit ₱500*

**Optional details** (owner-managed, like every other account field; section 6.1):

```text
Credit limit      Credit Card only; greater than zero; integer minor units
Due day           Credit Card and Loan; day of the month, 1 to 31
```

- Both are optional, and both can be changed at any time, even after the account has transactions. They are not part of the history lock that protects type and opening balance (section 8).
- An asset account never has them. If a credit account's type is changed to an asset type (only possible before it has transactions), they are cleared. The database enforces both rules.

**Credit limit.** When a card has a limit:

- **Used** = Owed for that card, or 0 when it is paid off or in credit.
- **Available credit** = limit − Used. It is negative when the card is over its limit.
- **Status** uses the budget thresholds (section 12): below 80% *Normal*, 80% to below 100% *Warning*, 100% or more *Over limit*. Exactly 100% is Over limit.

**Due day.**

- The next due date is the due day in the current month if that date is today or later. Otherwise it is the due day in the next month. Day 29-31 falls on the month's last day, as for recurring rules (section 9.3). "Today" is the device's local date.
- The account shows *Due in N days*, *Due tomorrow* or *Due today*, **only while something is owed**. This label never claims a payment is late or paid; a card with card terms also shows its statement status (section 7.2).

**Advisory only.** Nothing is ever blocked: an expense that takes a card over its limit saves normally, and the status shows afterwards. The Dashboard's *Needs attention* list includes cards over their limit, and credit accounts with something owed whose next due date is within 7 days. The notification centre lists cards over their limit too, but its due notice is the **card due reminder** of section 16 (*Reminders*): it follows the reminder lead time chosen on the device (default 3 days) and the due day itself, and for a card with a statement it is about what is left on that statement. This replaced the centre's earlier 7-day due notice; *Needs attention* and the due label are unchanged. Reminders by push or email stay deferred.

**Payments.** A transfer whose destination is a credit account is labelled **Payment** in the transaction list (for example *Payment · BPI → Visa*). It is still a transfer in every rule and figure (section 10). The same label applies when the money comes from an account of **another wallet** (section 10.1): a member of both wallets sees *Payment · GCash → Visa · Household*, a member of only this wallet sees *Payment · from Alice (another wallet)*.

**Installments and loan schedules** are in section 9.5.

**Statements, minimum payment and interest** for credit cards are in section 7.2. Interest on loan schedules is in section 9.5.

## 7.2 Card statements, minimum payment and interest

A Credit Card can have **card terms**. With them the app computes each monthly **statement**, its **minimum payment**, whether it was **paid in full**, and the **interest charge** that follows a statement not paid in full. Like a recurring occurrence (section 9.3), an interest charge is **never recorded by itself**: it falls due and a person confirms it, which records a normal expense on the card, or marks it *Not charged*. Everything here is an estimate from the transactions in the app; the card's real statement may differ, so every amount can be changed before saving.

**Card terms** (owner-managed, like the account's other fields; section 6.1)

```text
Statement day      1 to 31; the day the statement closes. 29-31 fall on the month's last day (section 9.3)
Track from         a date; the first statement date counted. Default: the latest statement date on or before today
Interest rate      optional; per month, 0.01% to 10.00%, up to two decimals (stored as basis points, 1 to 1000)
Minimum payment    optional; a percentage, 0.01% to 100.00%, up to two decimals (basis points, 1 to 10000),
                   and/or a minimum amount, 0 or more, integer minor units
```

- Card terms need the account's **due day** (section 7.1), which becomes the statement's due date. They are allowed on a Credit Card only; a Loan never has them. The due day cannot be removed while the card has terms. Turning them off removes them. A type change away from Credit Card (only possible before the account has transactions) removes them. The database enforces all of this.
- They can be changed at any time, also after the account has transactions. A change applies to every statement whose interest charge is not yet handled; recorded interest charges are never changed. Changing the statement day resets *Track from* in the form to the latest statement date on or before today for the new day (the owner can change it).
- They need a connection, like every account change.

**Statement**

- The **statement dates** are the statement day in every month (day 29-31 rule of section 9.3), from *Track from* (inclusive) to today (inclusive). *Track from* itself is moved to the first statement date on or after it.
- The **period** of a statement is the day after the previous statement date through the statement date, both inclusive.
- The **due date** is the first date after the statement date that falls on the due day (day 29-31 rule). With statement day 15 and due day 5, the Nov 15 statement is due Dec 5; with statement day 5 and due day 25, the Nov 5 statement is due Nov 25.
- The **statement balance** is what the card owed at the end of the statement date: the account's balance (section 8) counting only transactions dated on or before it, shown as owed. When that balance is zero or positive the statement balance is **₱0** and there is nothing to pay.
- **Paid toward it** = the sum of the money into the card dated after the statement date up to and including the due date: transfers into the card (payments, section 7.1) and incomes on the card (refunds). Expenses in that time are the next statement's and are never subtracted.
- **Left to pay in full** = statement balance − paid toward it, or ₱0 when that is below zero.
- **Status:** *Nothing to pay* (statement balance ₱0), *Paid in full* (left is ₱0), *Minimum paid* (paid toward it ≥ the minimum payment, and something is left), or *₱X left to pay in full*. Before the due date it is shown as progress; after the due date a statement with something left shows *Not paid in full*. The app never says a payment is late beyond this.

**Minimum payment**

- When the card has neither a percentage nor a minimum amount, no minimum is shown.
- Otherwise: percentage part = statement balance × percentage, **rounded half up** to a whole minor unit (see *Rounding*); minimum payment = the larger of that and the minimum amount, but **never more than the statement balance**. A statement balance of ₱0 has a minimum of ₱0.
- Example: statement ₱12,345.67, 3% and ₱500.00 minimum → 3% = ₱370.3701 → ₱370.37; the minimum payment is ₱500.00. Statement ₱300.00 with the same terms → ₱300.00.

**Interest**

- A statement is charged interest only when it has an interest rate and **something is left to pay in full after its due date** (the grace rule: paying the statement in full by the due date means no interest).
- **Interest** = left to pay in full (after the due date) × monthly rate, rounded half up to a whole minor unit. Example: ₱10,000.00 left at 3.00% → ₱300.00; ₱1,234.56 left at 2.50% → ₱30.864 → ₱30.86. When the result is ₱0 there is no charge.
- This is a deliberately **simple model**: it does not compute average daily balances, interest on new purchases, fees or the bank's own rounding. The person confirms the amount from their real statement.
- The **interest charge** of a statement is dated the **next statement date**, so a confirmed charge counts in the next statement, as on a real card. When the due date is on or after the next statement date (possible with some day combinations, for example statement day 29 and due day 30 after a short February), it is dated the day after the due date instead, so a payment on the due date still counts.
- A charge is known, and listed, only once its due date has passed. Interest that is confirmed and then left unpaid is itself charged interest in the following statement; nothing else compounds.

**Rounding and overflow**

- All amounts are integer minor units. Percentages and rates are integers in basis points (1% = 100). A product amount × basis points is computed exactly (as a big integer) and divided by 10,000 with **round half up** (₱0.005 → ₱0.01, ₱0.0049 → ₱0.00). There is no other rounding.
- Every result must be a safe integer (the range every amount already uses); an input or result outside it is refused and shown as *Can't compute*, never as a wrong or clamped number.

**Interest charge occurrences**

- One per statement that is charged interest, keyed by the card and the **statement date**. Its date is the charge date above.
- States as in section 9.3: **handled** (a linked expense exists on the server or in this device's outbox, or it was marked *Not charged*), **due** (not handled, date today or earlier), **upcoming** (not handled, date within the next 7 days). At most 12 due charges are listed per card; older ones stay due and are counted (*"and 3 earlier"*).
- Before the next statement date (and before the due date) the account shows the estimate: *If not paid in full by Dec 5, interest of about ₱X will be charged on Dec 15.*

**Confirm**

- Confirm opens the add-expense form pre-filled: account = the card, amount = the computed interest, date = the charge's date, note *Interest · Visa · Nov 15 statement*, no category (the person picks one; an expense needs one), payer = the person confirming. In a **Split** wallet the *Split* section starts as *Split equally* among all current members, like any new expense (section 9.6). The person can change amount, date, category, payer, note and split; the account cannot be changed.
- Saving records a **normal expense** through the offline outbox, so it works offline (section 14), with one immutable link field, `interest_statement_date`, on the card's expense. At most one interest expense per card and statement: the server enforces it with a unique key on (account, statement date). A second confirmation (another member or device) is rejected and its outbox item becomes **BLOCKED** with *"This interest charge was already recorded."*
- The server accepts the link only on an **expense** whose account is a **Credit Card with card terms**. An interest expense keeps its account and type: changing either is refused. Amount, date, category, payer, note and split change like any expense, with the same permissions (section 6.1).
- Deleting the interest expense makes the charge due again (unless marked *Not charged*).

**Not charged**

- *Not charged* (for example when the bank waived it, or the charge is already included in another expense) marks one charge as handled without recording money. It is stored on the server, needs a connection, and can be undone (*Undo*) while no linked expense exists. It is refused when a linked expense exists. If a confirmation still reaches the server for a charge marked *Not charged* (queued offline before), the server removes the mark, so the recorded expense wins.
- Any current member can mark and undo it. Refused while the wallet is archived.

**Permissions** (section 6.1): only the Owner sets, changes or removes card terms. Every current member sees them, the statements and the charges. Any current member can confirm an interest charge (it is a normal expense) or mark it *Not charged*. The server enforces all of this. While a wallet is archived nothing can be confirmed or marked, and card terms follow the account rules for an archived wallet.

**Where it appears**

- **Accounts page**, on a card with terms: the latest statement (*Statement Nov 15 · ₱12,345.67 · Minimum ₱500.00 · Due Dec 5*), its status, and the interest estimate or the charge. *Statements* opens the list of the card's statements since *Track from* (at most the 12 most recent), each with balance, minimum, due date, paid toward it, status and interest charge.
- **Dashboard *Upcoming & due*** lists due and upcoming interest charges with the recurring occurrences, as *Visa: interest · Nov 15 statement*, with *Confirm* and *Not charged* (section 13).
- **Notifications** (section 16): due and upcoming interest charges, in *Bills & dues*.
- **Transaction list:** a linked expense is marked *Interest · Nov 15 statement*.

**Statement day in the account form.** The owner can also set the statement day in the account form, next to the due day (Credit Card only). Saving it on a card without terms creates card terms with only that statement day and the default *Track from* (no rate, no minimum). Changing it changes the terms' statement day and resets *Track from* as above. While the card has terms the field cannot be emptied (*Turn off card terms to remove the statement day*). A statement day needs a due day. The account is saved first; if the terms then fail, the account stays saved and the page says the statement day was not saved. It needs a connection like every account change. The account card shows *Statement on day 15 · Due on day 5 of the month*.

**Due reminders** for statements are in section 16 (*Reminders*).

**Not in this slice:** average-daily-balance or per-purchase interest, fees, importing statements, a due date changed for one statement, and push or email reminders.

---

# 8. Account Balance

Current balance is computed from the account's opening balance and transactions.

Conceptually:

```text
Current Balance
=
Opening Balance
+
Income
-
Expenses
+
Transfers In
-
Transfers Out
```

Transfers must not be treated as spending. A **transfer to another wallet** (section 10.1) counts in each wallet's account as a transfer out (the sending wallet) or a transfer in (the receiving wallet).

**Sign convention for credit accounts.** The formula is the same for every account type, and balances are signed. For a Credit Card or Loan, a **negative balance is the amount owed**:

- Spending on a card is an expense from it, which makes its balance more negative.
- A **payment** is a transfer into the card or loan (for example *BPI → Credit Card*), which moves its balance toward zero.
- Borrowing cash from a loan is a transfer out of it (*Loan → BPI*).
- A credit account may start with a negative opening balance (what was already owed). An asset account may not (section 7).

Stored data and this formula never change sign. Only the display differs (section 7.1).

## 8.1 Wallet totals and Net Worth

For one wallet, from the account balances above:

- **Total Balance** = the sum of the **asset** accounts (Cash, E-wallet, Bank). It is the money the wallet has. An overdrawn asset account counts with its negative balance.
- **Owed** = − (the sum of the **credit** accounts' balances), so it is positive when money is owed. An overpaid card (positive balance) reduces Owed. When the credit accounts together are in credit, Owed is shown as *In credit ₱X* instead of a negative amount.
- **Net Worth** = Total Balance − Owed = the sum of **every** account's balance. It is exactly what the Dashboard showed as Total Balance before this change, so no figure is lost.

Change note: Total Balance used to include credit and loan accounts. It now covers asset accounts only, and the old all-accounts figure is shown as Net Worth.

All three are integer minor units, computed and never stored. Budgets, Monthly Income, Total Spent and the other spending figures are unchanged: a card expense is spending when it is made, and a payment is a transfer, never spending.

A **transfer to another wallet** (section 10.1) changes **one account in each wallet**, so the sending wallet's Net Worth falls and the receiving wallet's Net Worth rises by the amount (money really left or arrived). Total Balance moves only on the side whose account is an asset account; into a card or loan, Owed falls instead. With both wallets selected in Reports the two sides cancel (section 13.1).

---

# 9. Transactions

Supported transaction types:

- Income
- Expense
- Transfer

Transaction fields:

```text
Type
Amount
Category                  (required for expense; optional for income; transfers have none)
Account                   (a transfer also has a destination account)
Date
Note
Who Paid / Received by    (income and expense only)
created_by                (system-set audit and authorization identity)
recurring_rule_id         (optional; set only when confirming a recurring occurrence, never changed, section 9.3)
occurrence_date           (set together with recurring_rule_id)
Split                     (optional; expense and income only, section 9.6)
wallet_transfer_id        (set only on a transfer to another wallet, with wallet_transfer_leg out | in; never changed, section 10.1)
```

Receipts (photos or PDFs) can be attached while adding a transaction or to a saved one (section 9.7).

Users must be able to:

- Create
- Edit
- Delete
- Search
- Filter

Transactions should synchronize in near real-time when online (section 15).

## 9.1 `created_by` vs `paid_by_user_id`

These are independent fields.

- `created_by` is who recorded the transaction. It is set by the server, never client-supplied, and drives edit/delete permission (section 6.1).
- `paid_by_user_id` applies to income and expense. It is displayed as **Who Paid** for an expense and **Received by** for income.
- Default payer/recipient = the creator. The creator may select any **current member** of the wallet.
- The server validates that a selected payer is a current member whenever the payer is set or **changed**. An edit that leaves the payer unchanged is allowed even if that payer has since left.
- **Transfers have no payer or recipient.** The field is not shown for transfers and is stored as NULL.
- Changing the payer/recipient never changes `created_by`. Example: Alice records an expense with Who Paid = Bella gives `created_by` = Alice, `paid_by_user_id` = Bella.
- Offline, only the signed-in user is offered in the selector (the member list is not cached); an edited transaction keeps its stored payer. The server validates when the queued item syncs.
- A payer who is no longer a member is displayed as **Former member** (section 6.5).

## 9.2 Search and filters

Search and filtering operate over the wallet's **already-loaded** transactions, so they work offline and include pending offline rows.

- **Search** (case-insensitive substring): note, account name, category name (expense or income, including its parent category), payer/member name, transaction type.
- **Filters:** date (single day or range), category, payer/member, account, transaction type.
- Different filters combine with **AND**. Multiple values selected within one filter combine with **OR**. Search combines with filters by AND.
- A transfer matches an account filter on either its source or its destination account. A transfer to another wallet has one account in each wallet, so it matches on that wallet's own account.
- **Empty state:** when nothing matches, show a "no matching transactions" state with a *Clear filters* action. A wallet with no transactions at all keeps its normal empty state.

## 9.3 Recurring transactions

A **recurring rule** describes a transaction that repeats, such as rent, a salary or a monthly savings transfer. A rule never moves money by itself. When an occurrence falls due, the app shows it, and a person **confirms** it, which records a normal transaction, or **skips** it. No transaction is created automatically, on the device or on the server. (The only thing a confirmation adds by itself is the advisory plan of an income rule with an *Income plan*, below.)

**Rule fields**

```text
Type                      income, expense or transfer
Amount                    greater than zero, integer minor units
Account                   (a transfer also has a distinct destination account in the same wallet; a rule never transfers to another wallet, section 25)
Category                  required for expense; optional for income; none for a transfer
Who Paid / Received by    income and expense only; optional (empty = whoever confirms)
Note                      optional
Frequency                 weekly, monthly or yearly
Interval                  every 1 to 12 weeks, months or years
Start date                the first occurrence
End date                  optional, on or after the start date; the last possible occurrence
Paused                    a paused rule produces no due occurrences
Split                     expense and income only; optional; the rule's split template (below)
Income plan               income only; optional; one income plan of the wallet (section 12.4), applied automatically (below)
created_by                system-set, as for transactions
```

Validation mirrors a transaction (sections 9 and 10). A rule's payer must be a current member when it is set or changed (section 9.1).

**Split template** (section 9.6)

- An **expense** or **income** rule can carry a split template: a method (*Equal*, *Exact* or *Percentage*) and a **fixed list** of participants, stored exactly like a split of the rule's amount (one share per participant in integer minor units, plus the percentages for Percentage). The same validation as a transaction split applies: shares add up to the rule's amount and are never negative, percentages add up to exactly 100%, each participant at most once, and the same leftover rule (leftover centavos to the rule's payer when that payer participates, otherwise to the first participant by display name).
- A member who joins later is **not** added automatically; they are added only by editing the rule.
- In a **Split** wallet the rule form has the same *Split* section as the expense form. A **new** expense rule starts as *Split equally* among all current members and a **new** income rule starts as *Not split* (as in the transaction form, section 9.6); either can be changed to another method or *Not split*. Rules that existed before this feature have no template, and none is added to them.
- Setting or changing the template requires every participant to be a current member (like the payer). An edit that leaves the template unchanged is allowed even if a participant has since left. Changing the rule's amount recomputes Equal and Percentage shares; for Exact the form asks for new amounts. Changing the rule's payer recomputes where leftover centavos go. Changing the rule's type (expense to income, income to expense, or either to transfer) removes the template; a new one can be set in the same edit.
- Who may set, change or remove the template is who may edit the rule.
- In a **Shared Log** wallet the template is **kept but not used**: confirming records an unsplit expense or income, as in any Shared Log wallet. It applies again if the owner turns Split back on. The rule form shows the kept template and can remove it (*Not split*), as the expense form does for an expense split before the mode was turned off.
- The Recurring page marks a rule with a template *Split · 3 people*. When a participant is no longer a current member (left, removed or deleted their account) it also shows *Split needs updating*; the rule keeps working, and the fix is to edit the template.

**Income plan** (section 12.4)

- An **income** rule can name one income plan of its wallet. When a confirmed occurrence of the rule reaches the server (saved online or replayed from the outbox), the server applies a copy of the plan to that income as its allocation, marked **automatic**, exactly as if a person had applied the plan unchanged. It writes no transaction, reserve entry or budget, and never moves money.
- It is skipped, leaving the income without a plan (so *Plan this income* is offered as usual), when the plan's lines add up to more than the confirmed amount, the income already has a plan, or the rule no longer names a plan. It never refuses or delays the income itself.
- The person who confirmed is the allocation's creator. The allocation then behaves like any other (section 12.4): it is edited and removed with the same permissions, and later changes to the plan or the rule never change it.
- The rule form shows *Income plan* for an income rule (*None* by default; rules that existed before keep *None*). Who may set, change or clear it is who may edit the rule. Changing the rule's type away from income clears it; deleting the plan clears it on every rule. The server refuses a plan of another wallet and a plan on an expense or transfer rule.
- The plan comes from the rule, so different incomes get different plans by their own pattern: for example a weekly side job and a monthly salary each have their rule and their plan. An irregular income has no rule and is planned by hand.
- The Recurring page marks such a rule **Plan · *name***, and the confirm form says *Plan "name" will be applied to this income when it is saved, if it fits the amount* (offline: when it syncs).

**Schedule**

- *Weekly:* every N weeks on the start date's weekday.
- *Monthly:* every N months on the start date's day of the month. When a month has no such day (29, 30 or 31), the occurrence falls on that month's last day. The next month goes back to the original day, so Jan 31 gives Feb 28 (or 29), then Mar 31.
- *Yearly:* every N years on the start date. Feb 29 falls on Feb 28 in non-leap years.
- Occurrences are calendar dates (YYYY-MM-DD) with no timezone conversion, like transaction dates. "Today" is the device's local date.
- Occurrences are computed by one pure domain function. They are never stored in advance.

**Occurrence states**

- **Handled:** a transaction linked to the occurrence exists on the server or in this device's outbox, or the occurrence was skipped.
- **Due:** not handled, and its date is today or earlier. A paused rule, or a date after the end date, never produces one.
- **Upcoming:** not handled, and its date is within the next 7 days.
- Due occurrences are listed separately, one per date, oldest first. At most the 12 most recent due occurrences per rule are listed. Older ones stay due and are counted in a note (*"and 3 earlier"*). They are never skipped silently.

**Confirm**

- Confirm opens the add-transaction form pre-filled from the rule, with the occurrence date as the date. The person can change the amount, date, account, category, payer and note before saving. Confirm is also allowed on an upcoming occurrence, for example to pay a bill early.
- Saving records a **normal transaction** through the offline outbox, so it works offline (section 14). It carries two link fields: `recurring_rule_id` and `occurrence_date`. These are set when the transaction is created and can never be changed. Afterwards the transaction is edited and deleted like any other, with the same permissions (section 6.1).
- `created_by` is whoever confirms. The payer is the one chosen in the form. It defaults to the rule's payer when that payer is still a member, otherwise to the person confirming.
- **Split on confirm.** In a Split wallet, confirming an expense or income rule shows the *Split* section pre-filled from the rule's template, computed for the amount and payer in the form; a rule without a template starts as *Not split*. The person can change the split before saving, and the saved expense or income is split exactly like one entered by hand. A participant who is no longer a current member is **dropped** with the note *"<name> is no longer a member and was left out of this split."*: *Equal* is recomputed among the rest; for *Exact* and *Percentage* the remaining amounts or percentages are kept and the form shows what is missing (*"₱X still to assign"* / *"Y% still to assign"*), and Save waits until the person fixes it or chooses *Not split*. When no participant is left, the section starts as *Not split* with that note. The template itself is not changed by a confirmation.
- **At most one transaction per occurrence.** The server enforces it with a unique key on (`recurring_rule_id`, `occurrence_date`). If a second confirmation reaches the server, for example from another member or a second device, it is rejected and never creates a duplicate. That outbox item becomes **BLOCKED** with *"This occurrence was already recorded."* It stays visible until the person dismisses it (section 14).
- Deleting a confirmed transaction makes its occurrence due again. The person can confirm it again or skip it.

**Skip**

- Skip marks one occurrence as handled without recording money. It is stored on the server, needs a connection, and can be undone (*Unskip*) while the occurrence is not linked to a transaction.
- An occurrence cannot be both skipped and confirmed. A skip is refused when a linked transaction exists. Confirming a skipped occurrence is refused in the UI, and the person unskips it first. If a confirmation still reaches the server for a skipped occurrence (for example one queued offline before the skip), the server removes the skip, so the recorded transaction wins.
- While a wallet is archived, Skip and Unskip are both refused.

**Permissions** (section 6.1): the Owner and Members can create rules. A Member edits, pauses and deletes only their own rules. The Owner can manage every rule in the wallet, including rules whose creator is anonymized. Any current member can confirm or skip any rule's occurrence. The server enforces all of this. While a wallet is archived, nothing can be confirmed (it is a transaction write, section 5), and skips are refused too. Rule management follows the same rules as budgets for an archived wallet.

**Editing and deleting rules**

- Changing a rule's schedule, start date or end date affects only occurrences that are not yet handled. Linked transactions and skips stay as they are.
- Deleting a rule never deletes or changes a transaction. Linked transactions keep their link fields and display *From a deleted recurring rule* (no link). The rule's skips are deleted with it.
- An account or category that a rule uses cannot be deleted until the rule is changed or deleted. The error names the rule.

**Where it appears**

- **Dashboard:** an *Upcoming & due* card for the selected wallet (which also lists installment payments, section 9.5) lists due occurrences first, with an overdue marker, then upcoming ones. Each shows the rule's note or category, account, amount and date, with *Confirm* and *Skip*. An empty card is hidden; a wallet with no rules shows nothing.
- **Recurring page:** reached from the wallet, next to Accounts and Budgets. It lists the wallet's rules with frequency, next occurrence, amount, creator (or *Former member*) and, for a rule with a split template, the split marker. It is used to create, edit, pause, resume and delete rules, and lists skipped occurrences with *Unskip*.
- Due and upcoming occurrences also appear in the in-app notification centre (section 16). Reminders by push or email stay deferred.

## 9.4 Wishlist

The **Wishlist** records things a person wants to buy, lets them wait before deciding, funds the purchase gradually with real transfers, and records the purchase as a normal expense. It is a main-navigation tab of its own (Dashboard, Wallets, Wishlist, Reports, Profile).

**Item fields**

```text
Name                 1 to 80 characters
Target amount        greater than zero, integer minor units, in the wallet's currency (PHP when no wallet)
Wallet               optional
Funding account      optional; an asset account (Cash, E-wallet, Bank) of the item's wallet
Category             optional; an active expense category of the item's wallet; used to prefill the purchase
Target date          optional
Wait until           optional; the end of the waiting period
Note                 optional, up to 500 characters
Link                 optional; one web address starting with https:// or http://, up to 2,000 characters, no spaces
Decision             waiting, planned or cancelled
created_by           system-set
```

The server validates every field. A funding account or category needs a wallet, and must belong to it.

**Visibility and permissions**

- An item **without a wallet is private**: only its creator can see, edit or delete it. It cannot be funded or bought until it has a wallet.
- An item **with a wallet is shared with that wallet**: every current member can see it, edit its fields, fund it, withdraw from it and mark it bought. Only its creator (while still a member) or the wallet owner can delete it, unassign it or move it to another wallet.
- The wallet can be changed or removed only while the item has **no linked transactions**. Afterwards the item stays in that wallet.
- A former member's items stay in the wallet and show *Former member* as creator. The owner can still delete them.
- While a wallet is archived, its items can be edited like budgets, but nothing can be funded, withdrawn or bought, because those are transaction writes (section 5).

**Status**

The status is computed from the stored decision and the linked purchase:

| Status | When |
|---|---|
| **Waiting** | decision is waiting and the wait-until date is after today |
| **Still want it?** | decision is waiting and the wait-until date is today or earlier |
| **Planned** | decision is planned |
| **Bought** | a linked purchase expense exists (on the server or in this device's outbox), whatever the decision |
| **Cancelled** | decision is cancelled and there is no linked purchase |

- Adding an item offers a waiting period: *No wait* (decision planned), *1 day*, *7 days*, *30 days* or a custom date (decision waiting). "Today" is the device's local date.
- *Still want it?* offers **Keep** (decision becomes planned) or **Drop** (decision becomes cancelled). A cancelled item can be reopened as planned.
- *Still want it?* also offers **Ask me later**, a reminder to decide again: *Tomorrow*, *In 7 days* or *In 30 days*. It sets the wait-until date to today plus that many days and keeps the decision waiting, so the item is Waiting again and asks *Still want it?* on that date. Any member who may Keep or Drop the item may do it (in an archived wallet too, like other item edits). It needs a connection and changes no transaction, Funded or target. Its *Still want it?* notification (section 16) leaves the centre and comes back unread on the new date. Reminders outside the app (Web Push, email) stay deferred (section 25).
- Funding is allowed while an item is waiting or planned. A cancelled or bought item can only be withdrawn from. This is a UI rule: the server accepts a queued funding transfer either way, so an offline replay never fails because the item was dropped meanwhile.

**Funding with real transfers**

- **Add funds** opens the transfer form with the item's funding account as the **destination** and the amount left as a suggestion. The person picks the source account, amount and date.
- **Withdraw** opens the transfer form with the funding account as the **source**. The person picks the destination.
- Both record a **normal transfer** (section 10) with an immutable link to the item (`wishlist_item_id`, set at creation and never changed). They move money between the person's accounts and never count as income or spending. Total Balance and Net Worth are unchanged by a funding transfer between asset accounts.
- The server accepts a linked transfer only when the item belongs to the transfer's wallet and the funding account is its destination (fund) or its source (withdraw).
- **Funded** = linked transfers into the funding account − linked transfers out of it. It can never be shown below zero. **Left** = target amount − funded, shown as zero once the target is reached. Progress = funded ÷ target, and is shown as *Funded* at 100% or more.
- A linked transfer is edited and deleted like any other transfer, with the same permissions (section 6.1). Funded is recomputed from whatever linked transfers exist.
- Changing the funding account later is allowed only while the item has no linked transfers.
- Funding does not reserve. Funded money stays in its account and counts in Total Balance and Available to spend like any other money. To set it aside, link a reserved fund to the item (section 12.3).

**Mark bought**

- **Mark bought** opens the add-expense form prefilled with the target amount, the item's category, the funding account (if any) and the item's name as the note, in the item's wallet. If the item has no wallet, the person first assigns one.
- Saving records a **normal expense** through the outbox (it works offline) with the immutable `wishlist_item_id` link. It counts as spending like any other expense.
- In a **Split** wallet the form has the *Split* section (section 9.6), starting as *Split equally* among all current members like any new expense. The split changes only member balances: Funded, Left and the Bought status use the full amount.
- At most one purchase expense per item. The server enforces it with a unique key. A second one, for example from another member or another device, is rejected and its outbox item becomes **BLOCKED** with *"This item was already bought."*, like a duplicate recurring confirmation (section 9.3).
- Deleting the purchase expense makes the item Planned again (or Cancelled, if that was the decision).

**Deleting an item**

Deleting an item never deletes or changes a transaction. Linked transfers and the purchase keep their link and show *From a deleted wishlist item*. A queued linked transaction whose item was deleted in the meantime is still recorded, without the link. An account or category stays deletable under its own rules: deleting the category clears it from the item, and a funding account with linked transfers already cannot be deleted (section 8).

**Link**

- The link is an item field like the note: whoever may edit the item may set, change or clear it, and it is shared with the wallet's members (private with a private item). The server refuses anything that does not start with `https://` or `http://`, contains spaces or is longer than 2,000 characters.
- The item shows **Open link** (the address's host name, for example *shop.example.com*), which opens the page in a new tab without passing on the app's address. The app never fetches the page, shows a preview or reads a price from it.

**Price history**

- Anyone who can see an item can **log a price** they saw: amount (greater than zero, integer minor units, the item's currency), the date it was seen (today or earlier, default today) and an optional note up to 80 characters (for example the shop). Logging a price never changes the target amount.
- An entry cannot be edited. It can be deleted by the person who logged it (while they can see the item), or by whoever may delete the item (its creator while still a member, or the wallet owner; the creator for a private item).
- The item view lists the entries, newest seen date first, each with amount, date, note and who logged it (*Former member* once that person left or deleted their account). The item shows **Latest price ₱X** (the newest seen date; a tie goes to the last logged) and, with two or more entries, **Lowest ₱Y**. *Use as target* opens Edit with that price as the target amount.
- Entries belong to the item: they move with it to another wallet or to private, and are deleted with the item (or its wallet). Price entries change no transaction, Funded, Left or status.
- Logging and deleting need a connection, in an archived wallet too (like item edits). Entries show offline from the wishlist snapshot.

**Money-time conversion**

- On Profile, a person may declare their **net monthly income** (integer minor units, greater than zero) and **work hours per week** (1 to 80, default 40). Both are optional and can be cleared.
- They are private: readable and writable only by that person. They are never shown to co-members, never part of a shared item, and never included in another member's export.
- Each item shows its target amount, and its amount left, as work time for the **viewer**: hourly rate = monthly income × 12 ÷ 52 ÷ weekly hours. Below one hour it shows *less than 1 work hour*. Otherwise it shows whole hours, rounded to the nearest hour, for example *≈ 14 work hours*, and from one full work week also weeks to one decimal, for example *≈ 1.5 work weeks (60 h)*. Without a declaration it shows nothing, plus a link to set it on Profile.
- The calculation is integer-safe on the device. It is advisory and is never stored.

**Advisory hint**

For an item with a wallet that is not yet funded, the item shows *"Your wallet's Total Balance covers this"* when that wallet's Total Balance (section 8.1, including pending outbox items) is at least the amount left. Otherwise it shows nothing. The hint always adds *"Other plans and bills may need this money too."* It never blocks anything.

**Where it appears**

- **Wishlist tab:** sections for *Still want it?*, *Waiting*, *Planned* (sorted by target date, then name) and a collapsed *Bought & cancelled*. Each item shows name, status, target, funded and left with a progress bar, work time, target date, wallet (or *Private*) and creator.
- **Can I afford this?** on each open item opens the affordability check in Reports with its amount (section 13.1, report 20). It changes nothing on the item.
- The item view lists its linked transfers and purchase.
- In the transaction list, a linked transfer is labelled **Wishlist · *item name*** and the purchase is marked with the item name.
- **Dashboard card** (section 13): a *Wishlist* card for the selected wallet's open items (Still want it?, Waiting and Planned). Private items and other wallets' items are not on it. It shows the number of open items and the total Left to fund, then at most 3 items: *Still want it?* first, then the others by target date (none last), then name. Each shows name, status (or *Funded*), a progress bar, *Funded ₱X of ₱Y* and the target date. *+N more* names how many are not shown, and **View wishlist** opens the Wishlist tab. The card is hidden when the wallet has no open item.
- **Card actions**, with the same rules, permissions and messages as on the Wishlist tab: a *Still want it?* item offers **Keep**, **Drop** and **Ask me later** (online only, disabled offline); a Waiting or Planned item offers **Add funds** (when it has a funding account) and **Mark bought**, in an active wallet only (they work offline). Add funds and Mark bought open the same prefilled form as on the tab; after saving, the app returns to the Dashboard. Withdraw, Edit, Delete, *Make private*, the link and price history stay on the Wishlist tab. After Keep, Drop or Ask me later the card reloads; a dropped item leaves it.
- The card uses the same status, Funded and Left as the Wishlist tab (pending outbox items included) and the same per-user wishlist snapshot, so it works offline. If the wishlist cannot be loaded and no snapshot exists, the card is left out silently; the rest of the Dashboard does not depend on it.
- *Still want it?*, a near target date and *fully funded* also appear in the notification centre (section 16).

## 9.5 Installments and loan schedules

An **installment plan** is a schedule of monthly payments into a Credit Card or Loan account. Like a recurring rule (section 9.3), it never moves money by itself. Each payment falls due, and a person **confirms** it, which records a normal **Payment** transfer into the account (sections 7.1, 10).

**Two kinds, from the account's type**

- **Card installment** (Credit Card): the whole purchase is an expense on the card on the purchase date, so the card owes all of it at once. That is spending in that month (section 8.1). An optional **flat fee** is a second expense on the card on the same date. The plan schedules the repayment of price + fee.
- **Loan schedule** (Loan): a schedule only. The borrowing is already recorded (an opening balance or a *Loan → account* transfer, section 8), so no purchase or fee is recorded. The fee is always zero.

**Plan fields**

```text
Account              a Credit Card or Loan account; fixed
Principal            card: the purchase amount; loan: the amount to repay. Greater than zero, integer minor units
Fee                  card only; 0 or more, integer minor units; default 0
Number of payments   card installment: 2 to 60; loan schedule: 2 to 360 (Loan follow-ups below)
First payment date   any date on or after the purchase date (card); default: the card's next due date after the
                     purchase date when it has a due day (section 7.1), else one month after the purchase
Pay from             optional; an asset account (Cash, E-wallet, Bank) of the same wallet; the default source at confirm
Note                 optional, up to 500 characters
Purchase             card only; the linked purchase expense (system-set)
Fee expense          card only; the linked fee expense, when the fee is above zero (system-set)
Ended                system-set when the plan is ended early
created_by           system-set
```

Account, principal, fee, number of payments and first payment date are **fixed** once the plan exists, because they define the schedule and the recorded purchase. Note and Pay from can be changed. To change the schedule, the plan is deleted and created again.

**Payments**

- **Total** = principal + fee. **Each payment** = total ÷ N rounded down to a whole minor unit; the **last payment** is total − (N − 1) × that amount, so the payments add up to the total exactly. For example ₱10,000.00 + ₱300.00 fee in 3 payments gives ₱3,433.33, ₱3,433.33 and ₱3,433.34.
- Payment *k* is due monthly from the first payment date, with the day 29-31 rule of section 9.3 (Jan 31 → Feb 28 → Mar 31).
- Occurrence states are those of section 9.3 (**handled**, **due**, **upcoming** within 7 days, at most 12 due listed per plan) with one difference: **payments cannot be skipped**. A payment stays due until it is confirmed, or the plan is ended.
- A plan is **completed** when all N payments are handled. **End plan** (for example when the rest was paid off in one go) marks every payment not yet handled as no longer due, keeps the confirmed ones, and can be undone (*Resume plan*).
- **Remaining** = the sum of the scheduled amounts of the payments not yet handled, shown as *₱X left · 7 of 12 payments*. It is a schedule figure only: Owed always comes from the account balance (section 8.1), never from the plan.

**Creating a plan**

1. **Pay in installments** in the add-expense form, when the account is a Credit Card: the form adds the fee, the fee's category (default: the purchase's category), the number of payments, the first payment date and Pay from, and shows the payment amounts before saving. Saving records the purchase expense, the fee expense (if any) and the plan **in one server call**: all or nothing. In a **Split** wallet the form also has the *Split* section for the purchase (section 9.6, starting as *Split equally* among all current members), and the fee follows it (*Split of the fee* below); the purchase, the fee, their splits and the plan are written together or not at all.
2. **Pay in installments** on an existing expense on a Credit Card (from the transaction list): the principal is that expense's amount and the purchase date is its date. Saving records the fee expense (if any) and the plan in one server call. An expense can belong to at most one plan (unique key), and it must be a synced, non-pending transaction of the same wallet.
3. **New loan schedule** from the Recurring page for a Loan account.

All three need a connection and are never queued. They are refused while the wallet is archived, because they record transactions (section 5). The plan id and the transaction ids are generated on the device, so a retried call after a lost response finds the plan already created and never creates a second one.

**Split of the fee** (path 1, Split wallet)

- The fee expense uses the **purchase's participants**. *Split equally* and *Percentages* carry over as they are (the same percentages); *Exact amounts* becomes *Split equally* among the same participants, because exact peso amounts cannot be scaled to a different total. The fee's shares follow the usual rounding and leftover rule (section 9.6) for the fee amount and the same payer. A purchase that is *Not split* gives a fee that is not split.
- The preview under the payment amounts shows the fee's split (*Fee ₱X: split equally among 3*). The fee can be split differently afterwards by editing it.
- The server validates each split like any split (participants current members, shares add up to the amount and are never negative) and refuses the whole call if either is invalid. A retried call with the same plan id returns the plan untouched, whatever split it carries.
- Path 2 (existing expense) keeps that expense's split as it is. In a **Split** wallet, when the plan has a fee, the convert dialog has a *Split* section for the **fee** that starts from the expense's split, by the same carry-over rule: *Split equally* and *Percentages* keep their participants (and percentages), *Exact amounts* becomes *Split equally* among the same participants, and an expense that is not split gives a fee that is *Not split*. A participant who is **no longer a current member** (left, removed or deleted their account) is dropped with the note *"<name> is no longer a member and was left out of the fee's split."* (*"Former member …"* / *"A deleted account …"* when there is no name): *Equal* is recomputed among the rest, and for *Percentages* the remaining percentages are kept and the form shows *"Y% still to assign"* until the person fixes it or chooses another method. When no participant is left, the fee starts as *Not split* with that note. The fee's payer is the expense's payer while still a member, otherwise the person converting (as today), and the leftover rule uses that payer. The fee split can be changed to any method or *Not split* before saving; the preview shows it (*Fee ₱X: split equally among 3*), and the fee, its split and the plan are written in one server call, all or nothing, with the same server validation as path 1. In a **Shared Log** wallet there is no *Split* section and the fee is recorded not split. Loan schedules have no purchase or fee.

**Confirm**

- Confirm opens the transfer form pre-filled as a Payment: source = Pay from (or empty), destination = the plan's account, amount = the scheduled amount, date = the payment date. The person can change the source, amount, date and note before saving. Confirm is allowed on an upcoming payment too.
- Saving records a **normal transfer** through the offline outbox (it works offline) with two immutable link fields: `installment_plan_id` and `installment_number` (1 to N). At most one transaction per payment: the server enforces it with a unique key. A second confirmation (another member or device) is rejected and its outbox item becomes **BLOCKED** with *"This payment was already recorded."* (section 14).
- The server accepts a linked transfer only when the plan belongs to the transfer's wallet, the destination is the plan's account and the number is between 1 and N. A confirmation for a plan deleted meanwhile is recorded without the link. A confirmation that reaches the server after the plan was ended is still recorded with its link.
- Deleting a confirmed payment makes that payment due again (unless the plan is ended).

**Permissions** (section 6.1): the same as recurring rules. The Owner and Members can create plans. A Member edits, ends, resumes and deletes only their own plans; the Owner manages every plan, including anonymized ones. Any current member can confirm any payment. The purchase and fee expenses are normal transactions with the normal permissions; their `created_by` is the person who created the plan, and the purchase's payer is the one chosen in the form.

**Deleting**

- Deleting a plan never deletes or changes a transaction. The purchase, the fee and the payments keep their link and show *From a deleted installment plan*.
- Deleting the purchase or fee expense keeps the plan, which then shows *Purchase deleted*. Its schedule is unchanged.
- An account that a plan uses (its account or Pay from) cannot be deleted until the plan is changed or deleted. The error names the plan.

**Where it appears**

- **Dashboard *Upcoming & due*** lists due and upcoming payments with the recurring occurrences, as *Visa: Laptop · payment 3 of 12*, with *Confirm* only (no Skip).
- **Recurring page:** an *Installments* section lists the wallet's plans with account, payment amount, next payment, *₱X left · 7 of 12 payments*, creator, and *Completed* or *Ended*. It is used to create loan schedules, change note and Pay from, end, resume and delete plans. The plan view lists its purchase, fee and payments.
- **Credit and loan accounts** with an active plan show *Installments: ₱X left* under the balance.
- **Transaction list:** the purchase and fee are marked *Installment · Laptop*; a payment is labelled *Payment 3/12 · Laptop*.
- **Notifications** (section 16): due and upcoming payments, in *Bills & dues*.

### Loan interest and amortization

A **loan schedule** may carry an **interest rate**. Its payments are then an **amortized** schedule: equal monthly payments, each covering that month's interest on what is still owed and repaying part of the principal. Card installments stay without interest (their flat fee is unchanged; card interest is in section 25).

**Extra plan fields** (loan schedules only)

```text
Interest rate        optional; % per year, 0.01 to 100.00, at most two decimals; stored as an integer in basis points
                     (12.5% = 1250). Empty or 0 = no interest: the schedule is exactly the one above. Fixed once the plan exists
Interest category    required when there is a rate, never without one; an expense category of the wallet (archived ones are
                     left out of the picker, section 11.2). Can be changed later, like Note and Pay from
```

With a rate, **Principal** is the amount still owed when the schedule starts (not principal + interest). Plans without a rate, including every plan that exists today, are unchanged.

**Calculation** (integer minor units only; no floating point anywhere, on the device or the server)

- The rate is a nominal yearly rate compounded monthly: the **monthly rate** is *rate ÷ 12*, so in basis points *i = r ÷ 120,000*. Each payment covers one month of interest, whatever the gap between the plan's creation and the first payment date.
- **Level payment** *A* = *P × i × (1 + i)ᴺ ÷ ((1 + i)ᴺ − 1)*, computed as an exact fraction of whole numbers and **rounded half up** to a whole minor unit.
- For payment *k* = 1 … N, with *B₀ = P*: **interest** *Iₖ* = *Bₖ₋₁ × i* rounded half up; payments 1 … N − 1 are *A* with **principal part** *A − Iₖ*; the **last payment** repays the whole rest: principal part *Bₙ₋₁*, payment *Bₙ₋₁ + Iₙ*. *Bₖ* = *Bₖ₋₁* − principal part. So every rounding remainder lands in the **last payment**, the principal parts add up to *P* exactly and the balance after the last payment is exactly 0.
- Example: ₱100,000.00 at 12% a year in 12 payments: monthly rate 1%, payment 1 is ₱8,884.88 (₱1,000.00 interest + ₱7,884.88 principal), payments 2 to 11 are ₱8,884.88, the last is ₱8,884.85; total interest ₱6,618.53.
- **Refused** (on the device and by the server, same rule): a schedule where any principal part before the last is below one minor unit or the balance before the last payment is not above zero (*"The amount is too small for this rate and number of payments."*), and one whose total of payments is above the largest safe amount (9,007,199,254,740,991 minor units). Intermediate products use arbitrary-precision integers (BigInt on the device, `numeric` on the server), so they never overflow.
- The device and the server compute the same schedule from the same three numbers (principal, rate, number of payments); nothing per-payment is stored.

**Interest is recorded when a payment is confirmed**

- Confirming payment *k* of a plan with a rate records the payment transfer as today (offline outbox, link fields, one per payment). When the server inserts that linked transfer, it also records, **in the same statement**, an **interest expense** on the loan account: amount *Iₖ* from the schedule, the plan's interest category, the payment's date, note *"Interest · payment k of N"*, recorded by and paid by the person who confirmed, not split. A replay of the same transfer (same id) never records a second one. An interest of 0 records nothing.
- So the loan's balance moves by the principal part only: the transfer brings it toward zero by the payment, the interest expense moves it back by the interest (section 8). Owed, Net Worth and the account still come from the balance only. The interest is **spending** in the month it is paid (budgets, Total Spent, Reports); the transfer is never spending.
- The interest is always the **scheduled** *Iₖ*, also when the person changes the payment's amount or date at confirm. The schedule is not recalculated from the actual balance; to settle early, record the payment and **End plan**.
- The interest expense carries a server-set link to its payment (`interest_for_transaction_id`, never settable or changeable by a client). **Deleting the payment deletes its interest expense in the same statement**; the delete confirmation says so (*"Its interest expense of ₱X is deleted with it."*). The interest expense is otherwise a normal expense: it can be edited (amount, category, date, note, payer, split) or deleted on its own by the normal permissions, and it is labelled *Loan interest* in the transaction list.
- No interest is recorded for a confirmation recorded without a link (plan deleted meanwhile). A confirmation after *End plan* is recorded with its link and its interest.
- **Offline:** the payment is queued as today; the interest expense appears once the payment has synced (until then the loan shows the payment without its interest, and the confirm dialog says *"The interest of ₱X is recorded when this payment syncs."*).

**Where it shows**

- The loan-schedule form shows the rate and interest category, and its preview adds the interest: *11 payments of ₱8,884.88, then ₱8,884.85 (total ₱106,618.53, interest ₱6,618.53)*.
- The plan view shows the rate and, for a plan with a rate, the **amortization schedule**: for each payment its date, amount and status, with its interest, principal part and balance after in three small columns under it (the same stacked row on a phone and on wider screens), plus the total interest.
- The confirm dialog note adds *"₱1,000.00 interest + ₱7,884.88 principal."*
- *Remaining* (*₱X left*) stays the sum of the scheduled payments not yet handled, interest included.

**Permissions:** as for any plan. Creating a schedule with a rate is open to the Owner and Members; changing the interest category follows *change Note and Pay from* (creator while a member, or the Owner). The interest expense needs no extra right: it is written by the server as part of a confirmation any current member may make. A category used by a plan as its interest category cannot be deleted until the plan is changed or deleted; the error names the plan.

**Export:** each plan's rate (basis points) and interest category id, and each transaction's `interest_for_transaction_id`.

**Not in this slice:** interest and amortization on card installments (card interest is its own item, section 25), other compounding or day-count methods, a rate that changes over time, recalculating the schedule after a missed payment, other frequencies than monthly, changing a plan's schedule in place, variable payment amounts, and paying several payments in one transfer (record it, then end the plan). Add-on interest, extra and early payments, and loan terms over 60 months are in *Loan follow-ups* below.

### Loan follow-ups: add-on interest, extra and early payments, long terms

Three additions to loan schedules. Card installments are unchanged (no interest, no extra payments, 2 to 60 payments).

**Longer terms**

- A **loan schedule** may have **2 to 360 payments** (30 years of monthly payments). Card installments stay 2 to 60. The server enforces both (a card plan above 60 is refused), and a confirmation's payment number may be 1 to 360.
- Overflow: intermediate products already use arbitrary-precision integers; *(1 + i)³⁶⁰* is exact. The total of the payments must still be at most 9,007,199,254,740,991 minor units.
- The plan view lists at most **12 payments** at a time for a plan with more than 24 payments: from the next payment not yet handled (or the last 12 when all are handled), with *Show all N payments* to list every one.

**Interest method** (a new fixed plan field, loan schedules with a rate only)

```text
Interest method      "Declining balance" (default; the amortized schedule above, stored annuity) or "Add-on (flat)"
                     (stored add_on). Only with a rate above 0; without a rate it is always annuity. Fixed once the plan exists
```

- **Add-on (flat) interest:** the interest is charged on the **original principal for the whole term**, whatever has been repaid. **Total interest** *T* = *P × r × N ÷ 120,000* rounded half up (one rounding, *r* in basis points per year, *N* months). The principal and the interest are each spread like card installments: **principal part** = *P ÷ N* rounded down, **interest** = *T ÷ N* rounded down, for payments 1 … N − 1; the **last payment** takes what is left of each (*P − (N − 1) × part* and *T − (N − 1) × interest*). Payment = principal part + interest. So every remainder lands in the last payment, the parts add up to *P* and *T* exactly, and no part is ever negative.
- Example: ₱100,000.00 at 12% a year add-on, 12 payments: *T* = ₱12,000.00, each payment ₱8,333.33 + ₱1,000.00 = ₱9,333.33, the last ₱8,333.37 + ₱1,000.00 = ₱9,333.37; total ₱112,000.00.
- **Refused** (device and server): a principal smaller than the number of payments (a principal part of 0, *"The amount is too small for this rate and number of payments."*) and a total above the largest safe amount.
- The interest is recorded at confirm exactly as for a declining-balance loan (the scheduled interest of that payment, by the server, same statement, same category and note). Forecast (report 18) reads it the same way.
- The form shows *Interest method* only when a rate is entered; the preview says *add-on* (*11 payments of ₱9,333.33, then ₱9,333.37 (total ₱112,000.00, interest ₱12,000.00, add-on)*). Plan lists show *12% a year · add-on*.

**Extra and early payments** (loan schedules only, any rate or none)

An **extra payment** pays principal on top of the schedule. It is recorded from the plan view (*Extra payment*) as a normal **Payment** transfer from an asset account into the loan, together with an **extra-payment record** that links it to the plan, in **one server call** (all or nothing).

```text
Amount       greater than zero and at most the amount still owed on the schedule (below); "Pay off" fills in all of it
Pay from     an asset account (Cash, E-wallet, Bank) of the wallet; default: the plan's Pay from
Date         default today; the transfer's date
Note         optional, up to 200 characters; default "Extra payment"
```

- **Position:** an extra payment is placed **after the last handled payment**. The server counts the plan's payments that have a transaction on the server (*k*); they must be exactly payments 1 … *k* (*"Record payment X first."* otherwise), the plan must not be completed, ended or paid off, the wallet must not be archived, and the plan must be a loan schedule. On the device the button is disabled while this device has a queued confirmation of the plan (*"Sync the queued payments of this plan first."*).
- **Still owed on the schedule** after *k* payments = the balance after payment *k* (the principal when *k* = 0) minus the extra payments already placed there. Interest is not part of it.
- **Recalculation rule: keep the term, lower the payment.** From payment *k* + 1 the rest of the schedule is recalculated from the new balance *B* over the **same remaining payments** *n* = *N − k*; payment numbers and dates never change.
  - Declining balance: a new level payment from *B*, the rate and *n* by the formula above (half up, remainder on the last payment).
  - No rate: *B* is split into *n* equal parts rounded down, the rest on the last.
  - Add-on: *B* is spread over the *n* payments the same way; the **interest of each remaining payment is unchanged** (add-on interest is on the original principal).
  - Several extra payments are applied in the order recorded. The schedule is still computed from stored numbers only (principal, rate, method, count and the extra payments' position and amount), identically on the device and the server.
  - Refused when the rest could not be spread (a part below one minor unit: *"After this extra payment the rest is too small to spread over the remaining payments. Pay it all off or pay less."*).
- **Early payoff:** an extra payment equal to the whole amount still owed. Every later payment becomes ₱0 and **is no longer due** (*Paid off* in the plan view); no further interest is scheduled or recorded (no interest for the part of a month before the payoff, and add-on interest not yet charged is not charged). The plan is **Paid off** (counts as completed). An extra payment above the amount still owed is refused.
- The dialog shows the amount still owed, *Pay off* and a preview: *"Then 6 payments of ₱5,120.40, then ₱5,120.43 (interest ₱1,234.56 less than before)."* (interest compared over the whole schedule; no interest clause without a rate) or *"This pays off the loan. The 7 remaining payments are no longer due."*
- **Permissions:** any current member may record an extra payment (like confirming a payment). It needs a connection and is never queued. The transfer's `created_by` is the person recording it (a transfer has no payer).
- **The transfer is locked** while its extra-payment record exists: its amount, type, accounts and date cannot be changed (*"This transfer is an extra payment of a loan schedule, so its amount, accounts and date can't change. Delete it to undo the extra payment."*); its note can be changed. **Deleting the transfer deletes the extra-payment record** and the schedule goes back to what it was without it, **unless a later payment** (number above *k*) is already recorded: then the delete is refused (*"Delete the payments recorded after this extra payment first."*), because their interest was recorded from the recalculated schedule. Offline, a refused edit or delete becomes **BLOCKED** with that message (section 14), never dropped. A whole-wallet delete removes both.
- **Deleting the plan** deletes its extra-payment records and keeps their transfers (plain transfers afterwards), like every other plan transaction.
- **Pending confirmations from another device:** a queued confirmation that reaches the server after an extra payment is recorded with its link and the **recalculated** interest of that payment (the amount the person entered is kept as entered). After a payoff it is still recorded with its link and no interest, never dropped; the loan then shows a balance in credit that the person can correct.
- **Where it shows:** the transaction list labels the transfer *Extra payment · Car loan*; the plan view lists extra payments (*Recorded* with the local day they were recorded, and the amount) after the payment they follow, and the plan list shows *Paid off* for a paid-off plan and the next payment's amount; *Remaining* (*₱X left*), Dashboard *Upcoming & due*, notifications, *Installments: ₱X left* and the Forecast (report 18) all use the recalculated schedule, so a ₱0 payment is never due, listed or forecast.
- **Export:** each plan's interest method, and per wallet a `loan_extra_payments` list with only `id`, `plan_id`, `transaction_id`, `after_payment`, `amount_minor`, `created_at` and `created_by` (`null` for a former member).

**Not in this slice:** interest for the part of a month before an extra payment or payoff, rebates by other rules (rule of 78), extra payments on card installments, offline extra payments, and changing an extra payment's amount (delete it and record it again). Shortening the term and the undo-payoff safety rule are in *Loan safety and shortening the term* below.

### Loan safety and shortening the term

Two additions to extra payments on loan schedules. Everything above stays as it is unless named here.

**Shorten the term instead of lowering the payment** (a choice per extra payment)

- The extra-payment dialog asks *After this payment*: **Lower the payment** (the default; the rule above) or **Shorten the term** (keep the payment, fewer payments). The choice is stored with the extra-payment record (`term_mode`: `lower` or `shorten`; every extra recorded before this slice is `lower`) and is **fixed** like its amount (to change it, delete the transfer and record it again). It is not shown for a payoff (an amount equal to all that is owed), where it changes nothing; a payoff is stored as `lower`. The plan view labels each extra payment with its effect: *Lowers the payment*, *Shortens the term*, or *Pays off the loan* for the payoff (the last extra payment of a paid-off loan; the stored value stays `lower`).
- **Shorten the term:** from payment *k* + 1 the payment stays what it was just before the extra payment (declining balance: the level payment *A*; no rate or add-on: the principal part), and the loan simply needs fewer payments. Payments keep that amount until the balance runs out; the **last payment** repays the whole rest (declining balance: the rest plus that month's interest, rounded half up as always; no rate or add-on: the rest of the principal, plus the add-on interest of that payment), so it is the same or smaller. It can never be later than the payment that was the last one before. Payment numbers and dates never change; payments after the new last one become ₱0 and are **not needed** (*Not needed* in the plan view): never due, listed, notified or forecast, and no interest is scheduled or recorded for them.
  - Declining balance, exactly: going forward from payment *k* + 1 with the current level payment *A*, a payment *j* is the last one when it is the current last payment or when *balance + its interest ≤ A*; every earlier one pays *A*.
  - No rate or add-on: with principal part *p*, the number of payments still needed is *balance ÷ p* rounded **up** (at most the payments still in the term); each pays *p* except the last, which takes the rest.
  - **Add-on interest when the term shortens:** each payment that is still due keeps its scheduled flat interest (nothing is refunded or reduced on them); payments that are no longer needed carry no interest. This is the same rule as a payoff (add-on interest not yet charged is not charged).
  - Shortening can leave a single payment (*"This leaves 1 payment of ₱X."*).
- **Mixed choices:** extra payments are still applied in the order recorded, each with its own choice. *Lower the payment* spreads the balance over the payments **still in the term at that moment** (after an earlier shortening, the shortened term); *Shorten the term* keeps the payment **in force at that moment** (after an earlier lowering, the lowered payment). The device and the server compute the same schedule from stored numbers only (principal, rate, method, count, and each extra payment's position, amount and choice).
- A plan whose term was shortened is **completed** when every payment up to its new last one is handled (*Completed* in the plan list, not *Paid off*). Its progress counts the payments still in the term (*₱X left · 3 of 9 payments*), and the plan view says *Term shortened: the last payment is payment 9 on Sep 15, 2027.* Labels elsewhere keep the plan's numbering (*payment 3 of 12*, *Interest · payment 3 of 12*). An extra payment on a plan with nothing left to pay is refused (*"Every payment of this plan is already recorded."*).
- **Preview before saving**, for the choice made: *"Then 5 payments of ₱8,884.88, then ₱1,234.56. 3 fewer payments: the loan ends with payment 9 (interest ₱1,234.56 less than before)."*; when nothing is shortened (the rest still needs every payment) the *Lower the payment* wording is not used and the dialog says *"The term stays the same: the rest still needs every remaining payment."*
- A queued confirmation of a payment that is no longer needed (made on another device before the term was shortened) is still recorded with its link and no interest, never dropped, like after a payoff.
- **Export:** `loan_extra_payments` gains `term_mode` (eight fields).

**Undo-payoff safety**

Deleting an extra payment's transfer undoes it and recalculates the schedule. While a loan is **paid off**, deleting an **earlier** extra payment (one applied before the payoff) would silently re-open the loan, so:

- **The server refuses it** (*"This loan is paid off. Delete the payoff payment first."*). Only the **payoff** itself (the last extra payment in the order applied, which brought the balance to 0) can be deleted while the loan is paid off. Once it is deleted the loan is open again and the earlier ones can be deleted as before (still refused while a later payment is recorded). A whole-wallet delete and deleting the plan are unchanged.
- **Deleting the payoff asks first, naming the effect:** *"This loan will no longer be paid off: 6 payments of ₱8,884.88, then ₱8,884.85 will be due again."* (one payment: *"payment 12 of ₱X will be due again"*).
- **Every other extra payment** delete also names its effect before it is confirmed: *"Deleting it undoes the extra payment: then 6 payments of ₱8,884.88, then ₱8,884.85."* (for a shortened term, the payments that come back are counted the same way).
- On the device, the transaction list shows the refusal instead of *Confirm delete* for an earlier extra payment of a paid-off loan (UX only; the server decides). Offline, a delete is queued as before; if the server refuses it, the item becomes **BLOCKED** with that message (section 14), never dropped or rewritten.

**Not in this slice:** changing the choice of a recorded extra payment, shortening the term of a card installment, refunds of add-on interest on payments still due, and a recalculated schedule after a missed payment.

## 9.6 Split mode

In a **Split** wallet (section 5) an expense or an income can be divided between members, the wallet keeps a running balance of who owes whom, and members record **settlements** when they pay each other back. A split changes **only** these member balances: account balances, budgets, events, reserved funds, income plans, Reports and the Dashboard keep counting the full amount, exactly as in a Shared Log wallet.

**What can be split**

- **Expenses and incomes.** Transfers are never split. Changing a transaction's **type** (expense to income, income to expense, or either to transfer) **removes its split**; for an expense or income a new split can be set in the same edit.
- **Direction.** A split **expense** means each other participant owes the **payer** their share (the payer spent money for them). A split **income** means the person who **received** it (*Received by*, section 9.1) owes each other participant their share (they hold money that is partly the others'). *Bella received ₱1,000 rent split equally with Alice* means Bella owes Alice ₱500. In this section "payer" means *Who paid* for an expense and *Received by* for an income.
- **Participants** are one or more of the wallet's **current members**, each at most once. The payer (section 9.1) may or may not be a participant (*Bella paid for Alice* is a split with Alice only; *Bella received this for Alice* is an income split with Alice only).
- **Methods**, one per expense:
  - **Equal**: the amount divided equally among the participants.
  - **Exact**: an amount per participant; they must add up to the transaction amount exactly.
  - **Percentage**: a percentage per participant with up to two decimals; they must add up to exactly 100%.
- **Stored shares.** Every split is stored as one share per participant in **integer minor units**, plus its method (and the percentages for Percentage) for display and editing. Shares always add up to the transaction amount and are never negative. Equal and Percentage shares are rounded down to the centavo; the **leftover centavos go to the payer's share** when the payer participates, otherwise to the first participant by display name. Nothing is ever dropped. Examples: ₱100.00 equal among 3 with Alice paying and participating → Alice ₱33.34, others ₱33.33; ₱0.01 equal among 2 → payer ₱0.01, other ₱0.00.
- **Unsplit expenses and incomes** count fully as the payer's own spending or income and have no effect on balances.

**Where a split is set**

- The add and edit **transaction form** has a *Split* section in a Split wallet for an expense or an income: *Split equally*, *Exact amounts*, *Percentages* and *Not split*. A **new expense** starts as *Split equally* among all current members; a **new income** starts as *Not split*. The section shows each participant's share as it will be stored, and the leftover rule; for an income it says that the person receiving it owes the others their shares.
- **Recurring confirm** pre-fills the *Split* section from the rule's split template (section 9.3); a rule without one starts as *Not split*.
- **Other flows** that record a new expense through the add-expense form show the same *Split* section in a Split wallet, starting as *Split equally* among all current members: wishlist *Mark bought* (section 9.4), *Spend from fund* (section 12.3, including a wishlist purchase from a fund), **voice add** (what was heard pre-fills the amount; the split follows the amount in the form) and *Pay in installments* on a new card purchase (section 9.5, where the fee follows the purchase's split) and confirming a card **interest charge** (section 7.2). Each can be changed to another method or *Not split* before saving. The links, caps and checks of those flows are unchanged, and each counts the full amount wherever it did before.
- **Convert to installments** (section 9.5, path 2) has a *Split* section for the fee that starts from the converted expense's split.
- Incomes recorded by **voice add** start as *Not split* like any new income; a recurring income rule's confirm pre-fills from its template (section 9.3).
- Never split: installment and loan payments and wishlist funding and withdrawals (they are transfers).
- Editing an expense or income keeps its split unless its type changes. Changing the amount recomputes Equal and Percentage shares; for Exact the form asks for new amounts before saving. Changing the payer recomputes where leftover centavos go.
- An edit that leaves the split unchanged is allowed even if a participant has since left (the same rule as the payer, section 9.1). Setting or changing the split requires every participant to be a current member.
- In a Shared Log wallet the form has no *Split* section; an existing split is kept on edit unless the user removes it (after the mode was turned off).
- Who may set or change a split is who may edit the transaction (section 6.1).

**Balances**

Each member's **net balance** in the wallet, in integer minor units:

```text
net = (shares of split expenses they paid that belong to others)
    − (their shares of split expenses others paid)
    − (shares of split incomes they received that belong to others)
    + (their shares of split incomes others received)
    + (settlements they paid)
    − (settlements they received)
```

A positive net means the member **is owed**; negative means they **owe**. The nets of all members, current and former, add up to zero.

- **Suggested payments:** the minimal list of payments that brings every net to zero, computed by repeatedly matching the largest debtor with the largest creditor (ties broken by display name, then user id), shown as *Bella pays Alice ₱X*.
- **Former members** keep their balance and are shown as *Former member* (numbered *Former member 1, 2…* when more than one, section 6.5). A **deleted account's** shares and settlements are anonymized (section 17.2): they are shown together as *Deleted account*, still count in the other members' nets, and appear in no suggestion because nobody can settle with them.
- **Pending outbox items** count, as Budgets count them (section 14), with the note *Includes changes not yet synced*. BLOCKED and CONFLICT items do not count.

**Between two members (pairwise)**

Next to the netted figures, the Balances view shows what is open **between each two people**, before netting across the wallet:

```text
pair(X, Y) = (Y's shares of split expenses X paid) − (X's shares of split expenses Y paid)
           + (X's shares of split incomes Y received) − (Y's shares of split incomes X received)
           + (settlements X paid Y) − (settlements Y paid X)
```

A positive pair means Y owes X; negative means X owes Y; zero is *Settled*. Everything is in integer minor units, from the same projected splits and settlements as the nets (pending outbox items count, BLOCKED and CONFLICT do not). For every member, the sum of their pairs equals their net. A share where the payer is the participant counts in no pair.

- **Listing.** *Between you and…* lists the user's own open pairs (*You owe Bella ₱X* / *Bella owes you ₱X*), largest first, ties by display name. *Between others* is a collapsed section with the remaining open pairs (*Carl owes Bella ₱X*). Pairs that are zero are left out; a section with none says *Nothing open*. Members can already read every split and settlement (section 6.1), so no new data is shown.
- **Former members and deleted accounts** appear in pairs with the same labels as in the net list. A pair with *Deleted account* is shown but has no *Settle up*, because nobody can settle with it.
- **Settle up per pair.** Each open pair has *Settle up*, pre-filled with payer, receiver and the pair amount, for the people who may record that settlement (payer, receiver or owner). It uses the same dialog and rules as other settlements: it needs a connection, it is never queued, and the amount can be changed. The suggested payments stay as they are; settling a pair can leave a different suggested list.
- **Detail.** Opening a pair lists what makes up its amount, newest first: each split expense and split income between the two (date, its note, else its category, else *Split expense* / *Split income*, the word *Income* on an income, and the share that counts for this pair, with the direction) and each settlement between them (date, *paid*, amount). Transactions and settlements involving other people are not listed there.

**Settlements**

- A settlement records *payer → receiver, amount, date, optional note* (amount > 0, note up to 200 characters, payer ≠ receiver, both current or former members of the wallet). On its own it changes only the two nets; no account, balance, budget, event or report changes, because the money changed hands outside the wallet's accounts. A settlement can instead be recorded **with a transfer** (below) when the money moved between two of the wallet's accounts.
- **Settle up** prefills from a suggested payment; amount and date can be changed. A settlement larger than the suggestion is allowed and turns the balance around.
- **Who:** the payer or the receiver records it, or the owner for any two members (also when one of them has left). The recorder or the owner deletes it. There is no edit: delete and record again. Settlements need a connection and are never queued. They are allowed while the wallet is archived (section 5).
- The server sets `created_by` and checks wallet membership, the parties and the amount.

**Settlements with a transfer**

When the repayment moved money between two accounts (for example Alice's GCash → Bella's BPI), the settlement can be recorded together with that transfer: a **new** transfer recorded in the same call, or a transfer **already recorded** that is linked to it. The two accounts belong to **one** wallet: this wallet, or another wallet the recorder is a member of (*Transfer in another wallet* below). The **settlement's** transfer never moves money between two wallets (an ordinary transfer may, section 10.1, but it can never be a settlement's transfer).

- **Opt-in.** *Settle up* has *Also move money between accounts*, **off** by default. Turned on, it asks for the **Wallet** of the transfer (this wallet, pre-selected; or another active wallet the user is a member of) and **New transfer** or **Already recorded**. A new transfer needs **From account** and **To account**: two different accounts of the chosen wallet, nothing pre-selected. The same account rules as an ordinary transfer apply (section 10); a transfer into a credit account is a *Payment* (section 7.1). Accounts of a wallet the user is not a member of, and of an archived wallet, are never offered and the server refuses them.
- **One record, one call.** The settlement and its transfer are written by **one server call**: both exist or neither does. The transfer has the settlement's amount, date and note, no category, no payer, is never split, and its `created_by` is the person who recorded the settlement. The settlement id is generated on the device, so a retry after a lost response records nothing twice; the same id with different inputs is refused.
- **Who** is unchanged: whoever may record the settlement (payer, receiver, or the owner) may record it with a transfer. Any member may already record a transfer between the wallet's accounts, so no new permission is given.
- **Figures.** The settlement changes the two nets, pairs and suggestions exactly like any settlement. The transfer counts exactly like any transfer: it moves the two account balances, the wallet's Net Worth does not change (both accounts are in the wallet; Total Balance and Owed move only when one of them is a credit account, section 8.1), and it is never spending or income. Budgets, events, reserved funds, income plans, Reports, notifications and the Dashboard otherwise count it as they count any transfer and settlement.
- **Shown as.** The settlement history shows the accounts (*Alice paid Bella ₱500 · GCash → BPI*). In the transaction list and details the transfer is labelled *Settlement* (for example *Settlement · GCash → BPI*) and shows who paid whom.
- **Locked together.** The transfer cannot be edited or deleted on its own: its details have no *Edit* or *Delete* and say *Delete the settlement in Balances to remove this transfer*. The server refuses a direct edit or delete with MW024. **Deleting the settlement deletes its transfer** in the same statement; the confirmation names the transfer (*This also deletes the transfer GCash → BPI ₱500*). There is still no edit: delete and record again.
- **Archived wallet.** Recording a settlement with a transfer (new or linked), or deleting a settlement whose transfer is deleted with it, is a transaction write and is refused while **the settlement's wallet or the transfer's wallet** is archived (MW002). The toggle is not offered in an archived wallet, and an archived wallet is not offered as the transfer's wallet; plain settlements stay allowed (section 5).
- **Online only.** Like every settlement it needs a connection and is never queued, also when linking a transfer already recorded. An edit or delete of the transfer queued earlier on a device that did not yet know it was linked becomes **BLOCKED** at sync with *"This transfer belongs to a settlement. Delete the settlement in Balances instead."*: never retried or dropped.
- **Account deletion** anonymizes the settlement as today and the transfer's creator like any transaction (section 17.2); the link stays. A whole-wallet delete removes both when they are in the same wallet (for another wallet, below).

**Transfer in another wallet**

When the money moved between accounts the two people keep in another wallet (for example a *Trip* Split wallet settled from accounts in *Household*), the transfer is recorded in **that** wallet and linked to the settlement in this one. Each wallet stays its own authorization boundary: the settlement belongs to this wallet and follows its rules, the transfer belongs to the other wallet and follows its rules.

- **Who:** someone who may record the settlement here (payer, receiver or owner) **and** is a current member of the other wallet. Both wallets must be active, and the two accounts must both belong to the other wallet. Someone who is a member of only one of the two wallets can neither record nor link one; the server refuses with the same message as for an unknown account, so another wallet is never revealed. Both wallets use the same currency (only PHP today); the server checks it.
- **Figures.** The settlement changes this wallet's nets, pairs and suggestions; the transfer moves the two account balances of the other wallet and counts like any transfer there. Neither wallet's Net Worth changes.
- **What members see.** A member of both wallets sees the accounts and wallet (*Alice paid Bella ₱500 · GCash → BPI · Household*). A member of this wallet only sees *· transfer in another wallet*, with no account or wallet name. In the other wallet's transaction list the transfer is labelled *Settlement*; a member of both wallets also sees who paid whom, named as in the settlement's wallet, followed by that wallet's name (*Settlement · Bella paid you · Household*), a member of that wallet only sees *Settlement · from another wallet* and no names. Its details say *This transfer belongs to a settlement in another wallet. It can only be removed by deleting that settlement.* The lock (MW024) is the same for everyone, the other wallet's owner included.
- **Deleting the settlement** is allowed to the recorder or this wallet's owner, as for any settlement. Its transfer is deleted with it **only when that person may delete the transfer in its own wallet** (they recorded the transfer, or they own that wallet, and are still a member of it); otherwise the transfer is **kept** there as an ordinary transfer, no longer locked, and the members of that wallet can edit or delete it as usual. The confirmation says which: *This also deletes the transfer GCash → BPI ₱500 in Household* or *The transfer in another wallet is kept as an ordinary transfer*. When the transfer is deleted, its wallet must be active (MW002).
- **Deleting a wallet.** Deleting the settlement's wallet keeps the transfer in the other wallet as an ordinary transfer. Deleting the transfer's wallet removes the transfer and keeps the settlement as a plain settlement. Nothing else changes in the wallet that remains.

**Linking a transfer already recorded**

When the transfer was recorded before the settlement (for example as an ordinary transfer from the transaction form), *Already recorded* links it instead of recording a second one.

- **Which transfers.** The dialog lists the chosen wallet's transfers with **exactly the settlement's amount**, newest first (the 50 most recent), that are saved on the server, have no pending outbox item on this device, are not linked to a settlement yet, and are not an installment or loan payment, wishlist funding or withdrawal, a recurring occurrence (those already belong to something) or a transfer to another wallet (section 10.1). Each shows date, accounts and note. Only transfers the user may change are listed: those they recorded, or any transfer of a wallet they own.
- **The settlement takes the transfer's date** and amount. Its note is the settlement's own (optional); the transfer's note is not changed. Nothing else about the transfer changes; from then on it is locked exactly like a transfer recorded with the settlement.
- **Who:** whoever may record the settlement, who may also edit the transfer in its own wallet (its recorder, or that wallet's owner; for another wallet also a current member of it). The server checks the amount, the type, that it is not linked yet (a transfer belongs to at most one settlement) and the links above, and refuses otherwise. One server call records the settlement and the link: both or neither, with the same device-generated settlement id and retry rules as a new transfer.
- **Deleting** the settlement deletes the linked transfer under the same rules as above (so a transfer recorded before the settlement is deleted with it when the person deleting may delete it; the confirmation names it).
- A device that has the transfer open may not know it was just linked until its transaction list reloads; an edit or delete from there is refused by the server (MW024), and a queued one becomes BLOCKED as above.

**Switching modes**

- Turning Split **on** splits no existing expense or income; older ones can be split by editing them.
- Turning Split **off** stops new splits. Existing splits, balances, suggestions and settle up remain visible and usable until the wallet is deleted.

**Where it is shown**

- **Dashboard:** in a Split wallet, or any wallet with a split or settlement, a *Balances* card shows the user's own position (*You owe ₱X* / *You are owed ₱X* / *All settled up*) and opens the Balances view.
- **Balances view:** every member's net, the suggested payments with *Settle up*, what is open between two members (*Between you and…*, *Between others*) with *Settle up* and a detail per pair, and the history of settlements (newest first) with delete where allowed.
- **Transaction list and details:** a split expense or income is marked *Split · 3 people*; its details list each participant's share.
- **Reports:** *Spending by member* and *Income by member* have a *Whose share* view (section 13.1, report 12); Income vs spending and the category reports have a *My share* view by the user's stored shares (report 13); *My share* of Net Worth adds the user's split balance at each month-end (report 14), and *My share* of the Forecast counts the user's stored shares and split templates (report 18). Settlements are never counted as spending or income.
- **Notifications:** a *Splits* group tells the user what they owe or are owed, about settlements others recorded with them, and reminds both sides of a balance left open for 30 days (section 16).

- **Income plans** (section 12.4) use the full amount of a split income; the split changes no allocation.

**Old device snapshots.** The split data in the dashboard and reports snapshots now also keeps each split's transaction **type**. A snapshot saved before this change has no types: offline, it is treated like a snapshot without splits (the Balances card shows *Balances need a connection* for that wallet, the split notifications leave it out, and *Whose share* names it and leaves it out) until the next online load, never guessing a direction.

**Not in this slice** (section 25): a transfer amount different from the settlement (also for linking), linking a transfer to a settlement already recorded, and offline settlements.

## 9.7 Receipts

A transaction (expense, income or transfer) can carry up to **5 receipts**: photos or PDFs of a receipt or supporting document. Receipts are evidence only: they change no amount, balance, budget, report or notification.

**Who may do what** (the server enforces it; the UI only mirrors it)

- **View:** every current member of the wallet can view every receipt of the wallet's transactions. Former members, other wallets' members and signed-out users cannot, not even with a file path or an old link.
- **Add and remove:** follows the transaction's rules (section 6.1): the owner on any transaction, a member on transactions they created. A transaction with an anonymized creator (section 17.2) is owner-only. An **archived** wallet is read-only: receipts can be viewed, not added or removed (the owner's wallet delete still removes them, below).
- Who uploaded a receipt is recorded (`uploaded_by`) but gives no extra right; it becomes null when that account is deleted.

**Files**

- Allowed types: **JPEG, PNG, WebP** images and **PDF**. Anything else is refused with *"Use a photo (JPEG, PNG or WebP) or a PDF."*
- **Photos are resized on the device** before upload: longest side at most 2000 px, saved as JPEG. This keeps files small on the free storage tier and drops the photo's embedded metadata (such as location). A photo the browser cannot read (for example HEIC outside Safari) is refused with a plain message, never uploaded as is.
- **Size:** at most **2 MB** per stored file (a PDF over 2 MB is refused: *"This file is larger than 2 MB."*). At most **5 receipts per transaction** and **100 per wallet**; the server refuses more (*"This transaction already has 5 receipts."* / *"This wallet has reached its 100 receipts."*).
- Files are kept in a **private** storage bucket, never public. They are opened through **short-lived signed links** (60 seconds) requested at the moment the user opens them.

**Where**

- **Edit dialog:** a *Receipts* section lists the transaction's receipts (thumbnail for a photo, *PDF* for a document, with size and date), with **Open**, **Remove** (asks to confirm) and **Add receipt** (camera or file picker). Receipt changes are saved at once, separately from *Save Changes*, and the section says so.
- **Transaction list:** a transaction with receipts shows a **Receipts · N** button that opens the same list for every member, with Add and Remove only for those allowed.
- **Online only.** Receipts need a connection: offline the section and the button are hidden and the Edit dialog says *"Receipts need a connection."* A transaction that has not synced yet cannot get a receipt (*"Sync this transaction first, then add a receipt."*). Uploads are never queued in the outbox.
- **While adding** a transaction (section 9.7.1, below).

### 9.7.1 Receipts while adding a transaction

The add form (a new expense, income or transfer, including a recurring confirmation, *Mark bought*, *Spend from fund*, an interest charge, an installment payment and a card purchase paid in installments) has an optional **Receipts** section with **Add receipt** (camera or file picker). The financial write always comes first: a receipt never blocks, delays or undoes saving the transaction.

- **Picking:** up to **5** files. Each file is checked and prepared on the device when it is picked (type, photo resized to JPEG, 2 MB), so a refused file shows its message before Save. Picked files are listed (*Photo* or *PDF*, size) with **Remove**, which needs no confirmation because nothing is stored yet. While a file is still being prepared (*Working…*) the save button is disabled and says *Preparing receipts…*, so a file is never left out of its save. A file that finishes after the list was cleared (a save or a dismissed confirmation) is dropped, never added to the next transaction. They stay with a half-typed transaction when the form is closed, like its other values, and are cleared after a save or when an unsaved confirmation is dismissed.
- **Offline:** the picker works offline too. While the device is offline the section says *"Kept on this device and uploaded once this transaction syncs."* (online it says *"Uploaded after the transaction is saved."*). If this device cannot store anything offline (IndexedDB unavailable), the old note and no picker are kept: *"Receipts need a connection. Add them from Edit once this transaction has synced."*
- **On Save:** the transaction is saved first (the usual online or queued path, section 14). Only when the **server has the transaction** (saved online) are the files uploaded to it, one by one, under the same rules, limits and checks as Add receipt in Edit (the creator may always add to their own transaction; the server enforces the 5 / 100 limits). For a card purchase paid in installments the receipts go to the purchase, after the plan is created.
- **A receipt that fails** (server refusal, wallet limit, lost connection) leaves the transaction saved and the other receipts added. The notice says how many were added and why the others were not, e.g. *"Saved. 1 of 2 receipts was not added: This wallet has reached its 100 receipts. Add it from Edit."*
- **Queued instead of saved:** when the transaction is queued in the outbox (offline, or the connection dropped while saving), the picked files are **kept on this device** until it syncs, then uploaded (section 9.7.2). The notice says *"Saved to device · Pending sync. 2 receipts kept on this device: they upload once this transaction syncs."* When they cannot be kept, it says so and why, e.g. *"… The receipts were not kept: This device is out of storage space. Add them from Edit once this transaction has synced."* A picked receipt is never dropped without a notice.
- Editing a saved transaction is unchanged: its receipts are managed in the Edit dialog's *Receipts* section above.

### 9.7.2 Receipts kept on the device until sync

Receipts picked for a transaction that was **queued** (section 9.7.1) wait on the device and are uploaded once the server has the transaction. No server change: the upload is the same *Add receipt* call with the same rules, limits and RLS. Rules (auto-picked, recommended):

- **Storage:** a separate IndexedDB store next to the outbox, one record per file: a client receipt id (also the server receipt id, so a retry after a lost response never adds it twice), the user, wallet and transaction ids, type, size, the prepared file's bytes, created time, status (*Waiting* or *Not uploaded*), attempts and the last error. The files of one save are kept together or not at all.
- **Limits:** the server's limits are checked before keeping: the 4 types, 1 byte to 2 MB each, at most 5 per transaction. A device cap of **25 MB** of waiting receipts per user. Over a limit, out of storage space (quota) or any storage error: none of that save's files are kept, the transaction stays queued and the notice says why (*"This device is out of storage space."*, *"This device already holds 25 MB of receipts waiting to upload. Let them upload first."*).
- **When they upload:** in the same sync run as the outbox, right after it, only while online and only for the user the run is for. A receipt waits while its transaction's queued **create** is still in the outbox (in any status); a queued edit or delete of a transaction already on the server does not hold it back. Oldest first, one at a time; each success removes the file from the device and reloads the page's receipts.
- **Retry and backoff:** a lost connection or a temporary server error stops the run and the receipt waits for the next sync trigger (app start, back online, a new queued save, a finished sync), never a timer loop. After **5** failed automatic attempts, or at once for a refusal (type, size, 5 per transaction, 100 per wallet, archived wallet, not allowed, transaction no longer there), the receipt becomes **Not uploaded** and stays on the device.
- **Not uploaded:** the Transactions page of that wallet shows *"Receipts not uploaded (N)"* with one line per file (*Photo* or *PDF*, size, the reason) and **Retry** (back to *Waiting*, attempts reset, sync starts) and **Discard** (asks *"Remove this receipt from this device? It was not uploaded."*). The header sync badge counts them as a sync issue and waiting ones as pending.
- **On the row:** a queued or synced transaction with receipts on this device shows *"2 receipts on this device · upload after sync"* (queued) or *"· waiting to upload"* (synced, not uploaded yet).
- **Transaction BLOCKED or CONFLICT:** its receipts keep waiting with it. Dismissing the warning of a never-saved create turns them **Not uploaded** with *"The transaction was not saved, so this receipt could not be added."*: the user retries or discards, nothing is dropped silently.
- **Deleted before sync:** deleting a transaction (queued or saved) removes its receipts from this device; the delete confirmation says *"Its N receipts on this device will be removed too."* A delete that is refused keeps them.
- **Users:** records are scoped by user. Only that user's session lists, counts or uploads them, re-checked before each upload; another user on the device never sees them. Like outbox items (section 14) they are **kept across sign-out** and upload when the same user signs in again. This is the **user's choice** (2026-12-11), over purging at sign-out: the files belong to a pending change and cannot be fetched again, so a purge would drop a picked receipt, silently when the sign-out comes from another tab or an expired session. Account deletion is refused while any are on the device (*"Sync or discard pending changes first."*). A wallet delete or archive is not blocked: its waiting receipts then become *Not uploaded* with the server's reason.

**What happens to the files when something is deleted** (no file is left behind, nothing is deleted without being shown)

| Deleted | Rule |
|---|---|
| A receipt | The file is deleted first, then its record. The server refuses to delete a record while its file still exists, so a file never loses its record. |
| A transaction (online, or later when a queued delete syncs) | The delete confirmation says *"Its N receipts will be deleted too."* The receipts are detached at once and can no longer be opened; the next time a member of the wallet opens Transactions online, their device deletes the detached files and records. Until then they stay private to current members. |
| An account | Unchanged: an account with transactions cannot be deleted (section 7), so its receipts are handled by the transaction rule. |
| A wallet | The confirmation says the receipts are deleted too. The owner's device deletes all the wallet's receipt files and records first, then the wallet. The server refuses to delete a wallet that still has receipt records (*"Receipts were added while deleting. Try again."*), so no file is left without a wallet. |
| The user's account (section 17.2) | Wallets deleted with the account lose their receipts the same way, before the account is deleted. In wallets the user only leaves, their receipts stay with the transactions and `uploaded_by` becomes null. |
| A member leaves or is removed | Their receipts stay with the wallet; they lose access with their membership. |

Receipts are part of the **data export** (section 17.1): their details in the JSON file, and the files themselves through **Download receipts**, a ZIP built on the device. The wallet-delete and account-delete dialogs suggest exporting and downloading receipts first.

---

# 10. Transfers

Transfers move money between accounts.

Example:

```text
BPI → GCash
```

A transfer:

- Reduces source account balance
- Increases destination account balance
- Does NOT count as spending
- Does NOT count as income
- Does NOT affect category spending totals
- Has no payer

A transfer into a credit account is labelled **Payment** (section 7.1). A transfer recorded with or linked to a split settlement (of this or another wallet) is labelled **Settlement** and can only be removed by deleting that settlement (section 9.6). A payment confirmed from an installment plan carries the plan link (section 9.5) and is still a transfer in every rule and figure.

The UI should clearly distinguish transfers from expenses.

A transfer between two accounts of **different wallets** is a *transfer to another wallet* (section 10.1). Every other transfer in this document has both accounts in one wallet.

## 10.1 Transfer to another wallet

A **transfer to another wallet** moves real money from an account of one wallet to an account of another wallet the same person belongs to (for example *GCash* in *Household* → *BPI* in *Trip*). It is recorded from the normal transfer form, and each wallet keeps its own row so that each wallet stays its own authorization boundary (section 18).

**Recording**

- **Form (phone first).** The transfer form has a full-width **To wallet** choice between *From account* and *To account*. It is **This wallet** by default; the other choices are the user's **other active wallets** they are a current member of, by name. The choice is hidden when the user has no other such wallet. Picking another wallet reloads *To account* with that wallet's accounts (never this wallet's); *From account* stays this wallet's. Date, amount and note are as for any transfer. Below the choice, the form says *Needs a connection. The amount, date and note are visible to members of both wallets.* and, while offline, **Save** is disabled with *Connect to move money to another wallet.* On a tablet or desktop the choice sits in the same order; tap targets stay at least 44 px.
- **Who:** a current member of **both** wallets (Owner or Member in each; no other role is needed). Both wallets must be **active** (MW002 otherwise) and use the **same currency** (only PHP today); the server checks both. Someone who is a member of only one of the two wallets is refused with **the same message as an unknown account**, so another wallet and its accounts are never revealed.
- **Accounts:** one account of this wallet and one account of the other wallet, different wallets by definition. The other transfer rules apply (section 10): amount greater than zero, an asset or credit account on either side. A credit card or loan can be the source (*Loan → account* borrowing, section 8) or the destination (a **Payment**, section 7.1).
- **One server call.** The call writes **both rows and the link** or nothing. The link id is generated on the device, so a retry after a lost response records nothing twice; the same id with different inputs is refused. The server sets `created_by` to the caller on both rows, never a client-supplied value, and checks membership of both wallets itself.

**Stored as two linked rows**

- Each side is an ordinary **transfer** row (`type` = `transfer`) in its **own** wallet, on that wallet's account: the **out** side is on the source account in the sending wallet, the **in** side on the destination account in the receiving wallet. Each side has `wallet_transfer_id` (the link) and `wallet_transfer_leg` (`out` or `in`), set at creation and never changed. A side has **no destination account** (the other side's account is reached through the link), no category, no payer, no split and no other link.
- A **link table** (`wallet_transfers`: link id, the two transaction ids, the recorder) holds the pairing. Only members of **both** wallets can read it, so it is how a member of both sees the other wallet's name and account; a member of only one wallet reads nothing from it. Each row is protected by its own wallet's rules (section 18).
- Both sides always have the same amount, date and note, and the same version, which the server raises together.
- *Why two rows of type transfer:* the account on each side belongs to its own wallet, so the wallet derivation, account foreign key, account-deletion guard, filters, realtime, exports and RLS keep working per wallet unchanged. The *out* side already counts as a transfer out in every balance rule, and because it is a transfer every income, spending, category, budget, event, split, reserved-fund and payer rule already leaves it out. Only the *in* side needs a new rule in balance code (it adds to its own account, like *Transfers in*), kept in one domain helper so the figures cannot drift.

**Figures**

- It moves both account balances by the amount, one in each wallet, and each wallet's **Total Balance** (asset side) or **Owed** (credit side) and **Net Worth** change as in section 8.1.
- It is **never spending or income**: no budget, category, event, split, payer or income-plan effect, in either wallet. Reserved funds are unchanged except that the account balance moves (an account that falls below its reserve shows over-reserved as for any transfer, section 12.3).
- **Reports:** it is left out of Income vs spending, the category and member reports, Budget performance and Events, like every transfer. **Net Worth** and **Account analysis** use the balances, so the out side appears in *Transfers out* of the sending account and the in side in *Transfers in* of the receiving account. With **both wallets selected** the two sides cancel in Total Balance and Net Worth (the same date on both sides, so they cancel month by month); with one wallet selected the transfer is real money leaving or arriving.
- **Forecast and *Can I afford this?*** start from the account balances, so a recorded transfer to or from another wallet is already in them; it adds no scheduled flow, is not in the usual average, and a *My share* answer treats it like any transfer.
- **Transactions CSV** (report export, section 13.1) lists each side as a row of the wallet it belongs to, with `type` `transfer_out` or `transfer_in`, its own account, an empty `destination_account` and no payer; the other wallet is never named.

**Shown as**

- A member of **both** wallets sees the accounts and the other wallet: out side *Transfer out · GCash → BPI · Trip*, in side *Transfer in · GCash → BPI · Household* (the same *from → to* accounts, followed by the **other** wallet's name). Into a credit account it reads *Payment · GCash → Visa · Household* (section 7.1).
- A member of **only this** wallet sees, on the in side, *Transfer in · from Alice (another wallet)* and, on the out side, *Transfer out · to another wallet · Alice*, with Alice the person who recorded it (a co-member of this wallet, section 6.5; *Former member* when they have left). They never see the other wallet's name or accounts and the link row stays unreadable to them.
- The transaction details show the same labels, and for a member of both the other wallet's name and account, plus *Recorded by*. The list is phone first: the label is one line that wraps, never a horizontal scroll.

**Editing and deleting**

- **Only the person who recorded it**, and **only while they are a current member of both wallets**, may edit or delete it. Owners and other members cannot, in either wallet (not even the owner of the wallet it is in). It is a rule of the pair, not of one row.
- **Edit** changes the **amount, date and note**, on **both sides in one server call**. It is versioned like a transaction update: the call carries the version the editor saw, and if either side changed first the call is refused and nothing is overwritten (the usual *changed elsewhere* message, never a silent overwrite). The accounts and the wallets can **not** be changed: *delete it and record it again*.
- **Delete** removes **both sides and the link in one call**, with a confirmation that names both accounts (*This also removes the matching entry in Trip*). Both wallets must be active (MW002).
- **Direct changes are refused.** An edit or delete of either row through the ordinary transaction calls, from this wallet's transaction list or an old device, is refused by the server with **MW025** (*"This transfer moves money between two wallets. Edit or delete it from its details, online."*). Nothing in the pair can be moved by changing a row's type, account or link; the link fields cannot be written by an edit.
- **When the recorder can no longer act.** If the recorder **leaves or is removed from either wallet**, or **deletes their account** (`created_by` becomes anonymous, section 17.2), the pair **stays exactly as it is and is locked**: nobody can edit or delete it, the owners included, and both balances stay correct. If the recorder becomes a member of both wallets again, they regain control.
- **Wallet deleted.** Deleting one wallet removes that wallet's side with it. The side in the other wallet **stays** (its balance stays correct) and reads *Transfer in · from a deleted wallet* or *Transfer out · to a deleted wallet*. Conservatively it **cannot be edited** any more (there is nothing left to keep in step); the person who recorded it, while a current member of its wallet, **may delete it**, which changes only that account. Nobody else can. The wallet's owner can still delete the whole wallet.
- **Accounts and wallets.** An account that has such a side cannot be deleted while it has transactions, like any account. Account deletion by a person (section 17.2) anonymizes the creator of both sides as for any transaction, and the pair is then locked.

**Not combined with other links (refused by the server and not offered)**

- It cannot be a **settlement's transfer** (new or linked, section 9.6), an **installment or loan payment** or a loan **extra payment** (section 9.5), **wishlist funding or withdrawal** (section 9.4), a **recurring occurrence** (section 9.3), or carry a **receipt** (section 9.7), a **split**, an **event adjustment** or a **reserved-fund link**. A payment toward a card or loan in the other wallet is therefore a plain *Payment* and does not count as that plan's confirmed payment; confirm the plan's payment separately, or record the payment inside that wallet. The existing links on a transfer cannot be added to either side later.
- Changing the `type` of a side, or its account, is refused (MW025).

**Offline.** Recording, editing and deleting need a connection and are **never queued** (section 14). A queued edit or delete of either side made on a device that did not yet know the transfer was linked becomes **BLOCKED** at sync with *"This transfer moves money between two wallets. Edit or delete it from its details, online."* (MW025): never retried or dropped, like a settlement's transfer. Already loaded sides are visible offline from the device's snapshot.

**Realtime.** Each wallet receives the change to its own side through its normal channel; nothing from the other wallet is sent to a member of only one.

**Not in this version** (section 25): recurring transfers between wallets, income plans that transfer, moving an account from one wallet to another, offline queueing, and editing the accounts or wallets of a recorded pair.

---

# 11. Categories

Provide sensible default categories during onboarding.

Examples:

### Food

- Groceries
- Restaurants
- Coffee

### Transportation

- Fuel
- Public Transportation
- Ride Sharing

### Bills

- Electricity
- Water
- Internet
- Phone

### Lifestyle

- Entertainment
- Shopping
- Hobbies

## 11.1 Category kinds

Every category has a **kind**: `expense` or `income`. The kind is set at creation and can never change.

- **Expense categories** are two levels (category → subcategory), as listed above.
- **Income categories** are **flat**: top level only, no subcategories.
- **Default income categories**, seeded into every new wallet and every existing wallet: Salary, Business, Freelance, Gifts, Interest, Other.
- Names are unique within a wallet **per kind** (case-insensitive): an expense "Other" and an income "Other" may both exist. Pickers and filters show the kind wherever both could appear.
- Owners manage categories of both kinds; members can view them (section 6.1). A category that transactions or budgets use cannot be deleted. The same rule already applies to expense categories.

The server enforces category use, not only the UI:

| Transaction type | Category |
|---|---|
| Expense | Required; must be an **expense** category of the same wallet |
| Income | Optional; if set, must be an **income** category of the same wallet |
| Transfer | None |

- Existing income transactions without a category stay valid. Nothing is backfilled.
- Changing a transaction's type in the form clears its category.
- A queued offline transaction that breaks these rules is rejected when it syncs. It is shown as failed and is never changed or dropped silently (section 14).
- Income categories do not affect any balance, budget or Dashboard figure. Monthly Income stays the sum of all income in the month (section 13).

## 11.2 Archived categories and colours

A category that transactions use cannot be deleted (section 11.1), so old categories stay in every picker. **Archive** hides a category from new entries without changing any history. Archive, unarchive and colour are owner-managed, like every other category change (section 6.1). Members see the archived state and the colour.

**Archive**

- A category is **active** or **archived**. Archiving a top-level expense category also hides its subcategories. Unarchiving it restores the subcategories that were not archived on their own. A subcategory can be archived on its own. While its parent is archived, a subcategory shows as archived, and the parent is unarchived first.
- An archived category is left out of every picker for **new** entries: the add-transaction form, quick entry suggestions (recent and last-used categories, voice entry), the budget form and the recurring rule form.
- History is unchanged. Existing transactions, budgets and rules keep their category. Editing a transaction that uses an archived category shows it as the current choice, marked *(archived)*. The person can keep it, or change to an active category, but cannot change back to the archived one afterwards.
- Transaction filters and Reports still list archived categories, marked *Archived*, after the active ones. Figures are unchanged.
- **The server never refuses a transaction because its category is archived.** Archive is a picker rule only, so a queued offline transaction or another device's entry for that category always syncs normally.
- **Archiving is refused** while either of these uses the category, or, for a top-level category, one of its subcategories:
  - a budget for the current month or a later month. Past budgets do not block it. The device checks its local month and the server checks its own date; either one refusing is enough.
  - a recurring rule whose end date has not passed, paused rules included. A rule that has ended does not block it.

  The error names the budget's month or the rule, as the delete error does (section 9.3). Unarchiving is never refused.
- Delete is unchanged. An unused category can be deleted whether it is active or archived.
- Names stay unique per wallet and kind, archived categories included (section 11.1). Adding a name that an archived category already uses is refused with *"An archived category has that name. Unarchive it instead."*

**Colour**

- A top-level category (expense or income) may have an optional colour from a fixed palette of eight: blue, teal, green, amber, orange, pink, purple, grey. It is stored as the colour's name. Each name maps to a shade (a `--c-*` token) with at least 3:1 contrast against the surfaces it sits on. The dark scheme (section 4.1) uses its own tuned shades for the same names, without changing data.
- Subcategories have no colour of their own and show their parent's. The database enforces both rules.
- A category without a colour shows the neutral default. Colour is never the only signal: the name is always shown beside it.
- The colour shows as a small swatch next to the category name on the Categories page, in pickers, in transaction rows, budget rows and Reports category rows.

**Not in this slice:** members creating or proposing categories, icons, and income subcategories (section 25).

---

# 12. Budgets

Users can create monthly budgets.

Example:

```text
Food
₱8,000 / month
```

Budgets support:

- Category
- Wallet
- Monthly limit, which must be **greater than zero**

A budget uses a top-level **expense** category. Income categories cannot have budgets.

Budgets can carry over between months when an owner turns it on (section 12.1).

The owner can add, change and delete a budget offline; the change syncs later (section 14).

Progress is `spent / limit` for the budget's category and month. The **limit** is the budget amount plus any carry-over (section 12.1); without carry-over it is the budget amount.

```text
< 80%           Normal
80% to < 100%   Warning
>= 100%         Exceeded
```

Exactly 100% is **Exceeded**.

Budget alerts are in-app: these indicators, and the notification centre at 80% and 100% (section 16). Push notifications are Deferred.

Important rule:

> Budgeted money must not be silently reallocated to another purpose.

If a user wants to move money between budgets, they must explicitly do so.

## 12.1 Budget rollover

An owner can turn on **Carry over to next month** for a budget. That month's leftover then moves into next month's budget for the **same category**, never to another category.

- **Leftover** of a month = its limit − its spent. It is positive when money is left and negative when the budget was overspent. Both directions carry.
- **Carry-in** of a month = the previous month's leftover, when the previous month has a budget for the same category with rollover on. Otherwise it is 0.
- **Limit** of a month = the budget amount + carry-in.
- **Chaining:** carries chain from month to month while every month in between has a budget for that category with rollover on. A month without a budget for the category, or with rollover off, ends the chain.
- **The setting belongs to each budget** (one category and one month). A new budget starts with the setting of the same category's budget in the previous month, and off when there is none. The owner can change it at any time; members see it but cannot change it. Every budget that existed before this feature is off.
- **Nothing is created automatically.** If a month has rollover on but the next month has no budget for that category, the leftover is not carried. The budget says so:
  - for the current or a future month: *Carries into next month's budget, if one is set*
  - for a past month: *Leftover not carried: no budget in the next month*
- **Status** uses the limit, with the thresholds above. When the limit is zero or below, because carried overspending is at least the budget amount, the budget is **Exceeded** from the start of the month and shows *Over by* the difference. No percentage is shown in that case.
- **Display:** a budget with carry-in shows the amount, the carry (*+ ₱800 carried* or *− ₱300 carried*) and the limit (*Budget incl. carry-over*). The word *Available* is not used, because it is reserved for a deferred concept (section 2).
- **Computed, never stored:** carry-over is always computed from budgets and transactions. Editing or deleting a past expense, or changing a past budget or its setting, updates every later month. Amounts stay in integer minor units, and nothing is rounded.

## 12.2 Events

An **event** is a budget for a set period, such as a trip or Christmas week. Every expense in its wallet dated inside the period counts toward it, and the event has a summary of how the money was handled.

**Fields**

- **Wallet**: exactly one. The event covers every account and category of that wallet.
- **Name**: 1 to 60 characters after trimming.
- **Start date** and **end date**: calendar dates (YYYY-MM-DD), **both included**, end ≥ start. There is no time of day, the same as transaction dates (section 9): no timezone conversion is applied.
- **Event budget**: one total limit, greater than zero, in the wallet's currency.
- **Covers** (optional): chosen **accounts** and/or chosen top-level **expense categories** of the wallet. An empty choice means *all*, so an event with neither covers the whole wallet, as before. A category choice includes its subcategories. A new choice cannot use an archived category; an existing one keeps it (section 11.2). Credit accounts can be chosen, like any account an expense can be paid from.
- **Repeat** (optional): *Every year*, or *every N months* (N from 1 to 12). See *Repeating events* below.
- **Category limits** (optional): at most one per top-level **expense** category, each greater than zero; when the event covers chosen categories, only on one of them. A new limit cannot use an archived category; an existing one keeps it (section 11.2). The category limits are independent of the total; when they add up to more than the total, the event shows the note *Category limits add up to more than the event budget* and nothing is refused.

**No overlap.** Two events of the same wallet cannot share a day. The server refuses a create or an edit whose dates overlap another event in the wallet (an event ending on the day another starts overlaps), safely against concurrent requests, and the error names the other event. So a transaction counts toward at most one event. Events of different wallets are independent.

**Status** is computed from the device's local date (*today*), never stored:

```text
today < start date          Upcoming
start ≤ today ≤ end date    Active
today > end date            Ended
```

**What counts (linking).** Linking is **computed** from the dates, the event's cover and the event's **adjustments** (below); nothing is ever written to a transaction, so changing an event, its adjustments, ending it early or deleting it changes only which transactions count, never a transaction. An expense of the wallet counts toward an event when:

- it was **added** to that event (whatever its date, account or category), or
- it was added to no event, its `date` is between the start and end date (both included), its account and category are covered (a subcategory through its parent), and it was not **excluded** from that event.

So an expense counts toward **at most one** event. Only expenses count: an adjustment on a transaction that is now income or a transfer is kept but ignored, and counts again if it becomes an expense again.

- **Spent** = the sum of those expenses. Income and transfers never count toward it. Income received in the period is shown in the summary on its own and does not offset spending.
- A category limit counts expenses in that category and its subcategories (the same roll-up as Budgets, section 12).
- Progress, status thresholds (Normal < 80% ≤ Warning < 100% ≤ Exceeded) and *Over by* follow section 12, for the total and for each category limit.
- Pending outbox transactions count exactly as Budgets count them (section 14). A transaction recorded offline keeps the date it was given on the device, so after sync it falls in the right event without any re-tagging. Editing a transaction's date, type, account or category moves it in or out of an event, unless it was added to one.

**Adjustments (add and exclude)**

- **Add expense:** an expense of the wallet that does not count toward this event can be added to it, for example a flight paid months before a trip, or one outside the event's cover. If it counts toward another event (by date or added), the confirmation names that event (*This expense counts toward Christmas. Count it toward Trip instead?*); after it, it counts only toward this one.
- **Exclude:** an expense that counts toward the event by its date can be excluded; it then counts toward no event. **Remove** undoes an add (the expense falls back to the date rule) and **Include again** undoes an exclusion.
- An adjustment needs a transaction saved on the server: an expense with a pending outbox item, or with an event choice waiting to sync (below), is shown with *Syncing… adjust it once it is saved* and offers no action.
- Each event keeps its adjustments as a list of (transaction, *added* or *excluded*). The server refuses an adjustment for a transaction of another wallet, an income or a transfer, a second add of an expense that is already added to this event, and an exclusion of an expense that is added to an event. Adding an expense that is already added to another event moves the add in the same call.
- Deleting a transaction or the event removes its adjustments. Changing a transaction never removes them.
- **From the transaction form:** the form also has an **Event** choice for an expense (see *Event in the transaction form* below). It makes the same adjustments with the same server checks.

**Event in the transaction form**

- When adding or editing an **expense**, the form shows an **Event** choice to those allowed to adjust (the owner, or a member the owner allowed), in an active wallet and when the wallet has at least one event, with the wallet's events loaded from the server or, offline, from the events snapshot saved on this device (one saved before adjustments were kept does not offer it). Offline, who may adjust is taken from that snapshot; the server checks it again. It is not shown for income or a transfer, or for a purchase paid in installments (section 9.5). Everyone else sees no choice; the expense follows its date and its existing adjustments as before.
- The choices are: **By date** (no add or exclusion; a hint names the event the expense's date, account and category give, *Counts toward Trip by its date*, or *No event by its date*), **Add to** each event of the wallet (newest start first, with its dates), and **No event**, offered only when the date rule gives an event (it excludes the expense from that event). The hint updates as the date, account and category change.
- Editing starts from the expense's current state on this device (an event choice waiting to sync included): *Add to Trip* when it was added to Trip, *No event* when it was excluded from the event its date gives, else *By date*. When the chosen event differs from the one the expense counts toward now, the hint names that one (*Counts toward Christmas now; saving moves it to Trip*); there is no extra confirmation.
- Saving keeps the transaction first: it is saved exactly as today (through the outbox). Nothing is sent when the choice did not change. A changed choice is **one server call** that sets the expense's event state in one step: *By date* (no add, not excluded from the event its date gives), *Add to* an event (moving an add from another event), or *No event* (no add, excluded from the event its date gives). The call carries the event the date gave on the device and the state the user started from.
- When the transaction reached the server, the choice is sent at once. When the transaction was **queued** (offline, the outbox was not empty, or the server could not be reached), the choice is **queued too**, right after it, and synced after it (section 14); the notice says *Saved to device · Pending sync*.
- If the event change is refused after the transaction was saved, the transaction stays saved and the notice gives the reason (for example *Saved. The event choice was not changed: Only the wallet owner, or a member the owner allowed, can adjust event expenses.*).

**Repeating events**

- An event with *Repeat* offers the owner **Create next** once it has **Ended**, until the next event of the series exists or *Repeat* is turned off. Nothing is ever created automatically.
- *Create next* opens the event form prefilled: the same name, budget, cover, category limits and repeat, with the start date moved by one year or N months (a day that does not exist in the target month becomes that month's last day) and the same number of days. Archived categories are dropped from the prefilled cover and limits with a note. The owner can change anything before saving; overlap is checked as for any event.
- The new event is linked to the one it was created from (its **previous** event). An event has at most one next event. Deleting either end of the link only removes the link; the series is used for the comparison below and for nothing else.

**Comparison with normal spending**

The summary of an Active or Ended event adds **Compared with normal**:

- **Normal** is the wallet's daily average of expenses that the event covers (its accounts and categories) over the **90 days before the start**, leaving out days that belong to another event of the wallet, days before the wallet was created, and expenses that count toward any event. *Usual for N days* = normal daily average × the event's days shown (as in *By day*), rounded down to the centavo.
- Shown for the total and for each top-level category in *By category*: event spent, usual for the same days, and the difference (*₱X more than usual* / *₱X less than usual*). With fewer than 7 baseline days left, it shows *Not enough history to compare* instead.
- **Previous event:** when the event has a previous event in its series, the summary also shows that event's name, dates, budget and spent (total and per category) next to this one's.
- All figures are integer minor units, computed on the device from the same rows and pending outbox items as the rest of the summary.

**Who can do what**

- Owners create events, edit them (name, dates, budget, cover, repeat, category limits), end them early, create the next one and delete them.
- Owners add and exclude expenses (adjustments). The owner can also **allow a member to adjust event expenses**: a per-member switch in the wallet's member list, off by default. A member with it on adds, excludes, removes and includes again for any expense of any event of the wallet, like the owner, but cannot change events otherwise. Removing or leaving ends the permission; rejoining starts with it off; an ownership transfer leaves the former owner without it until it is switched on.
- Members see every event of the wallet, its progress, adjustments and summary, and who may adjust. Former members and non-members see nothing.
- In an archived wallet the owner can still manage events, like its budgets (section 5), and adjustments stay allowed for the owner and permitted members.
- **End now** (an Active event) sets the end date to today. An Upcoming event cannot be ended; it is edited or deleted. Dates of an Ended event can still be edited.
- **Delete** asks for confirmation and removes the event and its category limits only. No transaction is ever changed or deleted.
- Event writes, adjustments and the member permission need a connection, like other non-transaction data (section 14). They are never queued, except the *Event* choice of the transaction form (above). Events, adjustments and the comparison are readable offline from the wallet's saved snapshot.
- Data export and account deletion treat events, their category limits, cover, repeat, previous-event link and adjustments like budgets (sections 17.1, 17.2). Adjustments and the permission carry no creator.
- An account or category in an event's cover cannot be deleted; the error names the event (the same as a category limit).

**Where it is shown**

- The Budgets tab has two views: *Monthly* (sections 12 and 12.1) and *Events*. The Events view lists the wallet's events grouped Active, Upcoming, Ended (newest first), each with its dates, status, budget progress, its cover (*All accounts and categories* or the chosen names), *Repeats every year* / *every N months*, and *Create next* where offered.
- **Event page:** besides the summary, an **Expenses** list of every expense that counts (newest first, *Added* marked), the **Excluded** list, and *Add expense* (a picker of the wallet's expenses month by month, default the month before the start, with search by note and category; each one that counts toward another event names it). Exclude, Remove and Include again are on each row for those allowed to adjust.
- **Transaction details** of an expense show *Event: Trip* (*added* when added) or nothing.
- **Compare events:** the Events view offers **Compare events** when the wallet has at least two events, and an event page offers **Compare the series** when the event has a previous or a next event. It opens a read-only page for that wallet (see *Comparing events* below).
- **Active-event indicator:** while a wallet has an Active event, the Dashboard shows a card for it with its name, *N days left* (*Last day* on the end date), and its budget progress. Tapping it opens the event.

**Summary.** Each event has a summary page, titled *So far* while Active and *Summary* once Ended (an Upcoming event shows its budget only). It contains:

- **Spent vs budget:** spent, the limit, *Left* or *Over by*, the status and percentage.
- **By category:** spent per top-level category, highest first, with the limit and status where a category limit is set; categories with no spending are left out, except those with a limit.
- **By payer:** spent per `paid_by_user_id` (section 9.1), with display names; *A former member* when anonymized (section 6.5).
- **By day:** spent on each day of the period up to today (the whole period once Ended), and the daily average (spent ÷ number of days shown).
- **Biggest transactions:** the five largest expenses (ties: earlier date first), with date, category, payer and amount.
- **Income in the period:** the total, shown apart from spending.

The summary is computed from the same figures as the event's progress, in integer minor units with no rounding except the displayed percentage.

**Comparing events**

- A checklist of the wallet's events, newest start first, with each one's dates and status. From *Compare events* the newest six Active or Ended events are selected; from *Compare the series* every event of that series (following previous and next links both ways). Upcoming events can be chosen too. The selection is not remembered. With nothing selected it asks the user to choose an event.
- **Totals:** for each selected event, newest first: its name, dates, number of days, status, budget, spent, *Left* or *Over by*, the percentage used, and the daily average, exactly as in its summary.
- **By category:** a table with one row per top-level expense category that has spending or a category limit in any selected event, and a column per selected event with its spent there (and the limit where one is set); expenses of an unknown category on an *Uncategorized* row. Rows are ordered by their total over the selected events, highest first. The table scrolls inside its own container on a narrow screen; the page never scrolls sideways.
- Every figure comes from the same functions as each event's summary and progress, with the wallet-wide linking (adjustments included) and pending outbox items counted the same way. Integer minor units; nothing is summed across events.
- It needs nothing new from the server: it reads the events data the Events view already loads, so it works offline from the saved snapshot with the same stale note. Every current member sees it; it offers no writes.
- **CSV:** two **Download CSV** buttons save the comparison on screen, built on the device (offline too) with the format of section 13.1 report 10: the totals (`event, start_date, end_date, days, status, budget, spent, left, used_percent, daily_average, currency`, one row per selected event newest first; *left* is negative when over, *used_percent* is the percentage shown and empty when none is shown, *daily_average* is empty while Upcoming) and the by-category table (`category, event, spent, limit, currency`, one row per category row and selected event, in the table's order; *Uncategorized* for that row; *limit* empty when none). File names `moneywhere-event-comparison-<from>-to-<to>.csv` and `moneywhere-event-comparison-categories-<from>-to-<to>.csv`, with the oldest selected start and the newest selected end as YYYY-MM-DD. Wallet names are not in the files.

**Notifications** for events are in section 16.

**Not in this version** (section 25): automatic creation of the next event, overlapping events with different covers, income or transfers counting toward an event, adjustments from the event page while offline, a by-category comparison across wallets, and comparing payers across events. Events of several wallets are listed side by side in the Events report (section 13.1, report 19). Money can be set aside for an event with a linked reserved fund (section 12.3).

## 12.3 Reserved funds

A **reserved fund** sets money aside for a purpose, such as Christmas or a laptop, without moving it. The money stays in its account and still counts in Total Balance, but the Dashboard shows how much of it is spoken for and what is **Available to spend** (section 2).

**Fields**

```text
Wallet              exactly one; never changes
Account             exactly one asset account (Cash, E-wallet, Bank) of the wallet; the fund is held on it
Name                1 to 60 characters after trimming
Target amount       optional; greater than zero, integer minor units, in the wallet's currency
Target date         optional
Linked to           optional; one wishlist item of the wallet (section 9.4) or one event of the wallet (section 12.2), not both
Note                optional, up to 500 characters
created_by          system-set
```

- The server validates every field. The account, wishlist item and event must belong to the fund's wallet; a credit account is refused.
- A wishlist item or an event can be linked to **at most one** fund. Linking one prefills the name, and the target from the item's target amount or the event's budget; both can be changed.
- The account can be changed only while the fund has **no linked expenses**. Its reserve and release entries move with it.
- Deleting a linked wishlist item or event, or moving the item to another wallet or making it private, clears the link; the fund stays.
- The type of an account that holds a fund cannot change to Credit Card or Loan.

**Reserve and release**

- **Reserve** adds money to the fund and **Release** takes it back. Each is an **entry** with an amount greater than zero, a date (today by default), an optional note and its creator. Entries are never transactions: they move no money, and income, spending, balances, Total Balance, Owed, Net Worth, Budgets, Events and the other Reports are unchanged by them; the Reserved funds report (section 13.1, report 16) shows them.
- Entries cannot be edited. A mistake is corrected by an opposite entry, and the fund lists every entry with its date and creator.
- A reserve entry written by *Reserve now* when an income plan is applied (section 12.4) is an ordinary reserve entry with a link to that allocation, set when it is created and never changed, and is marked **From income plan** in the fund's entry list. Removing the allocation or deleting the income clears the link and keeps the entry.
- **Reserved** (per fund) = reserve entries − release entries − linked expenses, never shown below zero. When it would be below zero (for example two devices spent from the fund at the same time), the fund shows ₱0 reserved and *Overspent by ₱X*; reserving more covers that first.
- **Progress** (only when a target is set) = Reserved ÷ target, shown as *Fully reserved* at 100% or more, with *Left to reserve* = target − Reserved, never below zero.
- The reserve form refuses more than the account's **free** money (below); the release form refuses more than the fund's Reserved. These are UI rules: the server checks amounts but never balances, because balances depend on offline changes it cannot see.

**Spend from fund**

- **Spend from fund** opens the add-expense form in the fund's wallet with the fund's account, its linked wishlist item's category (if any), the fund's name as the note and Reserved as the suggested amount. The amount cannot be more than Reserved (UI rule).
- Saving records a **normal expense** through the outbox (it works offline) with an immutable link to the fund (`reserved_fund_id`, set at creation and never changed). It counts as spending, in Budgets and Events, like any other expense, and lowers the fund's Reserved by its amount.
- In a **Split** wallet the form has the *Split* section (section 9.6), starting as *Split equally* among all current members like any new expense. The split changes only member balances: Reserved and the cap use the full amount.
- The server accepts a fund link only on an **expense** whose account is the fund's account. Income and transfers are refused. A fund can have any number of linked expenses.
- A linked expense is edited and deleted like any other expense, with the same permissions (section 6.1); Reserved follows its amount. Its **type and account cannot change**: the edit form locks them and the server refuses such an edit. A queued edit refused this way becomes **BLOCKED** with *"This expense was spent from a reserved fund, so its account and type can't change."*
- Deleting a linked expense gives its amount back to the fund.
- A queued linked expense whose fund was deleted in the meantime is still recorded, without the link. One whose fund moved to another account in the meantime cannot happen, because a fund with linked expenses keeps its account.
- **Wishlist purchase from a fund.** When a fund is linked to a wishlist item, *Spend from fund* opens the item's *Mark bought* (section 9.4) and saves one expense carrying both links. *Mark bought* on an item with a linked fund does the same when the expense's account is the fund's account. The unique-purchase rule of section 9.4 is unchanged.

**Free money and Available to spend**

For an asset account, **Reserved on the account** = the sum of the Reserved of its funds, and **Free** = the account's balance (section 8) − Reserved on the account. For a wallet:

```text
Reserved            = the sum of the Reserved of every fund in the wallet
Available to spend  = Total Balance − Reserved
```

- Balances include pending outbox items exactly as the Dashboard counts them (section 14). Linked expenses in the outbox lower Reserved at once.
- When an account's balance falls below what is reserved on it, Free is negative and the account shows *Over-reserved by ₱X*. Available to spend can then be negative and is shown as such; nothing is refused.
- All figures are integer minor units, computed on the device and never stored.

**Who can do what**

- Every current member of the wallet sees all its funds and their entries.
- The owner and members create funds, edit their fields, reserve, release and spend from any fund of the wallet.
- Only the fund's creator (while still a member) or the wallet owner deletes a fund. The owner deletes an anonymized creator's funds.
- Former members and non-members see nothing. A former member's funds and entries stay in the wallet and show *Former member*.
- In an archived wallet funds can be created, edited, reserved, released and deleted like budgets (section 5), but nothing can be spent from them, because that is a transaction write.
- **Reserve** and **Release** work offline: the entry is queued in the outbox and recorded when the device syncs (section 14). Creating, editing and deleting a fund need a connection, like other non-transaction data. Funds are readable offline from the saved snapshot.

**Deleting**

- **Delete fund** asks for confirmation, then removes the fund and its entries, which releases its money. No transaction is changed or deleted: linked expenses keep their link and show *From a deleted fund*.
- An account that a fund is held on **cannot be deleted** until the fund is moved to another account or deleted. The error names the fund.
- Deleting a wallet deletes its funds and entries with it.

**Where it is shown**

- The Budgets tab gets a third view, **Reserved** (Monthly, Events, Reserved). It shows the wallet's Reserved, Available to spend, and per asset account its balance, Reserved and Free, then the funds sorted by target date (no date last), then name. Each fund shows name, account, Reserved, target with progress and *Left to reserve*, target date, link (*Wishlist · item* / *Event · name*), and creator.
- The fund view lists its entries and linked expenses, newest first, with Reserve, Release, Spend from fund, Edit and Delete.
- **Dashboard:** when the wallet has at least one fund, the Dashboard shows **Reserved** and **Available to spend** next to Total Balance, and each asset account in the account list shows *₱X reserved*. Tapping Reserved opens the Reserved view. Without funds nothing changes.
- **Needs attention** lists every over-reserved account (*BPI is over-reserved by ₱X*).
- A linked wishlist item shows *Reserved ₱X* from its fund; a linked event's page and summary show *Reserved for this event ₱X*. Neither changes the item's Funded or the event's Spent.
- In the transaction list a linked expense is marked **Fund · *name***.

**Scheduled reserving**

A fund can have **at most one reserve schedule**, such as *₱500 every month*. Like a recurring rule (section 9.3), it never reserves by itself: when an occurrence falls due the app shows it, and a person **reserves** it, which writes one normal reserve entry, or **skips** it.

```text
Amount          greater than zero, integer minor units
Frequency       weekly or monthly
Interval        every 1 to 12 weeks or months
Start date      the first occurrence
End date        optional, on or after the start date; the last possible occurrence
```

- The schedule is optional and is set, changed or removed in the fund's form. The five fields are all set or all empty; the server checks it.
- Occurrences use the same pure schedule function and rules as recurring rules (section 9.3): weekly on the start date's weekday, monthly on the start date's day with the month-end rule, calendar dates without timezone conversion, "today" is the device's local date, never stored in advance.
- **Due**, **Upcoming** (within 7 days) and **Handled** (a reserve entry linked to the occurrence exists, or it was skipped) mean what they mean in section 9.3. At most the 12 most recent due occurrences are listed, oldest first; older ones stay due and are counted in a note (*"and 3 earlier"*). They are never skipped silently.
- **Stops at the target.** While a fund with a target is *Fully reserved*, none of its occurrences is due or upcoming. If Reserved later drops below the target (a release or a linked expense), unhandled occurrences are listed again. A fund without a target follows only its end date.
- **Reserve** opens the reserve form with the occurrence date as the entry date and the suggested amount = the schedule's amount, or *Left to reserve* when that is smaller. Both can be changed. The form keeps its cap: no more than the account's Free money. Saving writes a reserve entry with an `occurrence_date` that is set when it is created and never changed.
- **At most one entry per occurrence.** The server enforces it with a unique key on (fund, `occurrence_date`). A second one, for example from another member or device, is refused with *"This reserve was already recorded."* Only a **reserve** entry can carry an occurrence date.
- **Skip** marks one occurrence as handled without reserving. It is stored on the server and can be undone (*Unskip*). A skip is refused when an entry is linked to the occurrence; recording an entry for a skipped occurrence removes the skip, so the entry wins. Skip and reserve on the same occurrence cannot both succeed.
- Changing the schedule affects only occurrences that are not handled. Removing it, or deleting the fund, never changes an entry; deleting the fund deletes its skips with it. Entries keep their occurrence date.
- **Who can do what:** every current member adds, changes or removes a fund's schedule, and reserves or skips any occurrence. Former members, non-members and anon cannot. *Reserve* works offline like any reserve entry (section 14). Schedule changes and Skip need a connection, like every other fund write; offline the Skip button says so. In an archived wallet they are allowed like other fund writes, but archived wallets are not on the Dashboard or in the notification centre, so nothing is shown as due there.
- **Where it is shown:** the fund shows its schedule (*₱500 monthly from 1 Dec*) and next occurrence, and lists skipped occurrences with *Unskip*. The Dashboard's **Upcoming & due** card lists the selected wallet's due and upcoming scheduled reserves, after recurring occurrences and installment payments, as *Reserve for Christmas* with the fund's account, suggested amount and date, and *Reserve* and *Skip*. Scheduled reserves are never transactions, so they change no balance, income or spending.

**Notifications**

The notification centre (section 16) has a **Reserved funds** group for the wallet's funds: scheduled reserves due or upcoming, *Fully reserved*, a target date within 7 days or passed while not fully reserved, an overspent fund, and an over-reserved account.

**Not in this version** (section 25): automatic reserving without a confirmation, other schedule frequencies (yearly, twice a month), more than one schedule per fund, reserving across several accounts in one fund, counting Wishlist funding transfers as reserved, and reserving automatically from income (an income plan reserves only when a person ticks and confirms *Reserve now*, section 12.4).

## 12.4 Income plans

An **income plan** says how an income should be used, such as *Normal Salary: Food 25%, Transport ₱3,000, Emergency fund 10%, Investments 10%*. Applying a plan to an income saves an **allocation** for that income, and the Budgets tab compares what was planned with what actually happened that month.

**Income plans are advisory.** Saving or applying a plan **never** writes a transaction or a budget, and never moves money. Balances, Total Balance, Budgets, Events and Reports are unchanged by plans and allocations. The one exception is **Reserve now** (below): when a person applies a plan they may tick fund lines and confirm, which writes normal reserve entries in the same step; nothing is reserved without that tick and confirmation, and an automatic plan (section 9.3) never reserves. A person who wants to act on a plan otherwise reserves money (section 12.3), sets a budget (section 12) or records a transfer themselves.

**Plans**

```text
Wallet        exactly one; never changes
Name          1 to 60 characters after trimming
Lines         1 to 20, in the order the user sets
created_by    system-set
```

Each **line** has a destination and an amount:

```text
Destination   one of:
                Category   a top-level expense category of the wallet
                Fund       a reserved fund of the wallet (section 12.3)
                Other      a label, 1 to 40 characters after trimming (for example Investments, Savings)
Amount        one of:
                Percentage of the income, 0.01% to 100%, in steps of 0.01% (stored in basis points, 1 to 10000)
                Fixed amount, greater than zero, integer minor units, in the wallet's currency
```

- The server validates every field. The category and the fund must belong to the plan's wallet; a subcategory or an income category is refused.
- A category or a fund appears **at most once** in a plan, and an Other label at most once (ignoring case and surrounding spaces).
- The percentage lines of a plan add up to **at most 100%**; the server refuses more. Fixed amounts are not limited by the plan, because the plan does not know the income yet; they are checked when the plan is applied.
- A new line cannot use an archived category; an existing line keeps it and shows *Archived* (section 11.2).
- **Starters.** *New plan* offers starters that only prefill the form, then save as an ordinary plan the user can change: **50/30/20** (Other lines *Needs* 50%, *Wants* 30%, *Savings* 20%), **Pay yourself first** (Other line *Savings* 20%; the rest stays Unallocated), **Zero-based** (no lines, with the hint *Give every peso a job until Unallocated is ₱0*) and **Blank**. Starter lines can be changed to a category or a fund.

**Applying a plan to an income (allocation)**

- **Plan this income** is offered on an income in the transaction list when it is saved on the server and has no pending outbox item, and the device is online. It opens a preview: pick a plan (or start blank), see each line's amount for this income and the **Unallocated** rest, change, add or remove lines for this income only, then **Apply**.
- An income has **at most one allocation**, enforced on the server. A second one is refused with *"This income already has a plan."*
- The allocation **copies** the lines (destination, percentage or fixed amount) and keeps the plan's name for display. Editing or deleting the plan later never changes an allocation; a deleted plan's allocations show *From a deleted plan*.
- **Line amount:** a fixed line is its amount. A percentage line is `floor(income amount × basis points ÷ 10000)`, computed exactly in integers (no floating point, no overflow at the largest amount). The centavos left by rounding down stay **Unallocated**.
- **Unallocated** = income amount − the sum of the line amounts.
- **Apply is refused when the lines add up to more than the income** (the Apply button is disabled with *Over by ₱X*, and the server refuses it with *"The plan adds up to more than this income."*). The same check applies when an allocation is edited.
- Line amounts are **computed from the income's current amount, never stored**. When the income's amount is edited later, percentage lines follow it. If the lines then add up to more than the income, the allocation shows *Over-allocated by ₱X*; nothing is refused or changed.
- Deleting the income, or changing its type to expense or transfer, **deletes its allocation** on the server. Editing its date moves the allocation to the new month.
- An allocation's destination that is later deleted stays as a line marked *Deleted category* or *Deleted fund*. Archiving a category or a fund's account changes nothing.
- An allocation made automatically from a recurring income rule (section 9.3) is marked **automatic** (*Plan · Salary · automatic*). Otherwise it is like any other.

**Reserve now (when applying)**

- In the *Plan this income* preview, every **fund** line has a **Reserve now** box, **unticked** by default, showing the amount it would reserve (the line's amount for this income) and the fund's account. A line whose fund was deleted, or whose amount is ₱0, has no box.
- The UI caps it like the reserve form (section 12.3): the ticked amounts held on one account cannot add up to more than that account's **Free** money (balances as the Dashboard counts them, pending outbox items included). Over it, the box's line says *Only ₱X free on GCash* and Apply is disabled. The server checks amounts but never balances.
- With at least one box ticked the button reads **Apply and reserve ₱X**, and it first shows a **confirmation** listing each reserve (fund, account, amount, date) with *Reserve and apply* and *Back*. Nothing is written before that confirmation.
- Confirming writes the allocation and **one reserve entry per ticked fund** in **one server call**, all or nothing: the amount is the line's amount computed on the server from the income's amount, the date is the income's date, there is no note, the creator is the person applying, and the entry is linked to the allocation. If the allocation is refused (for example *This income already has a plan.*), nothing is reserved. The server refuses a box for a fund that is not a line of the allocation, the same fund twice, and a line that comes to ₱0.
- The entries are ordinary reserve entries (section 12.3): they raise the fund's Reserved, lower Available to spend, count in the Plans view's *Reserved this month* and in the Reserved funds report, are listed in the fund as **From income plan**, and are corrected by a release like any entry.
- They are **never changed afterwards by the plan**: editing the allocation or the income's amount does not change them, and removing the allocation or deleting the income keeps them. The *Remove plan* confirmation of an allocation with reserve entries says *The ₱X reserved from this income stays reserved. Release it from the fund if you need to.*
- Reserve now is offered only when applying, not when editing an allocation. It needs a connection like every plan and fund write. Who may use it is who may apply a plan (below); every current member may reserve into any fund of the wallet (section 12.3).

**Who can do what**

- Every current member of the wallet sees all its plans and allocations.
- The owner and members create plans and edit any plan of the wallet. Only the plan's creator (while still a member) or the owner deletes a plan; the owner deletes an anonymized creator's plans.
- The owner and members apply a plan to **any** income of the wallet, whoever received it. Only the allocation's creator (while still a member) or the owner edits or removes it; the owner manages an anonymized creator's allocations.
- Former members and non-members see nothing. A former member's plans and allocations stay in the wallet and show *Former member*.
- In an archived wallet plans and allocations can be created, edited and deleted like budgets (section 5); they write no transaction.
- Plan and allocation writes need a connection and are never queued (section 14).

**Monthly view (planned vs actual)**

For a wallet and a calendar month, the view combines the allocations of every income **dated in that month**:

- **Income** = the month's Monthly Income (section 13), **Planned** = the sum of their allocations' line amounts, **Unallocated** = the sum of their allocations' Unallocated, and a note *N incomes without a plan (₱X)* when some income of the month has no allocation.
- One row per destination, adding up its line amounts across the month's allocations:
  - **Category:** *Planned* vs **Spent** = the month's expenses in that category and its subcategories, counted exactly as Budgets count them (section 12, pending outbox items included). It shows *Left ₱X* or *Over by ₱X*, and the month's budget for that category when one exists (*Budget ₱Y*), for reference only.
  - **Fund:** *Planned* vs **Reserved this month** = the fund's reserve entries minus its release entries dated in the month (it can be negative). It shows *Left to reserve ₱X* while below the planned amount, or *Reserved as planned*.
  - **Other:** *Planned* only, grouped by label (ignoring case); there is no actual.
- Rows are ordered Categories, Funds, Other, each by planned amount, highest first. All figures are integer minor units, computed on the device and never stored.

**Where it is shown**

- The Budgets tab gets a fourth view, **Plans** (Monthly, Events, Reserved, Plans). It shows the monthly view for the chosen month (with the same month picker as *Monthly*), the month's allocations (income date, amount, payer, plan name, creator, with *Edit* and *Remove* when allowed), and the wallet's saved plans with *New plan*, *Edit* and *Delete*. Each plan shows its name, lines, the sum of its percentages and of its fixed amounts, and its creator.
- In the transaction list an income with an allocation is marked **Plan · *name*** (or *Plan* when started blank; *· automatic* when made from a recurring rule), with *Edit plan* and *Remove plan* when allowed. An income without one shows *Plan this income* when allowed and online.
- Nothing is added to the Dashboard or the notification centre in this version.

**Not in this version** (section 25): plans that write budgets or transfers when applied; *Reserve now* when editing an allocation or later from an existing one; scaling a plan's fixed amounts by pay frequency (for example a monthly amount split over weekly pay); wishlist items, events and debts as direct destinations (they are reached through a linked reserved fund); plans across wallets; and plan suggestions from the user's own spending. Reports shows planned vs actual over a longer period in its **Income plans** report (section 13.1, report 15).

---

# 13. Dashboard

The dashboard provides a simple financial overview for the **selected wallet and month**. Only active wallets can be selected. Archived wallets are left out of the selector (section 5). If every wallet is archived, the dashboard shows an empty state that points to the Wallets list.

Display:

- **Total Balance**: the sum of the wallet's **asset** account balances (section 8.1)
- **Owed**: what the wallet's credit cards and loans owe together (section 8.1). Shown only when the wallet has a credit account.
- **Net Worth**: Total Balance − Owed, the sum of every account (section 8.1). Shown only when the wallet has a credit account, because otherwise it equals Total Balance.
- Account balances
- Budget progress
- **Monthly Income**: the sum of all income transactions in the month
- **Total Spent**: the sum of **all** expense transactions in the month, whether or not their category has a budget
- **Budgeted Spent**: the part of spending that falls in categories that have a budget
- **Total Budgeted**: the sum of the month's budget limits, including carry-over (section 12.1)
- **Total Remaining**: `Total Budgeted - Budgeted Spent`. This is budget capacity left, not cash on hand: unbudgeted expenses do not reduce it (they still count in Total Spent and in the account balances). It is negative when budgets are exceeded.

Transfers are excluded from both income and spending. A transfer to another wallet (section 10.1) also moves this wallet's account balances, Total Balance (or Owed) and Net Worth, and never Monthly Income, Total Spent or any budget.

Change note: the dashboard's single "Spent" figure already summed every expense in the month; it is now labelled **Total Spent**, and **Budgeted Spent** and **Monthly Income** are new separate figures (Phase D3). The hero "Budget Remaining" figure is Total Remaining as defined above.

- **Upcoming & due** recurring occurrences, with Confirm and Skip (section 9.3), installment payments, with Confirm (section 9.5), card interest charges, with Confirm and Not charged (section 7.2), and scheduled reserves, with Reserve and Skip (section 12.3)

- **Needs attention** also lists cards over their limit, credit accounts with something owed whose payment is due within 7 days (section 7.1), and over-reserved accounts (section 12.3).

- **Reserved** and **Available to spend** (Total Balance − Reserved), shown only when the wallet has at least one reserved fund, and *₱X reserved* on each asset account that holds a fund (section 12.3).

- **Can I afford this?**: a small button in the note of *Available to spend* (or of *Total Balance* when the wallet has no reserved fund; hidden while the wallet has no account) that opens the check in Reports for this wallet (section 13.1, report 20).

- **Wishlist** card with the selected wallet's open wishlist items and a link to the Wishlist tab (section 9.4), shown only when the wallet has an open item. It offers Keep, Drop, Ask me later, Add funds and Mark bought for the items it shows; every other wishlist action stays on the Wishlist tab.

The dashboard should prioritize decision-making rather than raw accounting information.

Reports (section 13.1) apply these same definitions to each month of a longer period.

## 13.1 Reports

Reports is a read-only main-navigation tab (Dashboard, Wallets, Wishlist, Reports, Profile). It shows month-by-month history computed on the device from data the user can already read. It adds no database change and no write path, and owners and members see the same reports.

**Wallets**

- A wallet checklist lists the active wallets first, then archived wallets with an *Archived* badge. By default every active wallet is selected and archived wallets are not.
- The selection is remembered on this device for this user only. Wallets the user no longer belongs to are dropped from it.
- Figures are the **sum over the selected wallets**. If nothing is selected, Reports shows an empty state asking the user to choose a wallet.
- Wallets are combined only when they share one currency (all PHP today). Mixed currencies show a message instead of a sum.
- Categories belong to a wallet and are never merged across wallets. When more than one wallet is selected, each category row is labelled with its wallet, for example *Food · Family*.

**Period**

- A period selector offers **6 months**, **12 months**, **Year** and **Custom**. 6 and 12 months are that many calendar months ending with the selected month; the default is 6 months ending with the current month. **Year** is January to December of one year; for the current year it ends with the current month.
- **Custom** is a *From* month and a *To* month, both included. *To* is on or after *From*, never after the current month, and the range is **at most 24 months**. Choosing a longer range is refused with *Choose 24 months or fewer.* Every report works on whole months, as for the other periods.
- *‹ / ›* move the window back or forward by one month (6 and 12 months), one year (Year) or its own length (Custom). *›* is disabled at the current month or year, so the window never reaches into the future; for Custom it is disabled when the next window would end after the current month.
- The period choice, including a custom range, is remembered on this device for this user only, like the wallet selection. A remembered range that is no longer valid (for example after a month change it would reach into the future) falls back to the default.
- A month is the transaction's stored `date` (YYYY-MM-DD), with no timezone conversion, the same as Budgets and the Dashboard.
- Tapping a month in a chart, or picking it in the month selector, chooses the **detail month** used by the breakdown lists. The default is the last month of the window.

**Reports in this slice**

1. **Income vs spending.** For each month: Monthly Income, Total Spent, and **Net** = Monthly Income − Total Spent (negative when spending is higher). The definitions are those of section 13.
2. **Spending by category.** Expense totals per top-level expense category for each month. A subcategory expense counts toward its parent, as in Budgets (section 12). The chart shows the categories with the largest totals over the period and groups the rest as *All other categories*. The breakdown list shows every category for the detail month and its total for the whole period, largest first.
3. **Income by category.** Income totals per income category for each month. Income without a category is shown as **Uncategorized income**, per wallet. The layout is the same as spending by category.
4. **Budget performance.** For each month: Total Budgeted (limits including carry-over, section 12.1), Budgeted Spent, Total Remaining, and how many budgets were exceeded out of how many were set. The detail month lists each budget's result with the same progress display and thresholds as Budgets. A month without budgets shows *No budgets*.
5. **Net Worth.** For each month, the month-end Total Balance, Owed and Net Worth (section 8.1) of the selected wallets. Each figure is the sum of the per-wallet figures. Month-end balances are computed from each account's opening balance plus every transaction dated on or before the last day of that month, with the same balance formula as section 8, so Reports needs no stored history. For the current month, this is today's balance. The detail month lists each account's month-end balance, grouped by wallet and shown as *Owed* for credit accounts. An account created after a month still counts in it with its opening balance, because the opening balance has no date. A note says so.

**Advanced reports** (added to the slice above)

6. **Same month last year.** Income vs spending also shows, for the detail month, Monthly Income, Total Spent and Net of the same month one year earlier and the difference to it. A month before the wallets' first transaction shows *No data* instead of zero.
7. **Spending by member** and **Income by member.** Expense and income totals per person for each month, with the same chart and breakdown layout as the category reports. An expense counts under **Who Paid** and an income under **Received by** (`paid_by_user_id`, section 9.1), never under who recorded it. The same person is one line across the selected wallets. The user's own line is *You*; others show their display name in a wallet they still share; a payer who left or was anonymized shows as **Former member**, and all of them are one line (section 6.5). The figures add up to Total Spent and Monthly Income.
8. **Account analysis.** For each account of the selected wallets and each month: Income, Expenses, Transfers in, Transfers out, Net change and the month-end balance (the same balance as the Net Worth report, shown as *Owed* for credit accounts). Installment payments are transfers (section 9.5), and a transfer to another wallet appears in *Transfers out* or *Transfers in* of its own account (section 10.1). An account picker chooses the account shown in the chart; the detail month lists every account, grouped by wallet. An archived wallet's accounts appear only when that wallet is selected.

**Report follow-ups** (added to the reports above)

9. **My share** (Net Worth report only). A **Whole wallets / My share** toggle on the Net Worth report. *Whole wallets* is the report as above. *My share* shows, per wallet, Total Balance, Owed and Net Worth divided **equally among the wallet's current members**, then summed over the selected wallets.
   - Share = figure ÷ N, rounded **toward zero** to a whole centavo, where N is the wallet's number of **current** members (owner included). A wallet with one member is 100%. The leftover centavos are never dropped silently: a note names them (*₱0.01 of Family could not be split evenly*).
   - Membership history is not stored, so **every month uses today's members**. A note says so (*Shares use today's members for every month*).
   - The detail list shows each wallet's whole figure, its member count and the user's share. Money stays integer minor units; the share is a display figure, never stored.
   - Offline, N comes from the reports snapshot's member list. A snapshot without one names the wallet and leaves it out of *My share*.
   - The toggle is remembered with the period on this device. It also drives *My share* in Income vs spending and the category reports (report 13) and *My part* in Budget performance (report 17), and in a wallet with splits or settlements *My share* of Net Worth adds the user's split balance (report 14). Spending and income by member keep their own toggle (their *Whose share* view follows the stored split shares, report 12).
10. **CSV export.** Files are built on the device from the data Reports already shows and downloaded by the browser; nothing is uploaded.
   - **Report CSVs:** each report has a **Download CSV** button that saves exactly its table for the selected wallets and period: one row per month and, for the breakdown reports, one row per category, member or account and month. Columns are the labels on screen plus *wallet* where rows are per wallet. Net Worth follows the *Whole wallets / My share* toggle.
   - **Transactions CSV:** a **Download transactions** button saves every transaction of the selected wallets dated in the period, oldest first, with exactly these columns: `date, wallet, account, destination_account, type, category, amount, currency, paid_or_received_by, note, status`. *paid_or_received_by* is *You*, a display name of a member the user still shares the wallet with, or *Former member* (section 6.5); it is empty for a transfer. For a transfer to another wallet (section 10.1) *type* is `transfer_out` or `transfer_in`, *account* is the wallet's own account and *destination_account* is empty; the other wallet is never named. *status* is *synced* or *pending*. No ids, no *recorded by*, no email and no avatar.
   - **Notes:** the reports data and its device snapshot now also keep each transaction's note, which every member of the wallet can already read (removed on sign-out like every snapshot). Pending items take their note from the outbox. A snapshot saved before this change has no notes: offline, the transactions CSV names that wallet and leaves it out, never writing its rows without notes. Report CSVs are unaffected.
   - **Same figures as the screen:** pending, syncing and failed outbox items count and are listed with status *pending*; blocked and conflicted items are left out, as in Reports. Offline, the CSVs are built from the snapshot like the reports, and a wallet left out of the reports is left out of the files with the same note.
   - **Format:** UTF-8 with a byte-order mark, comma-separated, a header row, quotes per RFC 4180. Amounts are pesos with exactly two decimals and a dot (`1234.50`) computed from minor units without floating point, negative with a leading minus, plus a `currency` column (PHP). Dates are YYYY-MM-DD. A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'` so spreadsheets never run it as a formula.
   - **File names:** `moneywhere-<report>-<from>-to-<to>.csv` and `moneywhere-transactions-<from>-to-<to>.csv`, months as YYYY-MM. Wallet names are not in the file name.
11. **Live updates.** While Reports is open and online, it listens on the existing Realtime channel of each selected wallet (section 15), which signals that a transaction of that wallet changed. Figures never change by themselves: Reports shows a banner *New changes from your wallets — Refresh*, and only tapping **Refresh** reloads, keeping the period, detail month, toggle and scroll position. The user's own changes refresh as they do today. Changes that are not broadcast (budgets, accounts, categories) show on the next open or Refresh. The subscriptions end when Reports closes or the wallet selection changes. Offline or without Realtime, Reports works as before.

**Split follow-ups** (added to the reports above)

12. **Whose share** (Spending by member and Income by member). A **Who paid / Whose share** toggle on the Spending by member report and a **Who received / Whose share** toggle on the Income by member report. They are **one setting**: changing either changes both. *Who paid* and *Who received* are the reports as above.
   - *Whose share* counts a split expense (section 9.6) under each participant by their **stored share** (integer minor units, never recomputed), and an unsplit expense fully under its payer. A payer who is not a participant gets nothing from that expense. Each share keeps the expense's date and category, so the lines still add up to Total Spent for every month.
   - In the same way, Income by member's *Whose share* counts a split income under each participant by their stored share and an unsplit income fully under who received it; a receiver who is not a participant gets nothing from it. The lines still add up to Monthly Income for every month.
   - A share whose person left or was anonymized counts under the single **Former member** line, as in report 7.
   - Every other report and the Dashboard are unchanged. **Settlements are never counted or listed** in Reports: they are repayments, not spending or income.
   - Pending, syncing and failed outbox items count with their split (as the Balances view counts them, section 9.6); blocked and conflicted items do not.
   - The report CSVs of Spending by member and Income by member follow the toggle; the transactions CSV is unchanged. The toggle is remembered with the period on this device.
   - The reports data and its device snapshot now also keep each wallet's split shares (transaction id, its type, method, participant and share), which every member of the wallet can already read. A snapshot saved before split shares were kept has no splits, and one saved before incomes could be split has no types: offline, *Whose share* names that wallet and leaves it out of both member reports, never counting its split transactions as unsplit.

**Split shares** (added to the reports above)

13. **My share in other reports** (Income vs spending, Spending by category, Income by category). The **Whole wallets / My share** toggle of report 9 is **one setting** shown on the Net Worth report, on these three reports and on Budget performance (report 17): changing it on any of them changes all five. *Whole wallets* is each report as above. Spending and income by member keep their own *Who paid / Whose share* toggle (report 12).
   - *My share* counts, for the signed-in user only: a split expense or income (section 9.6) by the user's **stored share** (integer minor units, never recomputed; nothing when the user is not a participant), and an unsplit expense or income **fully** when the user paid or received it (*Who paid* / *Received by*, section 9.1), otherwise not at all. These are exactly the user's *You* figures of *Whose share* (report 12). Each share keeps the transaction's date and category.
   - **Income vs spending** shows, per month, *My income*, *My spending* and *Net* = *My income* − *My spending*. The same-month-last-year comparison (report 6) uses the same rule for the earlier month; *No data* is unchanged.
   - **Spending by category** and **Income by category** show the user's share per category with the same chart and breakdown layout: a subcategory share counts toward its parent, and an income share without a category counts as *Uncategorized income*. The categories add up to *My spending* and *My income* for every month.
   - **Settlements are never counted**: they are repayments, not spending or income. Account analysis, the member reports and the Dashboard are unchanged and stay wallet-wide; Budget performance adds *My part* (report 17).
   - Pending, syncing and failed outbox items count with their split; blocked and conflicted items do not.
   - A wallet whose saved data has no payers (report 7) or no usable splits (report 12) is **named and left out** of *My share* in these reports, never counted as unsplit or as the user's. The member count is not needed for these reports.
   - The report CSVs of these three reports follow the toggle (columns *My income*, *My spending*, *Net*); the transactions CSV is unchanged.
14. **My share of Net Worth with split balances.** In *My share*, the Net Worth report adds each wallet's **split balance** for the user, what the other members owe the user or the user owes them (section 9.6), to the equal share of report 9.
   - Per wallet and month: *Total Balance* and *Owed* stay the equal share of report 9. **Net Worth** = the equal share of Net Worth + the user's **net** (section 9.6) from split expenses and incomes **dated on or before the last day of the month** and settlements dated on or before it. For the current month every split and settlement counts, as today's balance does (report 5) and as the Balances view does. A positive net (the user is owed) adds; a negative net (the user owes) subtracts. Integer minor units; the net itself is never rounded.
   - A wallet without splits or settlements has a split balance of zero, so *My share* is unchanged there (a personal wallet stays 100%).
   - The detail list adds a **Split balance** column per wallet (the net added for the detail month) next to the whole Net Worth, the member count and the share. A note says *My share of Net Worth adds what you are owed and subtracts what you owe in split wallets.*
   - Balances of former members and deleted accounts stay theirs: when one of them has an open balance, the current members' shares no longer add up to the whole wallet. Nothing is redistributed.
   - The reports data and its device snapshot now also keep each wallet's **settlements** (payer, receiver, amount and date only; no note, no recorder), which every member of the wallet can already read. Pending items count with their split; settlements are never queued (section 9.6).
   - A snapshot saved before this change has no settlements, and one without usable splits cannot give the balance either: offline, *My share* of Net Worth **names that wallet and leaves it out**, never showing the equal share without the balance. *Whole wallets* is unaffected.
   - The Net Worth CSV in *My share* adds a *Split balance* column.

**Income plans** (added to the reports above)

15. **Income plans.** Planned vs actual for the income plans of the selected wallets (section 12.4), month by month over the period. It is **read-only and advisory** like the Plans view: it writes nothing and changes no other report.
   - **One formula.** Each wallet and month is exactly the monthly view of section 12.4 (*Plans* in Budgets) for that wallet and month: the same Income, Planned, Unallocated, incomes without a plan, and per-destination Planned with **Spent** (category, including subcategories, counted as Budgets count it) or **Reserved this month** (fund, reserve − release entries dated in the month). Several wallets add up their per-wallet figures. There is no second formula.
   - **Per month:** Income, Planned, Unallocated and *Without a plan* (count and amount of the month's incomes with no allocation). The chart shows Income and Planned per month; tapping a month chooses the detail month, as in the other reports.
   - **Per destination:** a table for the **detail month** with Destination, Planned, Actual (Spent or Reserved) and Result (*Left ₱X* / *Over by ₱X* for a category, *Left to reserve ₱X* / *Reserved as planned* for a fund), plus the destination's **Planned and Actual for the whole period**. Other lines and deleted destinations show Planned only (*No actual*). Rows are ordered Categories, Funds, Other, each by planned amount, highest first.
   - **Period totals add up the months:** a destination's actual counts only in months where it has a planned amount. Spending in a category, or reserving in a fund, in a month without a plan line for it is not counted.
   - Categories and funds belong to a wallet and are never merged across wallets; Other lines are grouped by label (ignoring case) within each wallet. With more than one wallet selected each row is labelled with its wallet, for example *Food · Family*.
   - The month's budget is not shown here (Budget performance covers budgets).
   - **Wallet-wide:** the *Whole wallets / My share* toggle does not change this report, like Account analysis; an allocation counts the full income, also for a split income (section 9.6).
   - **Pending items:** Income and Spent include pending, syncing and failed outbox items and leave out blocked and conflicted ones, as the rest of Reports does. Allocations and their line amounts use the income as last saved on the server, as the Plans view does.
   - **Data:** the report reads each selected wallet's plans and allocations and its funds and fund entries through the existing per-user snapshots (section 14), the same ones the Dashboard, the Plans view and the Reserved view save. Nothing new is stored and nothing is added to the reports data. Allocation and fund changes are not broadcast: they show on the next open of Reports or on **Refresh**, which also reloads them.
   - **Offline:** a selected wallet whose plans or funds snapshot is missing is **named and left out** of this report (*Income plans leave out Family: its plans aren't saved on this device yet*), never shown as having no plans. The other reports are unaffected.
   - **Empty state:** *No income with a plan in this period.* when no selected wallet has an allocation dated in the period.
   - **CSV:** two **Download CSV** buttons, one per table: the months table (`month, income, planned, unallocated, without_plan_count, without_plan, currency`) and the destinations (`month, wallet, destination, kind, planned, actual, currency`, one row per destination and month with a planned amount; *actual* is empty for Other and deleted destinations). Same format rules as report 10; file names `moneywhere-income-plans-<from>-to-<to>.csv` and `moneywhere-income-plan-destinations-<from>-to-<to>.csv`.

**Reserved funds** (added to the reports above)

16. **Reserved funds.** A **Reserved funds** report shows how the selected wallets' reserved funds (section 12.3) changed over the period, from the fund entries and linked expenses that already exist. It writes nothing and changes no other report.
   - **Per month:** *Reserved* = the reserve entries dated in the month, *Released* = the release entries dated in the month, *Spent from funds* = the linked expenses dated in the month, *Reserved at month end* and *Available to spend* at month end. The chart shows *Reserved at month end* and *Available to spend*; the table has every figure.
   - **Reserved at month end** = for each fund, its reserve entries − release entries − linked expenses dated on or before the month's last day, never below zero (the same rule as section 12.3), summed over the funds. **Available to spend** = the Net Worth report's month-end Total Balance (report 5) − Reserved at month end, negative when over-reserved. For the current month every entry and linked expense counts, as today's balance does (report 5), so for one wallet in the current month both equal the Dashboard's *Reserved* and *Available to spend*.
   - **Detail month:** each fund with its account, Reserved, Released, Spent from funds and Reserved at month end, labelled with its wallet when several are selected, and *Overspent by ₱X* when its entries and expenses fall below zero. A fund is listed when it had an entry or a linked expense in that month or holds money at its end.
   - **Deleted funds** are not shown: deleting a fund deletes its entries, so its history is gone. Their linked expenses (*From a deleted fund*) still count as spending in every other report, but not as *Spent from funds*. A note says so.
   - **Wallet-wide only:** the *Whole wallets / My share* toggle does not apply here, like Account analysis. Without any fund in the selected wallets the report shows *No reserved funds in the selected wallets.*
   - Pending, syncing and failed linked expenses count, as on the Dashboard; blocked and conflicted ones do not. Fund entries are never queued.
   - **Data:** the report reads each selected wallet's funds, entries and linked expenses (the same data and device snapshot as the Dashboard and the Reserved view; every member can already read them). Fund changes are not broadcast, so they show on **Refresh** or the next open. A wallet whose funds can't be loaded and have no snapshot, or that is left out of Net Worth, is **named and left out** of this report, never counted as zero.
   - **CSV:** *Download CSV* saves the monthly table (*Month, Reserved, Released, Spent from funds, Reserved at month end, Available to spend*) as `moneywhere-reserved-funds-<from>-to-<to>.csv`, with the same format as the other report CSVs. No fund names, notes or creators.

**Forecast and My part** (added to the reports above)

17. **My part in Budget performance.** In *My share* (the one toggle of reports 9 and 13), Budget performance keeps every whole-wallet figure and adds the user's **My part**: the user's share of the spending that counts against each budget.
   - **Budgets stay the wallet's.** Total Budgeted (with carry-over), Budgeted Spent, Total Remaining, *x of y exceeded* and each budget's progress are the whole-wallet figures above in both views: a budget is a limit for the wallet, not for one person. Nothing is divided among members.
   - **My part** of a budget = the user's figure of report 13 (stored split share, or the full amount of an unsplit expense the user paid, nothing otherwise) for the expenses of that budget's category, including its subcategories, in that month, through the same function that counts Budgeted Spent. A month's *My part* is the sum over that month's budgets, so it never exceeds Budgeted Spent when every share is positive. Spending in a category without a budget is not in *My part*. Settlements are never counted.
   - The monthly table and chart add a **My part** column and bar next to Budgeted spent; the detail month's list shows *My part ₱X* under each budget's progress. A month without budgets still shows *No budgets*.
   - Pending, syncing and failed outbox items count with their split; blocked and conflicted items do not.
   - A wallet whose saved data has no payers or no usable splits (report 13) is **named and left out** of *My part* (its budgets still show, with *My part* shown as *—*), never counted as the user's or as unsplit.
   - The Budget performance CSV in *My share* is `budget-performance-my-share` with a *My part* column after *Budgeted spent*.
18. **Forecast.** A read-only **Forecast** card estimates income, spending and Net Worth for the **current month and the following months of the chosen horizon** (*3 months*, the default, *6 months* or *12 months*, each counting the current month) from the selected wallets' recent history **and the money they already know is coming** (recurring rules, loan interest, installment and loan payments, income plans, and as advisory lines reserved funds). It always starts at the current month; the period selector and detail month do not change it. It writes nothing, is advice only and changes no other report.
   - **Basis:** the **last three full months** before the current month. For each wallet only months on or after its first transaction's month count, so a newer wallet uses one or two months. The basis months are named (*Based on Sep – Nov 2026*).
   - **Usual income and spending** of a wallet = the sum of its Monthly Income (Total Spent) over its basis months ÷ the number of those months, **rounded down to the centavo** (an estimate; a note says so), counting only transactions that are **not scheduled**: a transaction recorded from a recurring rule (it carries the rule's link) and a loan interest expense (section 9.5) are left out of the average, because the forecast adds those items from their schedules instead. This is how nothing is counted twice. A transaction whose rule was later deleted has no link any more and counts as usual. The same Monthly Income and Total Spent functions as the Dashboard: no second formula.
   - **Scheduled items** of a wallet in a month (section 9.3 and 9.5), all at their scheduled amounts and dates:
     - **Recurring income and spending:** each occurrence of an income or expense rule dated in that month that is **not handled** (no linked transaction on the server, not skipped, no linked change waiting on this device, in any sync state: the same rule as *Upcoming & due*). A paused rule adds nothing; an end date stops it. The full rule amount counts in *Whole wallets* (*My share* below). Recurring **transfers** are not added: they never change Net Worth.
     - **Loan interest:** the scheduled interest of each payment of an active loan schedule with a rate (section 9.5) dated in that month whose payment is **not yet recorded on the server** (the server records the interest when the payment arrives, so a payment still waiting to sync keeps its interest here). It counts as spending.
     - **Installment and loan payments:** each payment of an active card installment plan or loan schedule dated in that month that is not handled (as in *Upcoming & due*), at its scheduled amount. They are **shown only**: a payment is a transfer to the card or loan account, so it is neither income nor spending and never changes Net Worth (its loan interest is counted above). An ended or completed plan adds nothing.
   - **Expected income / spending** of a later forecast month = usual income (spending) + that month's scheduled income (recurring spending + loan interest). **Expected net** = Expected income − Expected spending. Several wallets add up their per-wallet figures.
   - **This month:** the card shows what is already recorded this month (*So far*, the Dashboard's Monthly Income and Total Spent, scheduled or not). **Still expected** = (usual figure − the usual part of *So far*, **never below zero**) + this month's scheduled items not yet handled, including ones due earlier this month, for income and spending separately. For spending the *never below zero* is applied **per category** (item *Per category* below) and the categories are added up, so spending more than usual in one category this month never lowers what is still expected in another. This month's **Expected** = *So far* + *Still expected*. Unhandled items dated before the current month are not added (they are listed in *Upcoming & due*).
   - **Projected Net Worth** at the end of each forecast month = today's Net Worth (report 5, current month) + what is still expected this month (income − spending) + the Expected net of every following forecast month up to that one. Transfers, including installment and loan payments, never change Net Worth. Credit accounts count as in section 8.1.
   - **Scheduled table:** below the forecast table, a second table shows per forecast month (for this month only what is still to come) *Recurring income*, *Recurring spending*, *Loan interest* and *Installment and loan payments*, with a note that payments are transfers and don't change Net Worth.
   - **Income plans** (section 12.4) never change the figures: a plan divides income that is already counted. When an income rule names an automatic plan, each of its unhandled occurrences in the forecast months is divided by that plan at the occurrence amount (the same line amounts as *Plan this income*; a plan that adds up to more than the amount is not applied, as on the server) and the card lists **Planned from scheduled income**: each destination (category, fund or Other label; *Deleted category* / *Deleted fund* as elsewhere) with its total over the forecast months, labelled with its wallet when several are selected, plus *Not planned* for the rest of those occurrences. Shown only when there is such an occurrence.
   - **Horizon:** a *3 months / 6 months / 12 months* choice on the card (default *3 months*) sets how many months are forecast, starting with the current month; it is remembered on this device like the period. The basis stays the last three full months. Every table, the scheduled items, *Planned from scheduled income*, the reserved-funds lines and the CSVs follow the horizon, and Projected Net Worth runs to its last month. On a phone the tables keep their columns and scroll inside their card (never the page).
   - **Per category:** a **Spending by category** table lists the expected spending of each top-level expense category (subcategories count toward their parent, as in Budgets) over the horizon: *This month* (So far + Still expected), *Later months* (the sum of the following months of the horizon) and *Total*, sorted by Total (largest first, then name), categories with nothing expected left out, labelled with the wallet when several are selected, and a *Total* row equal to the sum of Expected spending of the horizon. Per category and month:
     - **Usual** spending of a category = its share of the wallet's usual spending: the average of the category's spending (spendingByBudgetCategory over the unscheduled transactions of the basis months) is rounded down to the centavo and the centavos left over by that rounding go one each to the categories with the largest remainders (ties: category name, then id), so the categories add up **exactly** to the wallet's usual spending, never more or less.
     - **Scheduled** spending of a category = its recurring expense occurrences (the rule's category) and its loan interest (the plan's interest category), both at the top-level category. Scheduled spending whose category is unknown (deleted or none) is listed as *Other scheduled*.
     - **Later months:** Usual + Scheduled. **This month:** So far + max(0, Usual − the usual part of So far) + the scheduled items not yet handled.
     - A wallet forecast from history only uses its whole history per category and nothing scheduled.
   - **Use my budgets:** a *Usual spending / Use my budgets* choice (default *Usual spending*, remembered on this device) lets a category with a budget be forecast **from its budget** instead of its usual average. Income, the scheduled table and everything else are unchanged; Expected spending, Expected net, Projected Net Worth, the per-category table and the CSV follow the choice.
     - **Which budget:** the budget of that category set for that month. A forecast month without one uses the category's **latest earlier budget**, set in the current month, a later forecast month before it, or one of the basis months, with its amount and its carry-over setting (as a new budget would start, section 12.1); nothing is created or saved. A category with no budget from the first basis month on is forecast as usual. Budgets are the wallet's limits (report 17): nothing is divided among members.
     - **No double counting:** a budget covers **all** spending of its category, scheduled or not. A later month's expected spending in that category = the larger of its limit and its scheduled spending (recurring expenses and loan interest of that category); the scheduled items are never added on top of the budget, and a limit below the known scheduled items never hides them. **This month:** Still expected = the largest of 0, limit − So far (all spending of the category this month) and the category's scheduled items not yet handled.
     - **Rollover (section 12.1):** the limit includes carry-over, computed with the same function as Budgets: actual spending for months before the current one, and for the current month and later forecast months the forecast's expected spending of that category. Because a forecast month is expected to spend at least its limit, nothing positive carries into a later forecast month; overspending (So far above the limit, or scheduled items above it) carries into the next month as a lower limit when that budget carries over, exactly as Budgets would. A limit of zero or below forecasts only the scheduled items.
     - Categories with a budget are marked *Budget* in the per-category table. A note says: *Categories with a budget are forecast from the budget (incl. carry-over), which also covers their recurring items and loan interest. A forecast is an estimate, not a limit.*
     - Budgets come from the same saved data as Budget performance (report 4); a snapshot saved before carry-over uses no carry, as named there.
   - **Reserved funds** (section 12.3) are **advisory lines** that never change Expected income, spending, net or Projected Net Worth: reserving moves no money, and spending from a fund is an ordinary expense that is counted when it is recorded (already in the history or a budget). A **Reserved funds** table shows per forecast month:
     - **Scheduled reserving:** each fund's unhandled scheduled-reserve occurrences dated in that month (this month: including ones due earlier this month, nothing earlier), each at the suggested amount (the schedule's amount or what is left to the target, whichever is smaller), with what is left to the target lowered by every earlier forecast occurrence, so a fund **stops at its target** as in section 12.3. Handled = an entry for the occurrence (also waiting on this device; blocked and conflicted ones do not count as entries) or a skip, as in *Upcoming & due*.
     - **Planned fund spending:** each fund whose **target date** falls in that month, at its expected Reserved on that date (today's Reserved + its scheduled reserving up to and including the target date). A fund without a target date, or with one before the current month, is not listed. It is the money set aside for that purpose, not a forecast expense.
     - A note says: *Reserving keeps money in its account and spending from a fund is recorded as an expense when it happens, so neither changes the forecast's figures.* The table shows only when a selected wallet has a fund with a schedule or a target date in the horizon. A wallet whose funds can't be loaded and have no snapshot is named (*Reserved funds leaves out Family: its funds aren't saved on this device yet.*) and left out of this table only.
   - The forecast is advice, never a limit.
   - **Data:** the scheduled items come from the same per-user snapshot the *Upcoming & due* card saves (rules, skips, links, installment plans and their payment links), and the plans from the income plans snapshot; both are read on open, after a sync and on **Refresh** (rule and plan changes are not broadcast). Pending, syncing and failed outbox items count; blocked and conflicted items do not count as income or spending but still mark their occurrence as handled, as in *Upcoming & due*.
   - **History only:** a wallet whose recurring data can't be loaded and has no snapshot, whose snapshot predates installment plans, or whose reports data predates the transaction links, is forecast from its **whole history** as before (no transaction left out, nothing scheduled added) and **named** (*The forecast uses history only for Family: its recurring rules and payment schedules aren't saved on this device yet.*), never counted twice. A wallet whose plans can't be loaded is named under *Planned from scheduled income* and left out of that list only.
   - **My share** (the one *Whole wallets / My share* toggle of reports 9, 13 and 17): the Forecast becomes the signed-in user's own forecast. *Whole wallets* is the Forecast as above (shared wallets count in full). In *My share*, per wallet:
     - **Which rule:** a wallet in **Split** mode (section 9.6) uses the user's **stored shares**, exactly as Income vs spending's *My share* (report 13): a split expense or income counts by the user's stored share (nothing when they are not a participant), an unsplit one **fully** when the user paid or received it, otherwise not at all. A wallet in **Shared Log** mode (including a personal wallet) uses the **equal share** of report 9: each figure of the whole wallet divided equally among its **current** members, rounded toward zero to the centavo. The wallet's mode today decides for its whole history and schedules, as today's members do for report 9. (In a Shared Log wallet this differs from report 13, which counts who paid: *My share* of Net Worth there is an equal share of the wallet, so its forecast follows the wallet's figures equally.)
     - **Usual income and spending** and **So far**: in a Split wallet the same averages over the basis months and the same *usual* filter (scheduled transactions left out) applied to the user's share rows of report 13, so *So far* is the user's own this month; in a Shared Log wallet each month's whole figure divided equally. The basis months are the wallet's own (a month in which the user had nothing counts as zero).
     - **Recurring income and spending:** in a Split wallet each unhandled occurrence counts by the rule's **split template** (section 9.3) as a confirmation would pre-fill it: participants who are no longer members are dropped and Equal is recomputed among the rest, with the leftover centavos to the rule's payer when they participate, otherwise the first participant by name; an Exact or Percentage template that no longer adds up after dropping a former member counts the user's share as saved, and the wallet is named (*A recurring split in Family needs updating; your share as saved is used.*). A rule **without** a template counts fully when the rule's payer (*Who paid* / *Received by*) is the user, not at all when it is another member, and as an equal share when it is left to whoever confirms. A rule whose template isn't saved on this device (an older snapshot) counts as an equal share and the wallet is named. In a Shared Log wallet every occurrence counts as the equal share (a template is ignored there, as at confirm).
     - **Loan interest, installment and loan payments, card balances (in full and at the minimum), today's Total Balance, Reserved and the reserved-funds lines:** the **equal share** in both modes (these are recorded unsplit or are the wallet's money, as Total Balance and Owed are in report 9). Per category and per account the shares are divided by **largest remainder** (ties by id) so they add up exactly to the wallet's equal share of the total.
     - **Use my budgets** applies to *Whole wallets* only: budgets are the wallet's limits (report 17), so *My share* forecasts every category from the user's usual spending, hides the *Spending from* choice (the choice stays remembered) and says *Budgets are the whole wallet's limits, so My share uses your usual spending.*
     - **Projected Net Worth** starts from *My share* of Net Worth today (report 14 for the current month: the equal share of Net Worth + the user's split balance today) and adds the user's still-expected net this month and expected net of each later month.
     - The **per-category table**, the **scheduled table** and the **reserved-funds lines** follow the toggle with the rules above. **Planned from scheduled income** stays the whole wallets' (an allocation divides the full income, as in report 15) and its heading says *(whole wallets)*.
     - Rounding is never silent: wallets shared equally among more than one member are named in a note (*Shared equally: Family (3 members). Equal shares are rounded toward zero to the centavo.*); in Split wallets the stored shares are used as they are.
     - Settlements are never income or spending; they only change the split balance in today's Net Worth. A former member's shares and open balance are never given to the remaining members.
     - A wallet whose saved data has no member list or no split balance (report 14), or, in Split mode, no payers or usable splits (report 13), is **named and left out** of *My share* of the forecast (*My share of the forecast leaves out Family: its saved data has no member list, payers or split balances.*), never counted in full. When no selected wallet is left: *My share of the forecast can't be worked out on this device yet. Connect to the internet to refresh it, or switch to Whole wallets.* *Whole wallets* is unaffected.
     - The empty state, the horizon, history-only and omitted wallets work as in *Whole wallets*. The CSVs in *My share* are `forecast-my-share` and `forecast-by-category-my-share` with the same columns.
   - A selected wallet left out of Net Worth (report 5) is **named and left out** of the whole forecast, never counted as zero. **Empty state:** *Not enough history to forecast yet: a forecast needs at least one full month of transactions.* when no included wallet has a basis month.
   - **CSV:** *Download CSV* saves the forecast table with the scheduled items and the reserved-funds lines (*Month, Expected income, Expected spending, Expected net, Projected Net Worth, Recurring income, Recurring spending, Loan interest, Installment and loan payments, Scheduled reserving, Planned fund spending*) as `moneywhere-forecast-<from>-to-<to>.csv` (`forecast-budgets` with *Use my budgets*) with one row per forecast month of the horizon, in the same format as the other report CSVs. A second button saves the per-category table as `forecast-by-category` (`forecast-by-category-budgets`): *Category*, one column per forecast month, *Total*, with the *Total* row last. No rule, plan, fund or destination names.

**Events** (added to the reports above)

19. **Events.** The events (section 12.2) of the selected wallets that share at least one day with the period, side by side. It writes nothing and changes no other report.
   - **Rows:** one per event, newest start first, labelled with its wallet when several wallets are selected: name, dates, days, status, budget, spent, *Left* or *Over by*, the percentage used and the daily average, **exactly the Compare events totals** (section 12.2): the same functions, with that wallet's cover, adjustments and pending items counted the same way. Each row is its **whole event**, also days outside the period; a note says so when an event crosses the start or end of the period. Nothing is summed across events or wallets. A table only, no chart; the detail month is not used.
   - **Wallet-wide:** the *Whole wallets / My share* toggle does not change this report, as for Budget performance.
   - **Data:** each selected wallet's events snapshot, the same per-user one the Events view saves (every member can already read it), plus this device's pending outbox items and waiting event choices (section 14). Event changes are not broadcast: they show on **Refresh**, after a sync, or on the next open. A wallet whose events cannot be loaded and have no snapshot, or whose snapshot was saved before adjustments were kept, is **named and left out** (*Events leave out Family: its events aren't saved on this device yet*), never shown as having no events.
   - **Empty state:** *No events in this period.*
   - **CSV:** *Download CSV* saves the table as `moneywhere-events-<from>-to-<to>.csv` with the columns `wallet, event, start_date, end_date, days, status, budget, spent, left, used_percent, daily_average, currency` (as in the Compare events totals CSV), same format as the other report CSVs.

**Affordability** (added to the reports above)

20. **Can I afford this?** A read-only card, directly above the Forecast, that answers whether an amount fits the selected wallets' money **after what they already know is coming**. It records nothing, moves no money, never blocks anything and changes no other report. It is advice, worded to guide, not to judge.
   - **Inputs:** *Amount* (greater than zero, integer minor units, the existing amount parser; empty or invalid shows a field message and no answer), *When* (a forecast month of the Forecast's horizon, default this month; *Change the forecast length below to look further ahead*), *Check against* (*All selected wallets*, the default, offered with more than one wallet; each included wallet; and each **asset account** of each included wallet, listed under its wallet, see *One account* below) and *Cards* (*Pay in full*, the default, or *Minimum payment*, see *Card minimum payments* below; not offered for one account). *Safety buffer* is *None* or *One month of spending* (the default), remembered on this device with the other report choices. *Check against* and *Cards* are not remembered. The answer updates as the inputs change; nothing is saved except the buffer choice.
   - **Free money at the end of a forecast month** = *Spendable now* − *Card balances to pay* + for each forecast month up to that one (this month: what is still expected) *Income expected* − *Spending expected* − *Loan payments* − *Card installment payments* − *Scheduled reserving*, where:
     - **Spendable now** = today's Total Balance (asset accounts, section 8.1, pending outbox items included) − today's Reserved (section 12.3). Reserved money is intentional and is never counted as free.
     - **Card balances to pay** = per Credit Card, what it owes today minus its card-installment payments not yet handled (all dates; those are counted in the month they are due instead), never below zero. By default a card is counted as paid **in full** (the way to avoid card interest, section 7.2); *Cards: Minimum payment* uses the statement minimum instead (below). Loan balances are not counted: their scheduled payments are.
     - **Income expected** and **Spending expected** are the Forecast's figures (this month's *Still expected*, then each later month's *Expected*), including *Use my budgets* when chosen, with the Forecast's **loan interest taken out of spending** because the interest is paid inside the loan payment.
     - **Loan payments** and **Card installment payments** are the Forecast's *Installment and loan payments* (unhandled, active plans) split by the plan's account type. A payment is a transfer out of an asset account, so it lowers free money although it never changes Net Worth.
     - **Scheduled reserving** is the Forecast's reserved-funds line (it sets money aside, so it is no longer free). Planned fund spending is not subtracted: that money is already reserved.
     - Expected spending on a card counts as money that will have to be paid, like any other spending.
   - **The purchase** is counted in the chosen month and every later month of the horizon. The answer uses the **lowest** free money from the chosen month to the end of the horizon (*the lowest point*, named when it is a later month), so a purchase that fits now but leaves a later month short is caught.
   - **Buffer** = *One month of spending*: the Forecast's Expected spending of next month; *None*: ₱0.
   - **Answer**, with *Left* = lowest free money − amount:
     - *Left* ≥ buffer: **Fits** — *Fits: about ₱X left after upcoming commitments.*
     - 0 ≤ *Left* < buffer: **Tight** — *It fits, but leaves about ₱X, less than one month of spending (₱B).*
     - *Left* < 0: **Doesn't fit yet** — *Doesn't fit yet: about ₱Y short.*
     - When it is Tight or Doesn't fit yet, the first later forecast month in which it would fit with the buffer is named (*It would fit in Mar 2027.*), or *Not within the next N months at this pace.* A Doesn't fit yet answer adds: *Waiting, saving up with a wishlist item or a reserved fund, or a smaller amount can help. Paying by card doesn't change this: a card balance is paid from the same money.* Badges: Fits *good*, Tight *caution*, Doesn't fit yet *info* (never *over*).
   - **Breakdown:** a short list up to the lowest point's month: Spendable now (Total Balance and Reserved named), Card balances to pay, Income expected, Spending expected (without loan interest), Loan payments, Card installment payments, Scheduled reserving, **Free money by the end of <month>**, This purchase, **Left**, Safety buffer. Zero lines that never apply (no cards, no plans, no funds) are left out.
   - **Notes:** *An estimate from your balances and the Forecast below; nothing is recorded.* In *Whole wallets*, shared wallets count in full (the whole wallet's money and commitments); *My share* is described above. No basis month: *There isn't enough history to estimate usual income and spending, so only balances and scheduled items are counted.* Wallets the Forecast leaves out (no Net Worth data) are named and left out; wallets forecast from history only are named (no scheduled items or card-installment deductions for them, so the card's whole balance counts). A wallet whose funds can't be loaded is named: *Reserved money in Family isn't known on this device yet, so the money left may be lower.*
   - **Overflow:** every sum is checked in integer minor units; an amount or result outside the safe range shows *Can't compute this amount.*, never a wrong number.
   - **From the Wishlist:** each open item (*Still want it?*, *Waiting*, *Planned*) on the Wishlist tab has **Can I afford this?**, which opens Reports at this card with *Amount* = its target minus what is reserved in its linked fund (never below zero; that money is already set aside and isn't counted again, the card says so), *When* = this month, and *Check against* = the item's wallet when it is selected in Reports (a private item, or an unselected wallet, checks all selected wallets and the card says which). When no wallet is selected in Reports, the item's wallet is selected (remembered like a tick) so the card is shown instead of *Choose at least one wallet above to see reports.*, with *Check against* = that wallet; a private item has no wallet, so the selection stays empty. It changes nothing on the item.
   - **From the Dashboard:** a small **Can I afford this?** button sits in the note of the *Available to spend* figure, or of *Total Balance* when the wallet has no reserved fund (section 13); it is not shown while the wallet has no account. It opens Reports at this card with *Amount* empty (focus goes to it), *When* = this month and *Check against* = the Dashboard's wallet when it is selected in Reports. When other wallets are selected but not this one, all selected wallets are checked and the card says so (*This wallet isn't selected in Reports, so all the selected wallets are checked.*) and the selection is not changed. When no wallet is selected in Reports, the Dashboard's wallet is selected (remembered like a tick) so the card is shown instead of *Choose at least one wallet above to see reports.*, with *Check against* = that wallet. The Dashboard and Wishlist entries change the Reports selection only in this way: they fill an empty selection and never replace one. The Dashboard's Wishlist card has no entry point.
   - **One account:** *Check against* an asset account answers for that account's money only. **Free money of the account** at a month's end = its balance today (pending outbox items included) − the Reserved earmarked on it (funds whose account it is, section 12.3) + for each forecast month up to that one (this month: what is still to come) the **scheduled** items to and from it: recurring income into it and recurring transfers into it, minus recurring expenses from it, recurring transfers out of it, installment and loan payments whose *pay from* account it is, and the scheduled reserving of funds on it. Unhandled occurrences only, as in the Forecast; loan interest is inside the payment and is not counted again. **Not counted for one account:** the wallet's usual (unscheduled) income and spending, *Use my budgets*, card balances and payments without a *pay from* account, because none of them is tied to an account; the card says so (*For one account only what is scheduled to or from it counts. The wallet's usual income and spending and its card balances aren't split by account.*). *One month of spending* for one account is next month's scheduled money out of it (expenses, transfers out, payments and reserving). A wallet forecast from history only (no schedules on this device) counts the balance and earmarks only and is named. *Cards* is not offered and *My share* does not apply (the account is checked in full; the card says so). The breakdown lists Account balance, Reserved on this account, Scheduled income in, Transfers in, Scheduled spending, Transfers out, Payments from this account, Scheduled reserving (zero lines left out), then the same closing lines.
   - **Card minimum payments:** with *Cards: Minimum payment*, each card's line uses what is left of its **latest statement's minimum payment** (section 7.2: the latest statement dated today or earlier, minimum − paid toward it, never below zero), but never more than its in-full amount above. A card without card terms, without a minimum, whose statements can't be computed, or whose card data isn't saved on this device is counted in full and named (*Counted in full (no minimum payment known): Visa.*). The breakdown line reads *Card minimum payments*. A note always says: *Paying only the minimum leaves the rest of the card balance owed and interest will follow. Later statements' minimums aren't counted.* The default stays *Pay in full*, and unconfirmed card interest is not counted.
   - **My share:** when the Reports *Whole wallets / My share* toggle is on *My share* (one setting with Net Worth, section 13.1 report 9), the answer is the signed-in user's and uses **My share of the Forecast** (report 18) with the same formula: **my free money** at a month's end = my share of Total Balance − my share of Reserved − my share of the card balances to pay (in full or at the minimum) + the user's **split balance today** (positive = owed to them, negative = they owe; report 14) + for each forecast month my income expected − my spending expected (without my share of loan interest) − my share of loan and card installment payments − my share of scheduled reserving. So the answer always agrees with the Forecast's *My share* figures and starts from the same money as *My share* of Net Worth. The buffer is my Expected spending of next month. The purchase is the user's own amount. A wallet left out of *My share* of the forecast (no member list, split balance or, in Split mode, payers or usable splits) is **named and left out**, never counted in full; none left shows the Forecast's message. The breakdown lists the user's lines (*Your share of Total Balance*, …) and a *Split balance* line before *Your free money by the end of <month>*. The note reads *My share: your share of each wallet's money and of its Forecast, plus what you're owed and minus what you owe in split wallets, as in My share of Net Worth and the Forecast.* The Forecast card below names the wallets shared equally and how their shares are rounded.

The member report needs each transaction's payer and the names of the wallets' current members, so the reports data and its device snapshot now keep `paid_by_user_id` and those members' display names (no email, no avatar). Both are already visible to every member of the wallet. A snapshot saved before this change has neither: offline, the member report names that wallet and leaves it out, never counting its money as *Former member*.

**Rules**

- Transfers never count as income or spending, and have no category. A transfer to another wallet (section 10.1) moves balances only, so with both wallets selected its two sides cancel in Total Balance and Net Worth.
- Transactions whose creator or payer is anonymized (Former member) count like any other.
- Money stays in integer minor units, and no figure is rounded. Per-month and per-wallet figures come from the same domain functions as the Dashboard and Budgets; there is no second formula.
- For one wallet and one month, Reports show exactly the Dashboard's Monthly Income, Total Spent, Budgeted Spent, Total Budgeted and Total Remaining. With several wallets selected, each figure is the sum of the per-wallet figures. For one wallet in the current month, the Net Worth report's Total Balance, Owed and Net Worth equal the Dashboard's.
- In *Whole wallets*, shared wallets count in full in every report, not as a member's share: they show what the selected wallets are worth and spend, not what one person owns. *My share* (reports 9, 13, 14, 17, 18, 20) and *Whose share* (report 12) are the only per-person views.
- Unsynced transaction changes on this device count as they do on the Dashboard: pending, syncing and failed items count, while blocked and conflicted items never do. A note says how many changes are waiting to sync.

**Charts and accessibility**

- Charts are drawn with the Recharts library, which is loaded only when Reports is opened.
- Every chart has a table or list equivalent with the exact amounts. The figures never depend on the chart alone.
- Charts stay readable at 320 px wide. Tables that are too wide scroll inside their own container, and the page itself never scrolls sideways.

**States**

- Loading, error with retry, and empty states: no wallet selected, no transactions in the period, and no budgets in the period.
- When the server can't be reached, each wallet is read from the reports snapshot this device saved the last time it was loaded, as section 14 describes. A selected wallet without a snapshot is left out of the totals, and a visible note names it. It is never left out silently.

**Out of scope:** an affordability entry point on the Dashboard's Wishlist card, unconfirmed card interest or later statements' minimums in the affordability check, overdue scheduled items from before the current month, a forecast past 12 months, a per-category income forecast, budgets that change income, reserved funds counted as spending, budgets in *My share* of the forecast, ranges shorter than a month, a share other than an equal split of the account figures (for example ownership percentages), *My share* in Account analysis and Reserved funds, per-member budget limits, a fund's history after it is deleted, and membership history for past months.

---

# 14. Offline-First Behavior

The application must support offline transaction entry.

Offline writes cover **transaction create, edit and delete**, **setting, changing and removing a monthly budget** (Monthly budgets below), and **reserving into and releasing from a reserved fund** (Reserve and release below). Receipts (section 9.7) are never part of the outbox. A receipt picked while adding a transaction that is queued is kept on the device in its own store and uploaded once the server has the transaction (section 9.7.2); every other receipt action needs a connection. Wallet, account, category and membership changes, and every other non-transaction write, require a connection (**offline writes for the rest of non-transaction data are Deferred**, section 25).

When offline:

```text
Transaction
↓
Local Storage / Offline Queue
↓
Pending Sync
↓
Internet Available
↓
Server Sync
↓
Synced
```

Transactions must not be silently lost.

**Monthly budgets (section 12):**

- **What works offline:** the owner adds a budget, changes its amount or its *Carry over to next month* setting, and deletes it. Each change is queued in the same outbox as transactions and replayed in the same oldest-first sync run. Members still cannot change budgets; offline the page uses the wallet role saved on this device, and the server checks it again when the item syncs.
- **Only for a month saved on this device:** offline, a month whose budgets were never loaded here still shows *Budget data isn't available offline yet*, and nothing can be added to it.
- **One write path:** online and replayed budget writes both go through one versioned server call. Each budget has a client-generated UUID (as today) and each write a client-generated mutation id. Replaying the same item never creates a second budget or applies a change twice. When the device is online but the server can't be reached, the write is queued with the same ids, so a lost response is safe.
- **Versions:** every budget has a version that the server raises on every change. A queued change or delete carries the version the user saw.
- **One open item per budget:** a change to a budget that is still waiting and was never sent is folded into its queued item, and deleting a never-sent new budget removes it without contacting the server. A budget whose item was already sent, or shows a sync warning, can't be changed until it syncs or the warning is dismissed, as for transactions.
- **Conflicts (the server's version wins):** the item becomes **CONFLICT**, is never retried and stays visible until the user dismisses it, when the budget was changed or deleted by someone else before a queued change, when it was changed before a queued delete, or when the category already has a budget for that month that was set elsewhere first (*"A budget for this category and month was set elsewhere first. The server's budget was kept."*). A queued delete of a budget that is already gone counts as done.
- **Rejected changes:** a replay from someone who is no longer the owner, or for a category that was deleted meanwhile, or that breaks a budget rule, becomes **BLOCKED** with a plain message (*"Only the wallet owner can change budgets."* or the matching one): never retried, never dropped, never rewritten. The user dismisses it. An archived wallet does not block it, because the owner still manages budgets there (section 5).
- **While pending:** the Budgets page and the Dashboard's budget figures include waiting changes at once, and each affected budget is marked *Saved on this device · waiting to sync*. CONFLICT and BLOCKED items are left out of the figures and listed on the Budgets page for their month with their message and **Dismiss**. The header sync status counts budget items with transactions. Reports and the notification centre use the server's budgets and update after sync.
- **Carry-over** uses the budgets including waiting changes. When a waiting change would make a carry reach back to months this device has not loaded, the carry is shown as unavailable, never as zero, until the change syncs.
- **Old snapshots:** budgets saved on this device before this change have no version. Offline, such a budget can't be changed or deleted (*"This budget was saved before offline changes were supported. Connect to the internet to change it."*); adding a new budget still works.
- **Sign-out and other users:** queued budget items stay on the device for the user who made them and sync when that user signs in again. They are never sent for another user. Like any outbox item, they refuse account deletion (section 17.2), and wallet archive and delete for their wallet. Deleting a category is refused while this device has a queued budget item for it.

**Budget rollover (section 12.1):** changing the setting is a budget change, so it works offline as above. Carry-over is computed on the device from the server's budgets and transactions plus pending outbox items, counted as on the Dashboard, so a queued expense moves the carry at once. The Budgets page and the Dashboard load the earlier months a carry chain needs together with the month itself, and the saved snapshot includes them. If the earlier months cannot be loaded, the carry is shown as unavailable and is never treated as zero.

**Recurring transactions (section 9.3):**

- *Confirm* works offline. It queues a normal transaction CREATE in the outbox with a new client UUID and the two link fields. The occurrence counts as handled on this device at once, so it cannot be confirmed twice here.
- A rule's split template is saved in the rules snapshot. Offline, *Confirm* pre-fills the split from it against the member list last saved on this device (Split mode below); a participant missing from that list is dropped as described in section 9.3. Without a saved member list the split starts as *Not split*. A snapshot saved before this change has no templates: confirming then starts as *Not split* with the note *"This rule's split isn't saved on this device yet."*, never silently as if the rule had none. The split travels inside the transaction CREATE, so a participant who left before the item syncs makes it BLOCKED as for any split (Split mode below). Setting or changing a template is a rule change: it needs a connection and is never queued.
- Creating, editing, pausing and deleting rules, *Skip* and *Unskip* need a connection, like other non-transaction data. They are never queued.
- The due and upcoming lists are computed on the device from a per-user, per-wallet snapshot of the wallet's rules and skips, saved when they were last loaded, plus server transactions and outbox items. Outbox items in every status count as handling their occurrence, BLOCKED and CONFLICT included, so a rejected confirmation is resolved through its visible sync warning rather than by confirming again. Dismissing that item makes the occurrence due again unless the server has a linked transaction. The snapshot is removed on sign-out, like every other snapshot.
- Replay is idempotent like any CREATE (same UUID). A replay that hits the (rule, occurrence) unique key from another confirmation becomes **BLOCKED** with *"This occurrence was already recorded."* It is never retried, never dropped and never turned into a different transaction. A replay for a rule that was deleted in the meantime still records the transaction, without a link to a rule. Archived-wallet and payer rejections behave as for any other transaction.

**Credit cards, loans and Net Worth (sections 7.1, 8.1):** credit limit and due day are account fields, so changing them needs a connection, like every other account change. Owed, Net Worth, the limit status and the due label are computed on the device from the same balances the Dashboard shows, so pending outbox items move them at once and they work from the saved snapshot. The Reports snapshot also keeps each transaction's account and destination account, and each account's type and opening balance, which the Net Worth report needs. Payers and member names were added for the member reports, and notes for the transactions CSV (section 13.1); creators are still left out. A snapshot saved before this change has none of these fields: the Net Worth report then names that wallet in a note and leaves it out, never counting it as zero, until Reports can load it again.

**Wishlist (section 9.4):**

- *Add funds*, *Withdraw* and *Mark bought* work offline. They queue normal transaction CREATEs with a new client UUID and the `wishlist_item_id` link. Funded, Left, the Bought status and the Total Balance hint include pending outbox items at once.
- Creating, editing and deleting items (including the link), Keep, Drop and *Ask me later*, logging and deleting prices, and the Profile income declaration need a connection. They are never queued.
- The Dashboard's *Wishlist* card reads the same snapshot, so it shows offline and counts pending outbox items like the tab. Its Add funds and Mark bought work offline; Keep, Drop and Ask me later are disabled offline.
- The snapshot also keeps each item's link and price entries, so they show offline. A snapshot saved before price history existed shows no prices until the tab loads again.
- The Wishlist tab works from a per-user snapshot of the items the user can see, saved when it last loaded, plus server and outbox transactions. It is removed on sign-out like every other snapshot. The income declaration is kept in that user's snapshot so work time shows offline.
- A replay that hits the one-purchase key becomes **BLOCKED** with *"This item was already bought."* It is never retried, dropped or turned into a different transaction. Outbox items in every status count as the purchase on this device, so the item is not bought twice here. Dismissing the blocked item lets the device show the server's state again.
- A replay for an item that was deleted in the meantime is recorded without the link. A replay for a wallet that was archived meanwhile is BLOCKED, as for any transaction.

**Archived categories and colours (section 11.2):** archive, unarchive and colour need a connection, like every other category change. They are never queued. Archiving is allowed while this device has pending transactions for that category: the server accepts them when they sync. The categories snapshot keeps each category's archived state and colour. A snapshot saved before this change has neither, so every category reads as active with no colour until the next load.

**Installments and loan schedules (section 9.5):**

- *Confirm* works offline. It queues a normal transfer CREATE with a new client UUID and the two link fields; the payment counts as handled on this device at once. Outbox items in every status count as handling it, as for recurring occurrences.
- Creating a plan (both card paths and loan schedules), changing it, ending, resuming and deleting it need a connection and are never queued. *Pay in installments* is offered only when online and, for an existing expense, only when it has no pending outbox item.
- Payments are computed on the device from a per-user, per-wallet snapshot of the wallet's plans, saved with the recurring snapshot, plus server and outbox transactions. It is removed on sign-out like every other snapshot.
- A replay that hits the (plan, number) key becomes **BLOCKED** with *"This payment was already recorded."* It is never retried, dropped or turned into a different transaction. A replay for a deleted plan is recorded without the link; for an archived wallet it is BLOCKED, as for any transaction.

**Card statements and interest (section 7.2):**

- *Confirm* of an interest charge works offline. It queues a normal expense CREATE with a new client UUID and `interest_statement_date`; the charge counts as handled on this device at once. Outbox items in every status count as handling it, as for recurring occurrences.
- Card terms and *Not charged* / *Undo* need a connection and are never queued.
- Statements, minimum payments, interest and charges are computed on the device from the card terms and *Not charged* marks (saved with the recurring snapshot, per user and wallet) plus the card's server and outbox transactions, so pending payments and expenses move them at once. Without a snapshot the statement is not shown, never shown as ₱0.
- A replay that hits the (account, statement date) key becomes **BLOCKED** with *"This interest charge was already recorded."* It is never retried, dropped or turned into a different transaction. A replay whose card lost its terms meanwhile, or whose account is no longer a Credit Card, is BLOCKED with *"This card no longer has card terms."*; for an archived wallet it is BLOCKED, as for any transaction.

**Notifications (section 16):** the centre is computed on the device from the snapshots the Dashboard, the Upcoming & due card and the Wishlist already save (the current month's dashboard data and the recurring rules and skips per wallet, and the wishlist), plus outbox items counted as those pages count them, so it works offline. A wallet without a snapshot is named in a note and left out. Co-member activity needs a connection. Read keys and *last seen* are a per-user record in the same IndexedDB store, removed on sign-out. Opening the centre never queues anything.

**Archived wallets (section 5):** the server rejects a queued transaction for a wallet that was archived after it was queued, for example from another device. The outbox item becomes **BLOCKED**: never retried, never dropped and never rewritten, and it stays visible with the archived-wallet message. The user can dismiss it, or ask the owner to unarchive and then re-enter it. Archiving is itself refused while this device has any outbox item for that wallet.

The UI should communicate sync status.

Example:

```text
✓ Synced
↻ Syncing
⚠ Pending
```

Conflict handling must be deterministic and tested.

**Reserved funds (section 12.3):** creating, editing and deleting funds, changing a reserve schedule, and skipping or unskipping a scheduled reserve need a connection and are never queued. Reserve and release entries, including *Reserve* on a scheduled reserve, are queued (Reserve and release below). *Spend from fund* records an expense through the outbox, so it works offline. Reserved, Free and Available to spend are computed on the device from a per-user, per-wallet snapshot of the wallet's funds and entries, saved with the dashboard snapshot, plus server and outbox transactions and queued entries, so a queued linked expense or entry moves Reserved at once. The snapshot is removed on sign-out like every other snapshot. A snapshot saved before this change has no funds: the Dashboard then shows no Reserved figure for that wallet until it loads again, never ₱0 reserved.

**Reserve and release (section 12.3):**

- **What works offline:** every current member reserves into and releases from any fund of the wallet that is saved on this device, including *Reserve* on a due or upcoming scheduled reserve (with its occurrence date). Offline the page uses the fund list saved on this device; the server checks membership and the fund again when the item syncs. The form keeps its caps (reserve ≤ Free, release ≤ Reserved), counted with pending items.
- **One write path:** online and replayed entries both go through one server call. Each entry has a client-generated UUID, made once on the device. Entries are never edited, so there is no version: replaying the same item (lost response, two tabs) finds its own entry and counts as done, never writing a second one. Online with an empty outbox the entry is sent at once; offline, with other items waiting, or when the server can't be reached, it is queued with the same id. Queued entries replay in the same oldest-first run as transactions and budgets.
- **No changes while queued:** like a sent entry, a queued entry can't be edited or removed; a mistake is corrected by an opposite entry (section 12.3), which can also be queued.
- **The fund was deleted meanwhile (the server wins):** the item becomes **CONFLICT** with *"This fund was deleted, so the entry was not recorded."* It is never retried and stays visible until the user dismisses it.
- **Rejected entries:** a replay from someone who is no longer a member of the wallet (*"Only members of this wallet can reserve or release money."*), for a scheduled reserve another member or device already recorded (*"This reserve was already recorded."*), or that breaks an entry rule becomes **BLOCKED** with a plain message: never retried, never dropped, never rewritten. The user dismisses it. An archived wallet does not block it, because fund writes are allowed there (section 12.3).
- **While pending:** waiting entries (pending, syncing, failed) count at once wherever Reserved is shown through the device's fund figures: the Dashboard (Reserved, Available to spend, *₱X reserved* per account), the Reserved view and the fund page, the Accounts page, a linked wishlist item or event, the Upcoming & due card and the notification centre. A queued *Reserve* on a scheduled reserve marks that occurrence handled at once. The fund page lists a waiting entry with *Saved on this device · waiting to sync*. BLOCKED and CONFLICT entries count nowhere and are listed on the Reserved view (and their fund's page) with their message and **Dismiss**. The header sync status counts them. The Reserved funds and Income plans reports and the Plans view use the server's entries and update after sync.
- **A synced entry counts once:** an entry the server already has and the saved snapshot lists is never counted again from the outbox.
- **Sign-out and other users:** queued entries stay on the device for the user who made them and sync when that user signs in again; they are never sent for another user. Like any outbox item, they refuse account deletion (section 17.2), and wallet archive and delete for their wallet. Deleting a fund is refused while this device has a queued entry for it, in any status (*"This device has entries for this fund that haven't synced yet. Sync them or dismiss their warnings first."*).

**Split mode (section 9.6):**

- A split is part of its expense or income: create and edit send it inside the same outbox item and the same idempotent, versioned transaction mutation, so the transaction and its shares are written together or not at all. Replaying the same item never duplicates shares. An income split works offline exactly like an expense split.
- Offline, the *Split* section offers the wallet's member list as last saved on this device (a per-user, per-wallet snapshot saved whenever the member list loads, removed on sign-out). Without a saved list, a new expense or income can only be *Not split* until the device is online.
- Wishlist *Mark bought*, *Spend from fund* and voice add carry their split in the same outbox CREATE as any expense, with the same offline member list and the same BLOCKED rule. *Pay in installments* stays online only; its splits go in the same server call as the plan.
- The server checks the participants when the item syncs. A participant who is no longer a current member, a share total that does not match the amount, or a split on a transfer makes the item **BLOCKED** with *"The split includes someone who is no longer a member"* or the matching message: never retried, dropped or rewritten. The user dismisses it and enters the transaction again.
- Balances are computed on the device from the server's splits and settlements plus outbox items (section 9.6), and work from a per-user, per-wallet snapshot saved with the dashboard snapshot. A snapshot saved before this change has no splits: the Balances card then shows *Balances need a connection* for that wallet, never *All settled up*. The same applies to a snapshot whose splits have no transaction type (saved before incomes could be split, section 9.6).
- The pairwise figures and their detail are computed on the device from the same data, so they work offline from the snapshot; *Settle up* on a pair needs a connection like every settlement. The split expenses in the snapshot now also keep each expense's note and category for the detail. A snapshot saved before this change has neither: the detail then shows *Split expense* with the date where known, until the next load.
- A **transfer to another wallet** (section 10.1) needs a connection for recording, editing and deleting, and is never queued; its form says so. A queued edit or delete of either side made on a device that did not know the transfer was linked is **BLOCKED** at sync with MW025, never retried or dropped.
- Mode changes and settlements need a connection and are never queued, including a settlement with a transfer, in this or another wallet, and linking a transfer already recorded. A queued edit or delete of a settlement's transfer is BLOCKED at sync (section 9.6).
- Reports' *Whose share* and *My share* views and the split notifications work offline from the reports and dashboard snapshots (sections 13.1, 16).

**Event follow-ups (section 12.2):** event changes, adjustments, *Create next* and the member permission need a connection and are never queued. Adjustments are offered only for transactions saved on the server. The events snapshot keeps each event's cover, repeat, previous event and adjustments, the expenses added from outside the events' dates, the 90-day baseline rows the comparison needs, and who may adjust. Pending outbox items count as before; a pending edit that moves an added expense keeps it in its event. A snapshot saved before this change has none of these: every event then reads as covering everything with no adjustments, and the comparison says *Comparison needs a connection*, until the next load.

**Event choice and comparing events (section 12.2):** *Compare events*, its CSVs and the Events report read the events snapshot and work offline. The transaction form's *Event* choice works offline:

- **When:** it is offered offline from the events snapshot saved on this device (a snapshot saved before adjustments were kept does not offer it), with who may adjust taken from that snapshot, and also when editing an expense that has a pending outbox item.
- **Queued with the transaction:** when the transaction is queued, a changed choice is queued as its own outbox item in the same outbox, after the transaction's item, and replayed in the same oldest-first run after it. Online with the transaction saved, it is sent at once through the same server call; when the server can't be reached it is queued with the same id, so a lost response is safe.
- **One server call, safe to replay:** the call sets the expense's event state (*By date*, *Add to* an event, *No event*) in one step, given the event the expense's date gave on the device and the state the user started from (the event it was added to, and whether it was excluded from the date's event). When the expense is already in the chosen state the call counts as done, so replaying it never changes anything twice. It stores no creator.
- **One open choice per expense:** a new choice for an expense whose choice is waiting and was never sent replaces it, and choosing the state the expense started from drops it. A choice that was already sent, or shows a sync warning, cannot be changed until it syncs or the warning is dismissed; the transaction is still saved and the notice says the event choice was not changed. Deleting the expense on this device drops its never-sent choice.
- **Conflicts (the server's version wins):** when the expense's event state was changed by someone else first, or the chosen event or the date's event was deleted, the item becomes **CONFLICT** with *"The event choice was not applied: this expense's event was changed by someone else first, or the event was deleted. The server's version was kept."*: never retried, visible until dismissed.
- **Rejected choices:** a replay from someone no longer allowed to adjust, or for an expense that is no longer an expense, becomes **BLOCKED** with *"Only the wallet owner, or a member the owner allowed, can adjust event expenses."* or *"Only an expense can count toward an event."*; never retried or rewritten, dismissed by the user. When the expense's own outbox item is BLOCKED or CONFLICT, its choice is not sent and becomes BLOCKED with *"The expense did not sync, so its event choice was not sent."* A choice for an expense that was deleted meanwhile counts as done (deleting removes its adjustments anyway).
- **While waiting:** the Events view, event pages, *Compare events*, the Events report and the Dashboard's event card count the expense in the chosen event at once; on the event page it offers no adjustments until it syncs. CONFLICT and BLOCKED choices are left out of the figures and listed on the Events view with their message and **Dismiss**. The header sync status counts them. Event notifications use the server's adjustments and update after sync.
- **Sign-out and other users:** as for budget items: kept on the device for the user who made them, never sent for another user, and, like any outbox item, they refuse account deletion and the archive or delete of their wallet.

**Income plans (section 12.4):** creating, editing and deleting plans, and applying, editing and removing allocations, need a connection and are never queued. *Plan this income* is offered only for an income saved on the server with no pending outbox item. The Plans view works from a per-user, per-wallet snapshot of the wallet's plans and allocations, saved with the dashboard snapshot and removed on sign-out like every other snapshot; Spent and Reserved this month include pending outbox items as on the Budgets view. A queued edit that changes an allocated income's amount or date is replayed like any edit and the allocation follows it; one that changes its type deletes the allocation on the server. A snapshot saved before this change has no plans: the view then says *Plans need a connection* for that wallet, never *No plans yet*.

**Income plan actions (sections 9.3, 12.4):** *Reserve now* is part of the online Apply call and is never queued. The *Income plan* of a recurring rule is a rule change and needs a connection. A confirmation saved offline is queued as before and carries nothing extra: its automatic plan is applied by the server when the item syncs, using the rule's plan at that moment. Free money for the *Reserve now* cap counts pending outbox items as the reserve form does. A funds snapshot is not needed offline, because Apply is online only.

**Reports (section 13.1)** are read-only and work offline. When the server can't be reached, they use a per-user, per-wallet snapshot of the wallet's transactions, categories and budgets, saved on this device the last time Reports loaded that wallet. Pending outbox items are overlaid with the same projection as the Dashboard. A snapshot is removed on sign-out like every other snapshot. A wallet that has no snapshot is named in a note and left out of the totals.

---

# 15. Realtime Synchronization

When online, changes should synchronize between devices/users.

Shared wallet changes should eventually appear for other members without requiring a manual refresh.

Reports is the exception: it shows a *Refresh* banner instead of reloading by itself, so figures never move while someone reads them (section 13.1).

Server-side authorization remains authoritative.

---

# 16. Notifications

**In-app notification centre.** A bell button in the app header, next to the sync status, shows the number of unread notifications (none shown at 0, *9+* above 9). It opens the notification centre: a full-screen panel on phones, a side panel on tablet and desktop. Nothing is sent from a server: the only alerts outside the app are the optional *device alerts* below, shown by the app itself while it is running. Web push and email stay deferred (section 25).

**What it covers.** Every **active** wallet the user is a current member of (including its reserved funds), plus the user's private wishlist items. Archived wallets and their items are left out. Each notification names its wallet (or *Private* for a private wishlist item).

**Events**

| Group | Notification | When it is listed |
|---|---|---|
| Bills & dues | *Rent is due* (overdue marker when the date has passed) | a recurring occurrence is **Due** (section 9.3) |
| Bills & dues | *Rent on Dec 9* | a recurring occurrence is **Upcoming** (within 7 days) |
| Bills & dues | *Visa: Laptop · payment 3 of 12 is due* / *on Dec 9* | an installment payment is Due or Upcoming (section 9.5) |
| Bills & dues | *Visa: ₱12,000 owed. Due in 3 days.* / *Visa: ₱8,000 left on the Nov 15 statement. Due today.* | the card due reminder (below, *Reminders*) |
| Bills & dues | *Visa is over its credit limit* | a card's limit status is Over limit (section 7.1) |
| Bills & dues | *Visa: interest · Nov 15 statement is due* / *on Dec 15* | a card interest charge is Due or Upcoming (section 7.2) |
| Budgets | *Food reached 80% of its budget* | a budget of the **current month** is Warning (section 12) |
| Budgets | *Food is over budget* | a budget of the current month is Exceeded, including a limit of zero or below (section 12.1) |
| Wishlist | *Still want the Bike?* | the item's status is Still want it? (section 9.4) |
| Wishlist | *Bike: target date in 5 days* (or *target date passed*) | the item is Waiting or Planned, not yet funded, and its target date is within the next 7 days or has passed |
| Wishlist | *Bike is fully funded* | the item is Waiting or Planned and Funded ≥ target |
| Reserved funds | *Reserve ₱500 for Christmas* (overdue marker when the date has passed) / *on Dec 9* | a scheduled reserve is Due or Upcoming (section 12.3) |
| Reserved funds | *Christmas is fully reserved* | the fund has a target and Reserved ≥ target |
| Reserved funds | *Christmas: target date in 5 days* (or *target date passed*) | the fund has a target and a target date, is not fully reserved, and the date is within the next 7 days or has passed |
| Reserved funds | *Laptop is overspent by ₱X* | the fund's Reserved would be below zero (section 12.3) |
| Reserved funds | *BPI is over-reserved by ₱X* | an asset account's Free is below zero (section 12.3) |
| Events | *Trip starts in 3 days* (*starts tomorrow*) | an Upcoming event starts within the next 7 days (section 12.2) |
| Events | *Trip reached 80% of its budget* | an **Active** event's total is Warning |
| Events | *Trip is over budget* | an Active event's total is Exceeded |
| Events | *Trip: Food is over its limit* | an Active event's category limit is Exceeded (80% of a category limit is not notified) |
| Splits | *You owe ₱1,250 in Family* | the user's net balance in the wallet is negative (section 9.6) |
| Splits | *You are owed ₱1,250 in Family* | the user's net balance in the wallet is positive |
| Splits | *You still owe ₱1,250 in Family* (instead of *You owe*) | the user owes and the balance has been open for 30 days or more (below) |
| Splits | *Bella still owes you ₱800* (instead of *You are owed*, one per suggested payment to the user) | the user is owed and the balance has been open for 30 days or more |
| Splits | *Settlement: Bella paid you ₱500* / *You paid Bella ₱500* (*· recorded by Carlo* when a third person recorded it) | a settlement in which the user is payer or receiver was recorded by **someone else** in the last 7 days |
| Activity | *Trisha added 3 transactions in Family* | co-members added transactions since this device last looked (below) |
| Reminders | *Time to log today's transactions* | the log reminder is on for this device, its time has passed today and no transaction was recorded today (below, *Reminders*) |

- Everything except Activity is a **condition**: it is computed from the same domain functions and figures as the Dashboard, Budgets, the Upcoming & due card, the Reserved view and the Wishlist, so the centre never disagrees with them. It stays listed while the condition holds and disappears when it no longer does (confirmed, skipped, paid, bought, budget back under 80%, and so on). Figures include pending outbox items exactly as those pages count them.
- One wallet's recurring occurrences follow section 9.3's rules (handled, 12-per-rule cap). Budget thresholds use the limit including carry-over.
- Groups are shown in the order above (Reminders is listed after Splits and before Activity). Within a group, overdue and over-limit items come first, then by date.
- Tapping a notification opens the place where it is handled: the Wallets tab (the log reminder), the Dashboard with that wallet selected (bills, dues, budgets and scheduled reserves), the event's page (events), the wallet's Reserved view (other reserved-fund notifications), the Wishlist tab (wishlist) or that wallet's transactions (activity). Opening it changes no data.

**Split notifications**

- Covered wallets are those where the Dashboard shows the *Balances* card (a Split wallet, or any wallet with a split or settlement, section 9.6). Nets and suggested payments come from the same functions and data as that card and the Balances view, including pending outbox items, from the dashboard snapshot. A wallet whose saved data has no splits (a snapshot from before Split mode) gets no split notification and is named in the *could not be loaded* note when it is a Split wallet; it is never treated as settled up.
- **Open for 30 days.** For the user in one wallet, the balance is open since the **earliest date of a split expense or split income involving the user** (as payer or receiver of a split that has other participants' shares, or as a participant in one someone else paid or received) **dated on or after the user's latest settlement** in that wallet; with no such transaction, since that latest settlement's date. Dates are the stored `date` of transactions and settlements. When the net is not zero and today is 30 days or more after that date, the reminder replaces the *You owe* / *You are owed* line and comes back as a new unread notification every further 30 days. A new settlement involving the user restarts the count.
- The creditor's reminders name the payer of each suggested payment to the user (*Former member* when they left); a deleted account is in no suggestion (section 9.6) and so in no reminder.
- *Settlement* notices are listed for 7 days from the settlement's server `created_at` (local date), never for settlements the user recorded themselves. A deleted settlement disappears. Names are *You*, the display name of a current member, *Former member* or *Deleted account*.
- Tapping a split notification opens that wallet's Balances view.

**Co-member activity**

- Lists transactions **created** in the covered wallets by **other** current or former members whose server `created_at` is after this device's *last seen* time. Each line groups one member in one wallet: the member's display name (*A former member* when anonymized), the count and the wallet. Amounts, notes and categories are not shown in the centre.
- Edits and deletions are not notified, and the user's own transactions never are.
- *Last seen* is stored on this device. On a device that has never looked (first sign-in, new device, after sign-out), it starts at the moment the centre is first computed, so there is no backlog.
- Opening the centre shows the activity since the previous *last seen* and then, once the activity has loaded, moves *last seen* to now. Offline or after a failed load it stays where it was, so nothing is skipped. The lines stay visible while the centre is open and are gone the next time it opens.
- The query asks the server only for `id`, `wallet_id`, `created_by` and `created_at` of the matching rows, under the user's normal session and RLS. No new table, column, policy or function is needed.
- Activity needs a connection. Offline, the group shows *Activity from co-members needs a connection* instead.

**Read state**

- Every notification has a stable key from what it is about and its state, for example the rule and occurrence date plus *due* or *upcoming*, the budget's category, month and level (*80%* or *exceeded*), the account and due date, the card and statement date plus *due* or *upcoming* for an interest charge, the wishlist item and event, the fund and its event (scheduled reserve with date and *due* or *upcoming*, *full*, *target soon* or *target passed*, *overspent*), or the over-reserved account, or the event and its state (*starts soon*, *80%*, *exceeded*, or the category and *exceeded*), or for splits the wallet and *owe* or *owed*, the reminder's open-since date and 30-day period (plus the payer for a creditor's reminder), or the settlement id. Amounts are never part of a key, so a balance that grows stays read until its state changes or the next reminder. A change of state (upcoming → due, 80% → exceeded) is a new, unread notification.
- **Opening the centre marks every notification shown as read.** The badge counts the unread ones. A condition that clears and later comes back is unread again.
- Read keys and *last seen* are kept on this device in IndexedDB, per user, and removed on sign-out like every snapshot (section 14). Nothing is stored on the server, so another device has its own read state.
- Read keys whose notification is no longer listed are dropped, except for a wallet whose data could not be loaded this time, so a temporary failure never turns old notifications unread.

**When it is computed.** When the app opens, when the user returns to it, after a sync or a Realtime change, and when the centre is opened. While the app is running, **one timer** also recomputes at the next of: the log reminder time today (when it is on and still ahead) and the next local midnight (so date-based conditions move to the new day). There is no other polling and nothing runs while the app is closed; a browser that freezes a background app delays the timer until the app runs again.

**States.** Loading; *You're all caught up* when nothing is listed; a note naming any wallet whose data could not be loaded or has no saved snapshot (it is left out, never treated as having nothing due); and the offline activity note above. Activity is counted from at most the latest 500 new transactions; when there were more, a note in the Activity group says *Showing the latest 500 new transactions. There may be more.*

**Still required** (unchanged): in-app budget indicators (section 12), and the credit-limit status, payment-due labels and the Dashboard's *Needs attention* entries (section 7.1).

Event notifications are computed from the events snapshot (section 14) with the same functions as the event page.

**Device alerts**

The app can show the device's own notification (in the phone's notification shade or the desktop's notification area) when the centre gets something new while the app is open in the background. It is shown by the running app, never sent from a server: nothing is alerted while the app is fully closed. It needs no connection of its own, no server data, no migration and no secret.

- **Setting.** Profile has a *Notifications on this device* section with **Device alerts** (off by default) and, when on, one switch per group: *Bills & dues*, *Budgets*, *Wishlist*, *Reserved funds*, *Events*, *Splits* and *Reminders*, all on at first. Activity is not alerted (it is fetched only when the centre opens). Turning alerts on asks the browser for permission. The section shows one of: *Off*, *On*, *Blocked by the browser* (with how to allow it in the browser's site settings; the switch is off and turning it on asks again where the browser allows) or *Not available on this browser* (on iPhone and iPad: add MoneyWhere to the Home Screen first, iOS 16.4 or later). The setting is per user and per device, kept in IndexedDB with the read state and removed on sign-out (section 14); it is not exported and another device has its own. Changing it needs no connection.
- **When.** Only at the moments the centre is already computed (section 16, *When it is computed*, including its one timer); there is no polling or background job. An alert is shown only while the app is **not visible** (another tab or app is in front, or the screen is off with the app still running), for notifications that are **unread** and have **not been alerted on this device before**. Every notification computed while the app is visible, while alerts are off, or in a muted group counts as alerted, so turning alerts or a group on, or returning to the background, never brings a burst of old ones. Alerted keys are kept and dropped exactly like read keys.
- **What it says.** One alert per computation, replacing the previous MoneyWhere alert: title *MoneyWhere*, body the new count per group in group order, for example *2 new in Bills & dues · 1 in Splits*. It never names a wallet, account, category, member, item or amount, because device notifications can show on a locked screen.
- **Tap.** Tapping the alert brings the open app to the front (or opens it) and opens the notification centre, which then marks what it shows as read as usual. Opening it changes no data.
- **Service worker.** It only gains a handler for that tap; its app-shell caching (section 14) is unchanged and it still caches no data.

**Reminders**

Two reminders, both shown through the centre and the device alerts above (nothing is sent from a server). Their settings are in Profile, *Reminders on this device*: **per user and per device**, kept in IndexedDB with the alert settings and the read state, removed on sign-out, not exported, and changed without a connection. Another device has its own.

```text
Log reminder         on / off (default off), and a time of day HH:MM (default 20:00)
Remind before due    1, 3, 5 or 7 days before the due date (default 3)
```

*Log reminder*

- Listed once a day, in the *Reminders* group, as *Time to log today's transactions* (no wallet, account, amount or name; the wallet line says *All wallets*), when the setting is on, the device's local time is at or after the chosen time, and **no transaction was recorded by the user today** (local date).
- *Recorded today* is true when any of these holds: a create in this device's outbox for this user with a local creation date of today (in any status); the server has a transaction **created** by the user (`created_by`) with `created_at` from the start of today (local) on, asked with only its `id`, `limit 1`, under the user's normal session and RLS, when the device is online; or that answer was already seen today on this device (kept per user in IndexedDB, removed on sign-out). Transactions of any wallet count, including transfers. Offline with nothing recorded on this device the reminder is listed: the app never claims a transaction it cannot see.
- It disappears once a transaction is recorded (it is a condition), and is listed again the next day. Its key is the date, so each day is a new unread notification. Turning the setting off removes it.
- Tapping it opens the Wallets tab.

*Card due reminder* (replaces the centre's 7-day due notice of section 7.1)

- For each credit account (Credit Card or Loan) with a due day in every covered wallet, seen by **every current member** (the same audience as every other wallet notice): with N = days from today to the next due date (section 7.1), it is listed when 1 ≤ N ≤ the lead time (*Due in 3 days*, *Due tomorrow*) and when N = 0 (*Due today*). The due-today line is a separate, new unread notification.
- **A card with a statement** (card terms, section 7.2) whose statement has that due date: listed only while that statement has something **left to pay in full**, as *Visa: ₱8,000 left on the Nov 15 statement. Due in 3 days.* (the same amount the Accounts page shows). Paid in full, *Nothing to pay* or *Can't compute*: no reminder (the account still shows its statement status).
- **Any other credit account** (no terms, or no statement with that due date yet): listed only while something is owed, as today: *Visa: ₱12,000 owed. Due in 3 days.*
- Figures include pending outbox items, like the Accounts page. Keys: the account and due date (*soon*), and the account and due date plus *today*; amounts are never part of a key. A wallet whose data could not be loaded is left out as above.
- The Dashboard's *Needs attention* list and the account's due label keep the 7-day rule of section 7.1.

*Offline.* Both reminders are computed from the saved snapshots and this device's outbox; they never send, block, change or drop a queued item.

*Not in this slice:* reminders while the app is closed (web push, below), a per-card lead time, a due date changed for one statement, and reminders for other members' cards outside covered wallets.

**Deferred** (section 25): web push notifications (alerts while the app is closed, **promoted next**: VAPID keys, a push subscription table, an Edge Function sender on a schedule; it must be specified here before it is built) and reminders by email, muting a group or a wallet in the centre itself, a read state shared across devices, and notifications for edits or deletions by others. iOS PWA installation requirements apply when push is promoted.

---

# 17. Data Privacy

The application is intended for public distribution.

It must include:

- Privacy Policy page at `/privacy`
- Terms of Service page at `/terms`
- Account deletion (17.2)
- Data export (17.1)

Both pages are public (viewable signed out) and linked from the sign-in screen and the profile screen. Their legal text is written and reviewed separately; this specification is not legal advice. The Privacy Policy must describe at least:

- profile data collected (email, display name, avatar URL)
- financial data the user enters
- what co-members can see (display name and avatar only)
- the infrastructure processors (Supabase for authentication and database, Vercel for hosting)
- retention and anonymization after account deletion
- how to export or delete data

The implementation should consider the Philippine Data Privacy Act and applicable privacy requirements.

Do not expose private wallet data between unrelated users.

**Production email limitation:** the built-in Supabase mailer only reaches permitted addresses, so signup confirmation and password recovery for arbitrary public users require custom SMTP, which needs a domain we control. The project deliberately stays on free tiers with no custom domain during development and controlled testing. This is also why invitations use copy-link delivery. See the free-tier production strategy in `03-CHANGELOG.md`.

## 17.1 Data export

- One **JSON** file, generated client-side from data the user can already read (no extra privileges).
- Envelope: `schema_version`, `exported_at` (UTC), `exported_by` (user id), app name, and summary counts.
- Contents: the user's own profile (display name, avatar URL); wallets they belong to (active and archived) with their role and archived state; memberships (member id, display name, role); accounts, categories (with their kind), budgets, recurring rules (with an income rule's plan id) and their skipped occurrences (section 9.3), installment plans (section 9.5, with a loan's rate and interest category), reserved funds with their reserve schedule, entries (with their occurrence date and income plan allocation id) and skipped scheduled reserves (section 12.3), the wishlist items the user can see: their own private items and the items of their wallets (section 9.4), with their link and price entries (amount, seen date, note, who logged it), and all transactions of those wallets (with their recurring, wishlist, installment, loan-interest and reserved-fund link fields); each **transfer to another wallet** as the row of the wallet it belongs to, with its link id and direction (`wallet_transfer_id`, `wallet_transfer_leg`, section 10.1); the other wallet's id, name and account are included only when the user is a member of both wallets, and never for a user of one wallet; each wallet's mode, expense and income splits (method, percentages and shares) and settlements with their linked transfer id and that transfer's wallet id (section 9.6); income plans with their lines and allocations with their lines, income transaction id and whether they were applied automatically (section 12.4); events with their category limits, cover, repeat, previous event, adjustments (transaction id and added or excluded) and which members may adjust (section 12.2); the user's own income declaration (section 9.4); each account's credit limit and due day (section 7.1); each card's terms and its *Not charged* marks, and each transaction's `interest_statement_date` (section 7.2); computed account balances, labelled as derived. Amounts are integer minor units with a currency field.
- Includes historical data, including transactions whose creator/payer is now anonymized (exported as null / "Former member").
- **Receipts** (section 9.7): each wallet lists its attached receipts (a receipt detached by a transaction delete and waiting for clean-up is left out) with only these fields: `id`, `transaction_id`, `mime_type`, `size_bytes`, `created_at`, `uploaded_by` (the id while that person is a current member, otherwise null and *Former member*, like a creator) and `file`, the path of the file inside the receipts ZIP. The storage path and signed links are not exported. The summary counts include `receipts`.
- **Download receipts:** a second button in the same section saves one **ZIP** of the receipt files the user can view, built on the device from the same reads as *Open* (nothing is uploaded, no elevated access, no new service). Each file is at `receipts/{wallet_id}/{transaction_id}/{receipt_id}.{jpg|png|webp|pdf}`, matching `file` in the JSON. Files are stored without further compression (photos and PDFs are already compressed). Before downloading, the section shows how many receipts and their total size; with none the button is disabled (*"No receipts to download."*). Online only, like the export. A file that cannot be read (for example missing in storage) is left out and the result says how many were left out; the ZIP holds the rest.
- Excludes other users' email or profile fields, authentication data, invite tokens and the offline outbox.
- Export is offered before account deletion.

## 17.2 Account deletion

Principle: preserve valid financial records for other members, and remove the deleted user's identity.

| Situation | Rule |
|---|---|
| Owns a wallet with **other members** | Deletion is **blocked** until the user transfers ownership, removes the other members, or deletes the wallet. The UI lists the blocking wallets. |
| Owns a wallet where they are the **only** member | The wallet and its accounts, categories, budgets and transactions are deleted with the account. The confirmation names each affected wallet, and export is offered first. No other user's data is affected. |
| Member of shared wallets | Membership ends automatically; no prior "leave" step is required. |
| Transactions they created or paid | **Retained.** `created_by` and `paid_by_user_id` become anonymous (null) and display as **Former member**. Anonymized transactions are editable/deletable by the wallet owner only, except a **transfer to another wallet** (section 10.1): both of its sides are anonymized the same way, the pair stays unchanged and is **locked**, and nobody, owners included, can edit or delete it. |
| Recurring rules they created or are payer of (section 9.3) | **Retained**, anonymized the same way. Only the owner can manage an anonymized rule. A rule with an anonymized payer defaults the payer to whoever confirms. In a rule's split template the user becomes an anonymous (null) participant, which confirming drops like a former member. |
| Installment plans (section 9.5) | **Retained**, `created_by` anonymized like recurring rules. Only the owner can manage an anonymized plan. |
| Wishlist items (section 9.4) | Private items are **deleted**. Items in a wallet are **retained** with `created_by` anonymized, like recurring rules. |
| Wishlist price entries (section 9.4) | Deleted with a deleted private item. On items in a wallet they are **retained** with `created_by` anonymized; the owner or the item's creator can delete them. |
| Reserved funds, their entries and skipped scheduled reserves (section 12.3) | **Retained** with `created_by` anonymized. Only the owner can delete an anonymized fund. Funds of a wallet deleted with the account go with it. |
| Split shares and settlements (section 9.6) | **Retained** with the user anonymized (null) as participant, settlement party and `created_by`, so the other members' balances do not change. They show as *Deleted account*. Only the owner can delete an anonymized settlement. |
| Income plans and allocations (section 12.4) | **Retained** with `created_by` anonymized. Only the owner can manage an anonymized plan or allocation. Those of a wallet deleted with the account go with it. |
| Receipts (section 9.7) | Those of wallets deleted with the account are deleted (files first). In wallets the user leaves they are **retained** with `uploaded_by` anonymized. |
| Profile and avatar data | Deleted, including the income declaration (section 9.4). |
| Pending offline mutations | Deletion is **blocked** while the local outbox has pending mutations: *"Sync or discard pending changes first."* Pending changes are never discarded automatically. |
| Archived wallets | Treated exactly like active wallets in every row above (blocking, deletion with the account, membership ending). |
| Shared wallets afterwards | Always have exactly one owner; a deletion that would leave a shared wallet without an owner is refused. |

Deleting the authentication identity is a privileged server-side operation. It must re-verify the caller and re-check the blockers on the server rather than trust the client.

Implementation rules (Phase D9):

- **One atomic server call.** A `SECURITY DEFINER` database function derives the caller from the session (it accepts no user id), re-checks every blocker, anonymizes history, removes memberships and deletes the authentication user in one transaction. Any failure leaves everything unchanged. No service-role credential is involved.
- **Confirmation.** The user types `DELETE`; no password re-entry (so it works for password and Google users). The client sends the wallets it showed as "will be deleted"; if the server's own set differs (for example a member left or joined in the meantime) the call is refused with "your wallets changed, review again" and nothing is deleted. The client list never authorizes anything.
- **Anonymized income/expense.** An income or expense whose payer is a deleted account keeps `paid_by_user_id` NULL and shows **Former member** until a wallet owner explicitly picks a current member: editing the amount, note or date never makes the editor the payer. A transfer's creator becomes NULL; its payer stays NULL (a transfer never has one). Both sides of a transfer to another wallet are anonymized and the link is kept. Converting a transfer to income/expense defaults the editor as payer; converting to a transfer clears it.
- **Blocked by any pending local change.** Any item in the local outbox, in any status (pending, syncing, failed, blocked, conflict), blocks deletion; the outbox is re-read from storage at the moment of deletion and is never cleared or discarded by it. Deletion also needs a connection.
- **Local data.** After success the device signs out locally and removes that user's cached wallet snapshots; other users' cached data is untouched.
- **Known limit.** The server cannot see another device's outbox; changes still queued there will be rejected after deletion.

---

# 18. Security

Security requirements:

- Server-side authorization
- Secure authentication
- Protected database access
- Rate limiting (invitation creation and acceptance at minimum)
- Secure invitation tokens (section 6.2)
- Input validation
- Server-validated payer membership (section 9.1)

Receipt files (section 9.7) are kept in a private storage bucket whose access rules follow wallet membership and the transaction's rules; type, size and count are validated on the server, not only on the device.

Wallet invitations must not expose predictable or reusable authorization tokens.

---

# 19. Development Rules

The AI development agent MUST:

1. Inspect the existing codebase before changing architecture.
2. Reuse existing patterns where reasonable.
3. Avoid unnecessary rewrites.
4. Never invent undocumented business rules.
5. Ask for clarification when confidence is below 90–100%.
6. Make incremental changes.
7. Run tests after meaningful changes.
8. Verify migrations.
9. Verify authorization.
10. Verify mobile/PWA behavior.
11. Update documentation when behavior changes.

Development workflow:

```text
Analyze
↓
Plan
↓
Implement
↓
Test
↓
Verify
↓
Document
```

---

# 20. Architecture Principles

Prefer:

- Modular architecture
- Clear domain boundaries
- Reusable components
- Server-side validation
- Strong database constraints
- Deterministic financial calculations
- Testable business logic
- Offline-safe state management

Financial calculations must not be duplicated across unrelated UI components.

Create reusable services/functions for:

- Balance calculation
- Budget calculation
- Spending and income totals

---

# 21. Testing Requirements

Financial features require automated tests.

At minimum test:

### Accounts

- Opening balance
- Income
- Expense
- Transfer
- Multiple accounts

### Transfers to another wallet (section 10.1)

- Server: a member of both wallets records one (Owner or Member); a member of only one wallet, a former member, a non-member and anon are refused with the same message as an unknown account (the other wallet is never revealed); accounts in the same wallet, an account of a third wallet, the same account, a different currency and either wallet archived (MW002) are refused; both rows and the link are created together or not at all; a retry with the same link id returns the same pair and the same id with other inputs is refused; the two sides have the same amount, date, note and version, `created_by` is the caller, no category, payer, split or destination
- Edit and delete: only the recorder while a member of both wallets; the owner of either wallet, another member, a former member and anon are refused; edit changes amount, date and note on both sides in one call and a stale version is refused with nothing written; delete removes both sides and the link; a direct edit or delete of either row through the transaction calls, a change of type, account or link fields, is refused with MW025 (also for the recorder and the owners); refused while either wallet is archived; the recorder leaving either wallet or deleting their account leaves the pair unchanged and locked, and rejoining restores control; deleting one wallet keeps the other side with its balance, not editable, deletable only by its recorder; account deletion anonymizes both sides
- Not combined: refused as a settlement's transfer (new or linked), installment or loan payment, extra payment, wishlist funding or withdrawal, recurring occurrence, receipt, split, event adjustment or fund link, and not listed under *Already recorded*
- Figures: both account balances move once; sending and receiving Total Balance, Owed and Net Worth change as in section 8.1; never income, spending, a category, a budget, an event or an income plan figure; Reports with both wallets selected cancel in Total Balance and Net Worth month by month and with one wallet they do not; Account analysis, Forecast, affordability and the Dashboard use the balances; the transactions CSV and the JSON export list each side with direction and link, and give no other-wallet detail to a member of one wallet
- Offline and UI: recording is not offered offline and never queued; a queued edit or delete of either side becomes BLOCKED (MW025) and is never dropped; the form shows *To wallet* only with another active wallet, the other wallet's accounts only, the labels for a member of both and of one wallet (*from Alice (another wallet)*), *Payment* into a card, no other wallet name for a member of one wallet; layout holds at 320 px to 1440 px

### Budgets

- Normal spending
- 80% threshold
- Exactly 100% is Exceeded
- Over-budget
- Rollover: unspent and overspent carry; chains across consecutive months; ends at a month without a budget or with rollover off; a limit of zero or below is Exceeded; editing a past expense changes later months; pending outbox items move the carry
- Rollover setting: owner can set it on create and edit; a member, a non-member and a former member cannot (RLS)
- Offline budgets: add, change and delete queue and replay; replaying the same item (lost response, two tabs) is idempotent; folding into a never-sent item and dropping a never-sent new budget; a sent or warned item can't be changed; ordering with transaction items in one run; CONFLICT when changed or deleted first or when the category and month already have a budget, delete of a gone budget succeeds; BLOCKED for a former owner, a member, a non-member, another wallet's budget and a deleted category, never dropped; items never sent for another user and kept across sign-out; pending figures and carry on the Budgets page and Dashboard; carry unavailable when a waiting change needs unloaded months; old snapshot without a version refuses offline edit; account deletion, wallet archive/delete and category delete refused with a queued budget item; server: version raised on every update, RPC allowed for the owner and refused (FORBIDDEN, nothing written) for member, non-member, former member and cross-wallet

### Shared Wallets

- Owner permissions
- Member permissions
- Member editing own transaction
- Member attempting to edit another member's transaction
- Invitation lifecycle (expiry, single use, revoke, generic error)
- Ownership transfer (atomic, exactly one owner)
- Payer validation (current members only)
- Account deletion blockers and anonymization

### Offline

- Create transaction offline
- Reconnect
- Sync
- Duplicate prevention
- Conflict handling

### Recurring transactions

- Schedule: weekly, monthly and yearly with intervals; day 29-31 and Feb 29 fall to the month's last day and return to the original day; end date; paused rules; year change
- Due, upcoming and handled states; 12-per-rule cap with the "earlier" count; nothing created automatically
- Confirm records a normal transaction with the link fields, from the server path and from outbox replay; the link fields cannot be changed by an edit
- Duplicate prevention: a second confirmation of the same occurrence (another member, another device, replay) is rejected by the server and becomes BLOCKED, never a second transaction; replay of the same UUID stays idempotent
- Outbox items in every status mark their occurrence as handled; dismissing a blocked item makes it due again
- Skip and Unskip; skip refused when a linked transaction exists; deleting a linked transaction makes the occurrence due again; deleting a rule keeps its transactions
- RLS: owner and member create rules; member edits/deletes own only; owner manages all including anonymized; any member confirms and skips; non-member, former member and anon denied on rules, skips and linked inserts; archived wallet refuses confirm and skip; account or category used by a rule cannot be deleted
- Account deletion anonymizes rules; export includes rules and skips
- Split template: only on an expense or income rule (a transfer rule is refused); participants current members on set or change, an unchanged template with a former participant accepted on edit; shares sum to the rule's amount; a type change removes it; only who may edit the rule may change it; new rule in a Split wallet defaults to Equal among all current members; confirm pre-fills the split for the form's amount and payer, drops a former or anonymized participant (Equal recomputed, Exact and Percentage show what is missing and block Save), starts *Not split* with no template, in a Shared Log wallet, without a saved member list, or from an old snapshot (with its note); the template is kept in Shared Log and unchanged by a confirmation; offline confirm with a split replays with the expense and becomes BLOCKED when a participant left; account deletion anonymizes the user in templates; export includes the template

### Archived categories and colours

- Archived categories are left out of every new-entry picker and quick suggestion, and still listed (marked) in filters and Reports; archiving a parent hides its subcategories, and unarchiving restores only those not archived on their own
- Editing a transaction with an archived category keeps it; figures in the Dashboard, Budgets and Reports are unchanged by archiving
- The server accepts a transaction (direct and outbox replay) whose category is archived
- Archive refused for a budget in the current or a later month and for a rule that has not ended (paused included), also through a subcategory; allowed for past-only budgets and ended rules; the error names the budget or rule
- Duplicate name of an archived category is refused with the unarchive hint
- Colour: only the eight palette names; refused on a subcategory; subcategories display their parent's colour; a snapshot without the new fields reads as active and uncoloured
- RLS: the owner can archive, unarchive and set colour; a member, a non-member, a former member and anon cannot

### Appearance

- Choice read from storage (System, Light, Dark; missing, invalid or unreadable storage = System), saved on change, applied before the first render; System follows the device setting and its live changes
- Dark token set: text tokens at least 4.5:1, UI-component borders, category, chart and status colours at least 3:1 on the dark surfaces they sit on
- Profile section usable at phone width with 44 px targets; no page overflow in either scheme

### Financial calculations

Test:

- Zero income
- No budgets
- Multiple budgets
- Multiple accounts
- Total Spent includes unbudgeted expenses
- Transfers excluded from income and spending

### Reports

- Per-month Monthly Income, Total Spent, Budgeted Spent, Total Budgeted and Total Remaining equal the Dashboard's for the same wallet and month, including with pending outbox items
- Several wallets: totals are the sum of the per-wallet figures, and categories stay separate per wallet
- Subcategory spending rolls up to its parent; uncategorized income gets its own bucket
- Transfers excluded; anonymized rows counted; blocked and conflicted outbox items not counted
- Six-month window boundaries (year change, no future months) and months with no data
- Offline: snapshot used, and a wallet without a snapshot is named, not silently dropped
- Net Worth report: month-end balances include only transactions dated on or before month end; transfers between asset and credit accounts move Total Balance and Owed but not Net Worth; the current month equals the Dashboard; several wallets sum; a snapshot from before this change is named and left out
- Custom range: From = To, exactly 24 months, 25 refused, To after the current month refused, a year change inside the range, stepping by the range length, a remembered range that became invalid falls back
- My share: 1, 2 and 3 members; amounts that divide and that leave 1 or 2 centavos (noted, never dropped); negative Net Worth rounds toward zero; several wallets sum per-wallet shares; a snapshot without members is named and left out
- My share in other reports: split shares by stored share, user not a participant gets nothing, unsplit fully to the user only when they paid or received it; equals the *You* line of *Whose share*; categories add up to My spending and My income; subcategory rolls up; last-year month uses the same rule; settlements never counted; pending with a split counts, blocked and conflicted do not; one toggle drives all four reports and is remembered; CSVs follow it; a snapshot without payers or splits is named and left out; Budget performance, Account analysis and member reports unchanged
- My share of Net Worth with split balances: equal share + net from splits and settlements dated on or before month end (a split or settlement dated after it not counted, the current month counts all); owed adds, owes subtracts; a wallet without splits unchanged; Split balance column and CSV column; a former member's open balance not redistributed; a snapshot without settlements or splits is named and left out of My share only
- CSV: report files equal the on-screen tables (pending counted, blocked and conflicted not); transactions file has exactly the listed columns, no ids, recorded-by or emails, *You* / name / *Former member*, status pending; amounts with two decimals from minor units (including negative and the safe-integer bound); quotes, commas and newlines in notes; formula-like cells prefixed; byte-order mark
- Reserved funds report: entries and linked expenses dated in the month and on or before month end (a later one not counted, the current month counts all); per-fund clamp at zero with *Overspent by*; Available = month-end Total Balance − Reserved, equal to the Dashboard for one wallet in the current month; a deleted fund's linked expenses not counted as spent from funds; pending linked expense counts, blocked and conflicted do not; several wallets sum; a wallet without funds data or Net Worth data named and left out; no funds shows the empty state; CSV equals the monthly table
- Live updates: a change on a selected wallet shows the banner and changes no figure until Refresh; Refresh keeps period, detail month and toggle; unselected wallets are not subscribed; subscriptions end on leaving Reports
- My part in Budget performance: a budget's My part equals the user's report-13 spending in its category and subcategories; split by stored share, unsplit only when the user paid; spending outside budgeted categories not counted; whole-wallet figures unchanged in both views; settlements never counted; pending with a split counts, blocked and conflicted do not; a wallet without payers or splits named and left out; CSV column follows the toggle
- Forecast: basis = the last three full months, fewer for a wallet that started later, none gives the empty state; averages rounded down to the centavo; equals Monthly Income and Total Spent of the basis months; several wallets sum per-wallet figures; still-expected this month never below zero; Projected Net Worth = today's Net Worth + remaining expected net, transfers ignored; independent of the period; pending counted, blocked and conflicted not; a wallet left out of Net Worth named and left out; CSV equals the table
- Forecast sources: recurring-rule transactions and loan interest left out of the usual average and added from schedules (nothing counted twice); unhandled income/expense occurrences in the month (skipped, linked, queued in any state, paused rules and ended rules add nothing; transfers never); loan interest of payments not on the server (a queued payment keeps it); installment and loan payments shown only, never in net or Net Worth; ended or completed plans add nothing; this month's Expected = So far + Still expected, earlier overdue items not added; income plans divide scheduled income by destination with Not planned, a plan larger than the amount not applied, figures unchanged; a wallet without recurring data or links forecast from whole history and named; plans not loaded named; CSV equals both tables
- Affordability (report 20): spendable now = Total Balance − Reserved (negative balances, cards and loans never in it); card balances counted in full minus unhandled card-installment payments per card, never below zero; loan payments and card installment payments subtracted in their months, loan interest taken out of spending (not counted twice), scheduled reserving subtracted, planned fund spending not; the purchase lowers the chosen month and every later one and the lowest point decides; buffer none or next month's expected spending; Fits / Tight / Doesn't fit yet at the boundaries (exactly the buffer fits, exactly zero is tight); first later month that fits, or none within the horizon; future months and a 12-month horizon; several wallets sum and one wallet alone; split wallets in full; no history (balances and scheduled items only); funds unknown named; history-only wallets; overflow shows Can't compute; never records anything. Follow-ups: one account = balance − its earmarks + scheduled items to and from it only (income in, transfers in and out, expenses, payments by pay-from account, reserving of its funds), usual figures and cards not counted, buffer = next month's scheduled money out; card minimum = latest statement minimum − paid, never below zero and never above the in-full amount, cards without a known minimum in full and named; My share = equal share of each wallet's free money + today's split balance, wallets without members or split data named and left out, leftover centavos named; Dashboard entry opens with the Dashboard's wallet when selected, else all with a note, and with no wallet selected selects the Dashboard's wallet (never replaces a non-empty selection); Wishlist entry with no wallet selected selects the item's wallet (a private item leaves it empty, a non-empty selection is never replaced); overflow in each mode
- Forecast extensions: 3 / 6 / 12-month horizons (12 months crossing a year, schedules, loan interest and payments to the last month, Projected Net Worth cumulative); per-category usual figures add up exactly to usual spending (largest remainder), subcategories roll up, scheduled spending by the rule's and the plan's interest category, unknown category as Other scheduled, this month clamped per category; Use my budgets: own budget, latest earlier budget repeated, none from the basis months on = usual, budget covers recurring and loan interest of its category (larger of limit and scheduled, never both), this month's largest of 0 / limit − So far / scheduled, carry-over from past months, overspending carried as a lower limit only when the budget carries over, a limit at or below zero forecasts the scheduled items only, income unchanged; shortened and paid-off loans add no interest or payments for Not needed rows over 12 months; reserved funds advisory only (figures unchanged), scheduled reserving stops at the target across months, handled by entries (waiting included) and skips, planned fund spending at the target date's month; empty history gives the empty state for every horizon; split wallets count in full in Whole wallets; both CSVs equal the tables
- Forecast My share: Split wallet usual and So far from the user's report 13 rows (stored shares, unsplit fully to who paid or received, nothing for others' unsplit items), Shared Log and personal wallets as the equal share of the whole figures (1, 2 and 3 members, uneven centavos rounded toward zero, categories and accounts by largest remainder adding up exactly); recurring split templates (equal recomputed without a former member with the leftover to the payer, exact and percentage kept, a template that no longer adds up uses the saved share and is named), rules without a template (user's, another member's, whoever confirms), templates not saved named; an income split and a split income rule; loan interest, payments, cards, Reserved and reserving as equal shares; settlements never counted as income or spending; Projected Net Worth starts at My share of Net Worth today (equal + split balance) and adds my expected net; Use my budgets ignored in My share; mixed Split and Shared Log wallets sum; wallets without members, split balances or payers named and left out, none left gives the message; empty history gives the empty state; CSVs equal the My share tables; Can I afford this? in My share equals the formula over My share of the Forecast plus the split balance today
- Events report: events sharing a day with the period (one ending the day before or starting the day after is left out), newest first, wallet label with several wallets; figures equal Compare events totals; whole event with the edge note; pending items and waiting choices counted; toggle changes nothing; a wallet without a snapshot or with an old one is named and left out; empty state; CSV equals the table
- Income plans report: each wallet and month equals the Plans view's monthly view (Income, Planned, Unallocated, without a plan, per-destination Spent and Reserved this month); several months and wallets sum; period actual counts only months with a planned amount; categories, funds and Other labels stay per wallet and are labelled with the wallet; deleted destinations planned only; pending outbox income and expenses counted, blocked and conflicted not; the My share toggle changes nothing; a wallet without a plans or funds snapshot offline is named and left out; empty state; both CSVs equal the tables

### Wishlist

- Status: waiting, still want it (wait-until today and earlier), planned, bought (server or outbox purchase), cancelled; Keep, Drop and reopen
- Ask me later: tomorrow, 7 and 30 days set wait-until from today and keep the decision waiting; the item is Waiting until that date and Still want it? on it; offered only for Still want it?; disabled offline; by a member who did not create the item; the notification leaves and returns unread
- Dashboard card: only the selected wallet's open items (private, other wallets', bought and cancelled left out); hidden with none; count and total Left; Still want it? first, then target date (none last), then name; at most 3 and *+N more*; Funded and Left equal the Wishlist tab, including a pending funding transfer and a pending purchase (the item leaves the card); offline from the snapshot; no snapshot and a failed load leave the card out without an error
- Funded = linked transfers in − linked transfers out of the funding account; never below zero; Left and progress at 0%, partial, exactly 100% and over; editing or deleting a linked transfer changes Funded
- Funding transfers leave Total Balance, Net Worth, income and spending unchanged; the purchase counts as spending
- One purchase per item: a second (another member, device or replay) is rejected and becomes BLOCKED, never a second expense; deleting the purchase reopens the item; replay of the same UUID stays idempotent
- Linked transfer refused when the item is in another wallet or the funding account is on neither side; link fields cannot be changed by an edit; item deleted meanwhile records the transaction without a link
- Wallet and funding account cannot change once linked transactions exist; funding account must be an asset account of the item's wallet
- Work time: hourly rate rounding, less than 1 hour, hours, weeks, no declaration; uses the viewer's own declaration
- Total Balance hint at, below and above the amount left, including pending outbox items
- Card actions: Keep, Drop and Ask me later on a Still want it? item (disabled offline, by a member who did not create the item, the card reloads and a dropped item leaves it); Add funds and Mark bought on Waiting and Planned items open the same prefilled form as the tab (with the item's fund link on Mark bought), work offline, are hidden in an archived wallet and without a funding account (Add funds), and return to the Dashboard after saving
- Link: https and http accepted; other schemes (javascript:, data:, ftp:), spaces and over 2,000 characters refused by the server and the form; cleared with an empty field; opens in a new tab with no referrer; shown as the host name; private item's link visible to its creator only
- Price history: any member logs a price (also on another member's item and in an archived wallet); amount > 0 and a seen date not in the future; target unchanged; latest by seen date then logged time, lowest with two or more; delete own entry, item creator or owner deletes any, another member cannot; a former member cannot read or write, their entries stay; another wallet's member and anon see nothing; entries follow a moved or private item (then visible to the creator only) and go with a deleted item or wallet; account deletion keeps wallet entries anonymized and deletes a private item's; offline from the snapshot, writes disabled
- RLS: a private item is visible and writable only by its creator (another user, a co-member and anon denied); a wallet item is visible and editable by every current member and denied to non-members, former members, other wallets and anon; delete, unassign and move by creator or owner only (owner also for anonymized); the income declaration is readable and writable by its owner only and never through co-member functions
- Account deletion deletes private items and anonymizes wallet items; export includes visible items, link fields and the user's own declaration only

### Notifications

- Each event is listed exactly when its condition holds and disappears when it clears: recurring due and upcoming (handled by server, outbox in any status, or skip), credit due within 7 days only while owed, over limit, budget at 79%/80%/99%/100% and a limit of zero or below, wishlist still want it, target date within 7 days or passed, fully funded, and none of these once bought or cancelled
- Figures and states match the Dashboard, Budgets, Upcoming & due and Wishlist for the same data, including pending outbox items; archived wallets are left out
- Read state: stable keys; opening marks all shown as read; a state change (upcoming → due, 80% → exceeded) and a condition that clears and returns are unread again; keys for a wallet that failed to load are kept
- Co-member activity: only others' creations after last seen, grouped per member and wallet, own transactions never; first look starts from now; opening moves last seen; offline shows the note; the query selects only id, wallet_id, created_by and created_at
- Read keys and last seen are per user and removed on sign-out; another user on the same device never sees them
- A wallet with no snapshot offline is named and left out, never shown as having nothing due
- Reminders: log reminder listed only when on, at or after its time, with nothing recorded today (outbox create of today in any status, server answer, or today's saved answer); listed offline when nothing is known; gone once recorded; a new key each day; never with an amount or name. Card due reminder: listed at N = lead time down to 1 and at 0 (new key), not at lead time + 1, not after the due date; statement cards by what is left on the statement with that due date (none when paid in full or nothing to pay), other credit accounts by what is owed; lead time 1/3/5/7 and its default; Needs attention keeps 7 days; settings per user, removed on sign-out
- Account form statement day: creates terms with only the statement day, changes the day and resets Track from, cannot be emptied while terms exist, needs a due day
- Device alerts: none while visible, off, muted or for an already alerted or read key; one alert for new unread keys while hidden, body = counts per group in order with no names or amounts; turning on / unmuting / returning to the background brings no old ones; alerted keys pruned like read keys and kept for a wallet that failed to load; permission granted, denied and unsupported states; setting per user, removed on sign-out; tapping opens the centre; the service worker still precaches the app shell only

### Installments and loan schedules

- Payment amounts: equal parts rounded down with the remainder on the last; total with and without fee; N = 2 and 60; amounts that don't divide; sums equal the total exactly; overflow guard
- Schedule: monthly from the first payment date, day 29-31 and Feb 29 rules, year change
- Due, upcoming, handled (server link, outbox item in any status), no skip; completed; End plan and Resume; Remaining
- Creating from the form records purchase, fee and plan atomically (a failure leaves nothing); converting an expense records fee and plan; an expense in two plans, an income, a transfer, an expense of another account type or wallet, and a pending expense are refused; a retried call with the same ids is idempotent; loan schedules have no purchase or fee; archived wallet refuses creation
- Confirm records a normal transfer with the link fields (server path and outbox replay); the link cannot be changed by an edit; a second confirmation is rejected and becomes BLOCKED; a confirmation for another wallet's plan, a wrong destination or a number outside 1..N is refused; a deleted plan records without the link; deleting a payment makes it due again
- Owed, Net Worth, Total Spent and budgets: the purchase and fee are spending at purchase; payments are transfers and never spending

### Card statements and interest

- Statement dates: statement day 1, 15, 28 and 29-31 in short months and Feb 29; Track from on and between statement days; December to January; due date after the statement date (due day before, after and equal to the statement day)
- Statement balance counts transactions dated on or before the statement date only; a card in credit gives ₱0; paid toward it counts transfers in and incomes from the day after the statement date through the due date, never expenses; status Nothing to pay, Paid in full, Minimum paid, left to pay, Not paid in full after the due date
- Minimum payment: percentage only, amount only, both (larger wins), capped at the statement balance, none without terms; round half up at .5 and just below
- Interest: none when paid in full by the due date, none without a rate, rounded half up, ₱0 result gives no charge; dated the next statement date; a confirmed charge counts in the next statement; overflow guard on amount × rate (Can't compute, never a clamped figure)
- Charges: due, upcoming, handled by server link, outbox item in any status or Not charged; cap of 12 due with the earlier count; a change of terms affects only unhandled charges
- Confirm records a normal expense with the link (server path and outbox replay); a second confirmation is rejected and becomes BLOCKED; the link cannot be changed and the account and type of a linked expense cannot change; a link on an income, a transfer, a non-card account or a card without terms is refused; deleting the expense makes the charge due again; a confirmation for a charge marked Not charged removes the mark
- RLS: the owner sets, changes and removes card terms; a member, a non-member, a former member and anon cannot; a Loan or asset account and a card without a due day refuse terms; a type change away from Credit Card removes them and removing the due day is refused while they exist; any current member marks and undoes Not charged, a non-member, a former member and another wallet's member cannot; Not charged is refused while a linked expense exists and in an archived wallet
- RLS: owner and member create; member changes/ends/deletes own only; owner manages all including anonymized; any member confirms; non-member, former member, other wallet and anon denied on plans and linked inserts; the plan's fixed fields cannot be updated; an account used by a plan cannot be deleted
- Account deletion anonymizes plans; export includes plans and link fields
- Loan interest: level payment and each interest rounded half up, remainder on the last payment, principal parts sum to the principal and the final balance is 0 (worked example; 1 bp and 100%; N = 2 and 60; large principal near the safe limit; refused too-small and over-limit schedules); a rate of 0 gives exactly the plain schedule; rate parsing (two decimals, bounds, no floats); device and server compute identical schedules for a grid of inputs
- Loan interest recording: confirming a linked payment records the interest expense in the same insert (online and outbox replay), a replay records it once, an unlinked or deleted-plan payment records none, deleting the payment deletes it, editing the payment leaves it; a card plan with a rate, a rate without a category, a category of another wallet or an income category, and changing the rate are refused; RLS: owner and member create schedules with a rate; member changes the interest category of own plans only, owner of all; non-member, former member, other wallet and anon denied; a category used by a plan cannot be deleted

- Loan follow-ups: add-on interest (total half up, principal and interest each rounded down with the rest on the last payment, parts sum to P and T exactly, worked example, P smaller than N refused, overflow refused); 2 and 360 payments for loans with each method, 61 refused for card plans and accepted for loans, payment number 360 accepted on a confirmation; extra payments recalculate the rest keeping the term for each method (no rate, declining balance, add-on with interest unchanged), several extras in order, an extra after 0 payments, payoff gives ₱0 later payments that are never due, listed or forecast, an extra above the amount owed or leaving a rest too small to spread is refused; device and server give identical schedules for a grid including add-on, extras and 360 payments; interest recorded at confirm uses the recalculated schedule; RLS: owner and member record extras, non-member, former member, other wallet and anon denied, ended / completed / paid-off plan, card plan, non-contiguous payments and archived wallet refused, retried ids idempotent; the transfer's amount, accounts, type and date locked, note editable; deleting it removes the record unless a later payment is recorded; deleting the plan keeps the transfer; the method is fixed and needs a rate
- Loan safety and shortening the term: *Shorten the term* keeps the payment and ends earlier for each method (declining balance, no rate, add-on keeping each due payment's interest and dropping the rest), down to 1 payment, never later than before, the last payment carries the remainder half up; mixed lower/shorten extras in both orders and at the same position; an extra larger than the balance refused; long terms (360); zero rate; deleting an extra in either mode restores the schedule; device and server give identical schedules for a grid with choices; interest at confirm uses the shortened schedule; a confirmation of a payment no longer needed is recorded with no interest; an extra on a shortened, completed plan refused; RLS: owner and member record either choice, non-member, former member, removed member, other wallet and anon denied, an unknown choice refused, retried ids idempotent with the choice; deleting an earlier extra of a paid-off loan refused (MWL03) for owner and member, online and through the mutation RPC used by the outbox, the payoff deletable and then the earlier ones; a whole-wallet delete and deleting the plan still work

### Events

- Boundaries: an expense dated the start date and the end date counts; the day before the start and the day after the end do not; status at local 23:59 on the end date is Active and at 00:00 the next day is Ended (same for Upcoming → Active)
- Only expenses count: income is reported apart, transfers ignored; category limits roll subcategories up to the parent
- Total and category limits at 0, below 80%, exactly 80%, exactly 100% and over; *Left* / *Over by*; the over-total note when category limits add up to more than the total
- Pending outbox items count; an offline transaction dated inside the event counts after sync; editing a transaction's date moves it in or out
- Summary: by category, by payer (anonymized former member), by day with daily average, top five with ties, income total
- Overlap refused on create and edit (including end = other start), also for concurrent requests; allowed across wallets; End now on Active only; deleting an event leaves every transaction unchanged
- RLS: owner creates, edits, ends and deletes; a member can read but not write; a non-member, a former member, another wallet and anon are denied; the owner can still manage events in an archived wallet
- Cover: chosen accounts, chosen categories (subcategories roll up), both, neither; a limit outside the chosen categories, another wallet's account or category, and a new archived category are refused; a covered account or category cannot be deleted
- Adjustments: add from outside the dates and outside the cover counts; added to B is taken out of A; exclude takes it out of every event; remove and include again restore the date rule; an adjustment on income, a transfer or another wallet's transaction is refused; an added expense that becomes income stops counting and counts again when it is an expense again; deleting the transaction or the event removes its adjustments
- Permission: owner adjusts; a member adjusts only while allowed; allowing, stopping, removal, leaving, rejoining and ownership transfer; a member can never change the event itself or the permission; former member, non-member, other wallet and anon denied
- Repeat: next dates for every year and every N months, Feb 29 and day 31, same length; *Create next* only once Ended and only until a next exists; one next per event; deleting either end removes the link
- Comparison: 90-day window, days of other events and before the wallet left out, expenses counted in any event left out, under 7 days says not enough history, rounding down, previous event figures
- Notifications: starts within 7 days (day 8 not, day 0 Active), 79%/80%/99%/100% for an Active event only, category limit over only when Exceeded
- Event in the transaction form: shown only for an expense, to the owner or an allowed member, online with server data or offline from a current snapshot, active wallet, not for installments; starting state for added, excluded, by-date and a waiting choice; the by-date hint follows date, account and category; By date / Add to / No event send exactly one call with the start state and nothing when unchanged; a queued save queues the choice after it; a refused choice keeps the transaction
- Comparing events: default selection (newest six Active or Ended) and series selection both ways; totals equal each event's summary; by-category rows and order, limits, Uncategorized; adjustments and pending items counted; offline from the snapshot; both CSVs equal the tables (negative *left* when over, empty percentage and daily average where none is shown, Uncategorized, empty limit), file names from the oldest start and newest end
- Queued event choice: queued after a queued transaction and replayed after it; sent at once when the transaction is saved; a lost response replays as done; one open choice per expense (replace, drop when back to the start state, busy when sent or warned); deleting the expense drops it; conflict when someone changed the state first or an event was deleted; blocked when no longer allowed, not an expense or the transaction did not sync; never sent for another user; counted while waiting, left out when CONFLICT or BLOCKED; offline offered only from a current snapshot
- RLS for the event choice call: owner and allowed member succeed; a plain member, a former member, a non-member, anon, another wallet's transaction or event refused; idempotent replay; base mismatch is a conflict and changes nothing

### Reserved funds

- Reserved = reserve − release − linked expenses; *Overspent by* when below zero; progress at 0, 99.99%, exactly 100% and over; no progress without a target
- Free per account and Available to spend per wallet, including pending outbox expenses; over-reserved account and negative Available; asset accounts without funds have Free = balance
- Reserve and release are never transactions: balances, Total Balance, Net Worth, Budgets, Events and every report except Reserved funds are unchanged by them
- UI caps: reserve ≤ Free, release ≤ Reserved, Spend from fund ≤ Reserved
- Linked expense: offline create counts at once and syncs; edit amount moves Reserved; delete gives it back; type or account change refused on the server and BLOCKED offline; insert after the fund was deleted is recorded without the link; wishlist purchase carrying both links
- Server: a fund link on income, a transfer, another account or another wallet's fund is refused; a credit account for a fund is refused; account change refused while the fund has linked expenses; a wishlist item or event links to at most one fund and to the fund's wallet only; deleting the item or event clears the link; an account holding a fund cannot be deleted
- RLS: owner and member create, edit, reserve and release; member deletes own fund only; owner deletes any including anonymized; entries cannot be updated; non-member, former member, another wallet and anon are denied on funds, entries and linked inserts; archived wallet allows fund writes but refuses linked expenses
- Account deletion anonymizes funds and entries; export includes funds, entries and the link field
- Offline reserve and release: queued and replayed in order with transaction and budget items; replaying the same item (lost response, two tabs) writes one entry; online with an empty outbox sent at once, a network failure queues the same id; pending entries move Reserved, Free, Available, the account and linked item/event figures, the Upcoming & due card and the notifications at once, BLOCKED and CONFLICT do not; a synced entry still in the outbox counts once; a queued scheduled reserve handles its occurrence; CONFLICT when the fund was deleted first; BLOCKED for a former member, a non-member, an occurrence already recorded and an invalid entry, never dropped; items never sent for another user and kept across sign-out; fund delete, wallet archive/delete and account deletion refused with a queued entry; server: owner and member allowed, non-member, former member, another wallet's fund and anon refused with nothing written
- Scheduled reserving: weekly and monthly every N with the month-end rule; due, upcoming and handled (entry or skip); 12-per-fund cap with the earlier-count note; nothing due or upcoming while fully reserved and listed again when Reserved drops; no target follows the end date only; suggested amount = min(amount, Left to reserve); the Free cap still applies
- Server: schedule fields all set or all empty; one entry per (fund, occurrence date), a second is refused; an occurrence date only on a reserve entry; skip refused when an entry exists; an entry removes the skip; concurrent skip and reserve cannot both succeed; deleting the fund deletes skips and never changes entries
- RLS for schedules and skips: owner and member set, change and remove schedules and skip or unskip; non-member, former member, another wallet and anon are denied
- Fund notifications: scheduled reserve due and upcoming; fully reserved at exactly 100% and not at 99.99%; target date at 7 days, 8 days and passed, and none once fully reserved or without a target; overspent; over-reserved account; figures match the Reserved view including pending outbox expenses; archived wallets left out

### Credit cards, loans and Net Worth

- Total Balance counts asset accounts only; Owed is minus the sum of credit balances; Net Worth equals the sum of all accounts, which is the old Total Balance
- An expense on a card raises Owed and counts as spending; a payment (transfer into a card or loan) lowers Owed and Total Balance by the same amount, leaves Net Worth unchanged, and is never spending
- Overpaid card reduces Owed; credit accounts in credit overall show "In credit"; display of Owed, Paid off and In credit per account
- Limit status at 79.99%, 80%, exactly 100% and above; available credit going negative; paid-off and in-credit cards use 0
- Next due date: due day today, tomorrow, already past this month, day 29-31 in short months, December to January; no due label when nothing is owed
- Pending outbox items move Owed, Net Worth and limit status
- RLS: the owner can set and change limit and due day, also after the account has transactions; a member, a non-member, a former member and anon cannot; an asset account rejects both; a type change to an asset type clears them; limit must be greater than zero and due day 1 to 31

### Split mode

- Shares: Equal with amounts that divide and that leave 1 or 2 centavos (to the payer, or the first participant by name when the payer is not in it); ₱0.01 among 2; Percentage with two decimals and leftover; Exact that adds up and that does not (refused); shares always add up to the amount
- Nets: payer in and not in the split; several expenses and settlements; nets add up to zero; a settlement larger than the debt turns it around; former members and a deleted account keep their balance; pending outbox items count, blocked and conflicted do not
- Suggested payments: minimal list, deterministic ties, none for a deleted account, all zero gives *All settled up*
- Server: split only on an expense or income (a transfer is refused) in a wallet the caller may write; participants current members on set or change, an unchanged split with a former participant is accepted on edit; shares sum to the amount and are not negative; type change removes the split; replay of the same create does not duplicate shares; a split in an archived wallet is refused like any transaction write
- Mode: owner switches both ways; member, non-member, former member and anon cannot; refused while archived; no existing expense changes
- RLS for splits and settlements: members read; settlement recorded by payer, receiver or owner and deleted by the recorder or owner; another member, non-member, former member, another wallet and anon are denied; settlements allowed while archived
- Offline: split create and edit replay with the expense; a departed participant makes the item BLOCKED and nothing is dropped
- Leave and remove show an open balance and still succeed; account deletion anonymizes shares and settlements; export includes mode, splits and settlements
- Pairwise: pair amounts from splits paid by either side, minus settlements in both directions; the payer's own share counts in no pair; each member's pairs add up to their net; zero pairs left out; own pairs first, largest first with name ties, others collapsed; former member and deleted account labels, no *Settle up* with a deleted account; *Settle up* shown only to payer, receiver or owner and pre-filled with the pair; pending items count, blocked and conflicted do not; detail lists only that pair's expenses and settlements newest first with note, category or *Split expense*; an old snapshot without notes shows *Split expense*
- Reports *Whose share*: shares counted per participant, payer not in the split gets nothing, unsplit to the payer, leftover centavos as stored; lines add up to Total Spent every month; the same for Income by member (receiver, Monthly Income), with one shared toggle for both reports; former member and deleted account shares on the *Former member* line; pending items with a split count, blocked and conflicted do not; settlements change nothing; CSV follows the toggle; an old snapshot without splits names the wallet and leaves it out
- Other flows: wishlist *Mark bought*, *Spend from fund* (also from a wishlist fund), voice add and *Pay in installments* start *Split equally* in a Split wallet and save the split with their links; *Not split* and other methods work; none of them shows the section in a Shared Log wallet; funded, reserved, cap and plan figures use the full amount; offline replay of the linked expense with its split, BLOCKED when a participant left; installment fee follows the purchase (Equal and Percentage carried, Exact to Equal, Not split to Not split) with the leftover rule for the fee amount; server: purchase and fee splits validated, an invalid one refuses the whole call and records nothing, a retry with the same ids is idempotent
- Split income: the receiver owes each other participant their share (nets and pairs with the opposite sign to an expense), receiver in and not in the split, leftover centavos to the receiver; nets add up to zero and each member's pairs add up to their net with expenses, incomes and settlements mixed; a new income starts *Not split*, a new expense *Split equally*; a type change between expense, income and transfer removes the split and a new one can be set in the same edit (server and form); pair detail shows *Split income* / *Income*; open-since date counts split incomes; an income rule's template prefills confirm (new income rule starts *Not split*); offline create and edit replay with the income, BLOCKED when a participant left; income plans and every other figure use the full amount; an old snapshot without transaction types is treated as one without splits (Balances need a connection, notifications and *Whose share* leave it out); export includes income splits
- Converted-expense fee: in a Split wallet the fee starts from the expense's split (Equal and Percentage carried, Exact to Equal, unsplit to unsplit); a former or anonymized participant is dropped with the note (Equal recomputed, Percentage shows what is missing and blocks Save, none left gives *Not split*); the method can be changed before saving; no section in a Shared Log wallet or without a fee; the server records the fee split with the plan in one call and refuses the whole call when the split is invalid
- Settlements with a transfer: payer, receiver and owner record one; another member, non-member, former member and anon are denied; the two accounts must be different accounts of the settlement's wallet (another wallet's account, same account, unknown account refused); settlement and transfer are created together or not at all (an invalid transfer records no settlement); a retry with the same id returns the same settlement and creates one transfer, the same id with other inputs is refused; the transfer has the settlement's amount, date and note, no category or payer, and the recorder as creator; a direct edit or delete of the transfer is refused (MW024) for the recorder and the owner; deleting the settlement deletes the transfer (recorder or owner) and another member cannot delete either; refused while archived (record with a transfer, delete one with a transfer), plain settlements still allowed; account deletion anonymizes both and keeps the link; a whole-wallet delete removes both; balances, pairs and suggestions unchanged compared with a plain settlement; account balances move like a transfer, budgets and reports unchanged; a queued edit of the transfer becomes BLOCKED; the form offers only this wallet's accounts, requires two different ones and is hidden while archived; export includes the link
- Settlement transfers in another wallet and linking: a member of both wallets records one (payer, receiver, owner of the settlement's wallet); a member of only the settlement's wallet, or only the transfer's wallet, a former member of either, a non-member and anon are refused, also for linking; accounts split over two wallets refused; either wallet archived refused; settlement and transfer created together or not at all, retry idempotent, same id with other inputs refused; the lock (MW024) holds for the other wallet's owner; deleting: the transfer is deleted when the deleter may delete it there, kept unlinked when they may not (owner of the settlement's wallet who is not a member of the other, recorder who left it), refused while the transfer's wallet is archived and they may delete it; deleting the settlement's wallet keeps the transfer, deleting the transfer's wallet keeps a plain settlement; linking: same amount only, not already linked (one settlement per transfer), not a payment, funding or recurring transfer, only own transfers unless owner of its wallet, the settlement takes the transfer's date, the transfer is unchanged; links visible to members of the transfer's wallet without the parties when they are not members of the settlement's wallet; history labels (accounts and wallet, or *transfer in another wallet*); the dialog lists only active wallets of the user and only eligible transfers without pending outbox items; export includes the transfer's wallet
- Split notifications: owe and owed with the Balances card's figures, none when settled up; reminder at 29 and 30 days after the open-since date and again at 60, restarted by a settlement, replacing the plain line; creditor reminders one per suggested payment and none for a deleted account; settlement notice for 7 days, not for the user's own, not for settlements between two others, gone when deleted; keys without amounts; archived wallets and wallets without split data left out

### Income plans

- Line amounts: percentage rounding down with the leftover centavos Unallocated; 100% exactly; 0.01% of ₱0.01; the largest amount with 100% without overflow or floating point; fixed lines; Unallocated at 0, positive, and *Over-allocated by* after the income is lowered
- Apply refused when the lines exceed the income (UI and server), allowed at exactly the income; percentages over 100% in a plan refused; duplicate category, fund or Other label refused; subcategory, income category, archived category on a new line, and another wallet's category or fund refused
- One allocation per income: a second refused; only an income can be allocated; deleting the income or changing its type deletes the allocation; editing its amount re-computes percentage lines; editing its date moves it to the new month; deleting the plan, a category or a fund keeps the allocation and its lines
- Monthly view: planned per destination across several incomes; Spent matches Budgets including pending outbox expenses and subcategories; fund Reserved this month = reserve − release in the month, negative allowed; Other grouped ignoring case; incomes without a plan counted
- Plans and allocations never change balances, Reserved, Available to spend, Budgets, Events or Reports
- RLS: owner and member create and edit plans and apply allocations to any income of the wallet; member deletes own plan and edits or removes own allocation only; owner manages any including anonymized; non-member, former member, another wallet and anon are denied on plans, lines, allocations and allocation lines; archived wallet allows them
- Account deletion anonymizes plans and allocations; export includes them
- Reserve now: boxes unticked by default; no box for a deleted fund or a ₱0 line; the Free cap per account (two lines on one account summed, pending outbox items counted) disables Apply; the confirmation lists each reserve and nothing is written before it; one call writes the allocation and one entry per ticked fund with the server-computed amount, the income's date, the applier as creator and the allocation link; a refused allocation (over the income, already planned) writes no entry; a fund that is not a line, the same fund twice and a ₱0 line refused; the link cannot be set by a direct insert; editing the allocation or the income's amount changes no entry; removing the allocation or deleting the income keeps the entries with the link cleared; the Remove plan note; entries count in Reserved, Available to spend and the Plans view; the fund marks them *From income plan*
- Automatic plans: an income rule's plan is applied to a confirmed occurrence (online and replayed, the creator is who confirmed, marked automatic), never reserves, and is skipped without refusing the income when the plan exceeds the amount, the income already has a plan or the rule names none; a transaction without a rule, an expense and an edit apply nothing; a plan of another wallet and a plan on an expense or transfer rule refused; a type change away from income and deleting the plan clear it; only who may edit the rule sets it; the Recurring page marker and the confirm hint
- RLS for plan actions: owner and member reserve on apply into any fund of the wallet and set a plan on a rule they may edit; member cannot set one on another member's rule; non-member, former member, another wallet and anon are denied; archived wallet allows Reserve now; export includes the new fields

### Receipts

- Validation: allowed and refused types; photo resized to at most 2000 px as JPEG; a file over 2 MB refused on the device and by the storage bucket; a 6th receipt on a transaction and a 101st in a wallet refused by the server
- RLS and storage: owner adds to any transaction, member to own only; member cannot add to or remove from another's transaction; anonymized transaction owner-only; every member views all; non-member, another wallet's member, former member and anon denied on records and files; archived wallet refuses add and remove except the owner's removal; a record cannot be deleted while its file exists; a file cannot be uploaded without a record
- Deleting a transaction detaches its receipts and the next clean-up deletes their files and records; a wallet with receipt records cannot be deleted, and is after its receipts are removed; account deletion removes receipts of deleted wallets and anonymizes `uploaded_by` elsewhere
- While adding (9.7.1): a refused file is reported at pick time and never uploaded; at most 5 picked; offline shows the note and no picker; receipts are uploaded only after an online save, to the new transaction's id (an installment purchase's id); a failed receipt keeps the transaction and the other receipts and the notice counts them; a queued save keeps the files on the device (section 9.7.2)
- Kept until sync (9.7.2): kept with a queued save and uploaded after the create syncs, with the same receipt id (a retry after a lost response adds it once); limits (type, 2 MB, 5 per transaction, 25 MB device cap) and storage-full keep nothing and say why; waiting while the create is queued, BLOCKED or CONFLICT; a network or temporary failure stops the run and retries on the next trigger, 5 attempts then *Not uploaded*; a refusal is *Not uploaded* at once; Retry and Discard; dismissing a never-saved create turns its receipts *Not uploaded*; deleting the transaction removes them; never listed or uploaded for another user, kept across sign-out, account deletion refused while any wait
- Export: each wallet's attached receipts with the allowlisted fields only (no path, no link), detached receipts left out, `uploaded_by` of a former member null with *Former member*, counts include receipts; the ZIP holds each readable file at its `file` path with correct ZIP structure (CRC, sizes, central directory), an unreadable file is left out and counted, no receipts disables the button

---

# 22. Definition of Done

A feature is not complete until:

- UI is implemented
- Database changes are implemented
- Server-side authorization exists
- Validation exists
- Error states exist
- Loading states exist
- Empty states exist
- Mobile layout works
- Offline behavior is considered
- Tests exist
- Existing tests pass
- Documentation is updated

---

# 23. Current Scope Boundary

Only features explicitly defined in this document should be considered part of the current implementation.

Future features belong in:

```text
02-ROADMAP.md
```

Do not implement roadmap features simply because they are documented there.

A roadmap item must first be promoted into this specification before implementation.

---

# 24. Product Philosophy

The application should consistently encourage:

> **Spend intentionally, not accidentally.**

The system should help users answer:

```text
How much do I have?

How much is already committed?

How much should I reserve?

How much can I safely spend?

What am I preparing for?

Am I going to exceed my plan?
```

Today the application answers how much there is, what is reserved and what can safely be spent (balances, reserved funds, Available to spend, and *Can I afford this?* after upcoming commitments), whether a plan is exceeded (budgets, events), and how an income was meant to be used compared with what happened (income plans). Commitments and adaptive income planning remain Deferred (section 25).

The application should guide users toward financial awareness without shaming them or unnecessarily blocking legitimate decisions.

---

# 25. Deferred Features

These are **not** part of the current implementation. They are kept as ideas in `02-ROADMAP.md` and must be promoted into this specification before they are built (section 23). "Deferred" means intentionally out of scope, not "required but missing".

| Feature | Notes |
|---|---|
| Transfer follow-ups: recurring transfers between wallets, income plans that transfer, moving an account from one wallet to another, offline recording, editing or deleting, editing the accounts or wallets of a recorded pair (delete and record again) | A transfer to another wallet, recorded online from the transfer form by a member of both wallets as two linked rows, editable and deletable only by its recorder (amount, date, note), is built (section 10.1) |
| Split follow-ups: a transfer amount different from the settlement, linking a transfer to a settlement already recorded, offline settlements | Split mode with equal / exact / percentage splits of expenses and incomes, balances, what is open between two members, and settlements, optionally recorded with a new transfer or linked to one already recorded, between two accounts of the wallet or of another wallet of the recorder, is built (section 9.6), with *Whose share* in Spending and Income by member, *My share* in Income vs spending, the category reports and Net Worth (with the split balance), split notifications and reminders (sections 13.1, 16), split templates on recurring rules (section 9.3), and the *Split* section in wishlist purchase, fund spending, voice add, installment purchases and the fee of a converted expense (sections 9.4, 9.5, 12.3) |
| Card-interest follow-ups: average-daily-balance or per-purchase interest, fees, statement import, a due date changed for one statement; loan follow-ups: variable or changing rates, changing the choice of a recorded extra payment, partial-month interest at payoff, offline extra payments, extra payments on card installments | Owed, limit, due day, Net Worth (sections 7.1, 8.1), installment plans and loan schedules, amortized loan schedules with an interest rate, add-on interest, extra and early payments (lower the payment or shorten the term, with the undo-payoff safety rule) and terms up to 360 months (section 9.5), and card statements, minimum payments and confirmed interest charges (section 7.2), and statement-based due reminders (section 16) are built |
| Receipt follow-ups: receipts on wishlist items or events, scanning amounts from a receipt, keeping a receipt on the device when an online upload fails, adding receipts to a queued transaction from Edit | Receipts on saved transactions with private storage, validation, limits and clean-up on delete, attaching while adding a transaction (uploaded once the server has it, or kept on the device until a queued one syncs), and receipts in the data export (details in the JSON, files in a ZIP) are built (section 9.7) |
| Appearance follow-ups: the light/dark choice kept in the account across devices, a high-contrast scheme, a scheduled switch | Light and dark schemes with a per-device System / Light / Dark choice on Profile are built (section 4.1) |
| Web push and email reminders (alerts while the app is closed; web push is promoted next), muting in the centre, cross-device read state, reminder settings kept across devices | The in-app notification centre and device alerts while the app is running, with a per-group setting on Profile, and the log reminder and card due reminder on this device are built (section 16) |
| Reserved-fund follow-ups: automatic reserving, more schedule frequencies or schedules per fund, several accounts per fund, Wishlist funding counted as reserved | Reserved funds, Available to spend, scheduled reserving with confirmation and fund notifications are built (section 12.3), and a Reserved funds report (section 13.1) |
| Event follow-ups: automatic next events, overlapping events with different covers, income or transfers in events, offline adjustments from the event page, a by-category comparison across wallets, comparing payers across events | Events with a budget, summary, cover, adjustments (also from the transaction form, queued offline with the transaction), repeat with *Create next*, comparison, *Compare events* with CSVs and notifications are in section 12.2; the Events report lists the events of several wallets side by side (section 13.1, report 19) |
| Wishlist follow-ups: reminders outside the app (Web Push, email), item photos (need private file storage, with receipts), price alerts or prices read from the link, several links per item, Withdraw and Edit on the Dashboard card | Wishlist with waiting, funding transfers and purchase, *Ask me later*, a link and price history per item, and the Dashboard card with Keep, Drop, Ask me later, Add funds and Mark bought is built (section 9.4) |
| Offline writes for other non-transaction data (wallets, accounts, categories, membership, events, fund create/edit/delete and schedules, skips, plans and allocations, rules, wishlist items, settlements) | Offline writes cover transactions, monthly budgets, reserved-fund reserve and release entries, and the event choice queued with a transaction (section 14) |
| Income plan follow-ups: plans that budget or transfer when applied; *Reserve now* when editing an allocation or later; scaling fixed amounts by pay frequency; wishlist, events and debts as direct destinations; plans across wallets; adaptive suggestions | Advisory income plans with starters, allocations per income, a monthly planned-vs-actual view (section 12.4), the Income plans report over a period (section 13.1), *Reserve now* on apply with confirmation (section 12.4) and automatic plans on recurring income rules (section 9.3) are built |
| Affordability follow-ups: an entry point on the Dashboard wishlist card, unconfirmed card interest charges and later statements' minimums, other buffer sizes, a what-if that changes the forecast | *Can I afford this?* (section 13.1, report 20) with Wishlist and Dashboard entry points, one-account checks, card minimum payments and a My share answer is built |
| Report follow-ups: a forecast past 12 months, a per-category income forecast, budgets in My share of the forecast, ownership-percentage shares, shares in Account analysis | Reports with 6 / 12 months, Year and custom ranges, last-year comparison, per-member and account analysis, My share (also from split shares, and My part in Budget performance), a 3 / 6 / 12-month Forecast from history, recurring rules, loan interest, installment payments, income plans, budgets (opt-in), reserved funds (advisory) and per category, a My share of the Forecast, CSV export and live updates are in section 13.1 |
| Members creating categories, category icons, income subcategories | Owner-managed categories with archive and colour are built (sections 11.1, 11.2) |
| Custom domain, custom SMTP, production Google sign-in | Deployment strategy, see `03-CHANGELOG.md` |
