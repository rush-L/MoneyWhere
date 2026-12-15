# MoneyWhere User Guide

MoneyWhere helps you keep track of your money: what you have, what you spend, what you owe and what you plan to buy. You can use it on your own or share a wallet with family or housemates. It works on a phone, a tablet and a computer, and most of it keeps working when you are offline.

> **Please note.** MoneyWhere is still in testing. It is not ready for public launch, and the screens and wording described here may change. All amounts in this guide are in Philippine pesos (₱).

## Table of contents

1. [Getting started](#getting-started)
2. [Finding your way around](#finding-your-way-around)
3. [Dashboard](#dashboard)
4. [Adding transactions](#adding-transactions)
5. [The Transactions list](#the-transactions-list)
6. [Accounts](#accounts)
7. [Categories](#categories)
8. [Budgets](#budgets)
9. [Wallets and members](#wallets-and-members)
10. [Recurring transactions](#recurring-transactions)
11. [Wishlist](#wishlist)
12. [Installments and loan schedules](#installments-and-loan-schedules)
13. [Reserved funds and Available to spend](#reserved-funds-and-available-to-spend)
14. [Events](#events)
15. [Split mode, balances and settle up](#split-mode-balances-and-settle-up)
16. [Income plans](#income-plans)
17. [Reports](#reports)
18. [Notifications](#notifications)
19. [Working offline](#working-offline)
20. [Your profile and your data](#your-profile-and-your-data)
21. [Questions and troubleshooting](#questions-and-troubleshooting)

---

## Getting started

### Create your account

1. Open MoneyWhere in your browser.
2. On the sign-in screen, tap **Create Account**.
3. Enter your email and a password of at least 8 characters, then tap **Create Account**.
4. Open the confirmation email we send you and follow its link.
5. Go back to MoneyWhere and tap **Sign In**.

![The MoneyWhere sign-in screen on a phone, with email and password fields and the Sign In button](images/01-sign-in.png)

You must confirm your email before you can sign in. If the email does not arrive, wait a few minutes and check your spam folder. While the app is in testing, confirmation emails can be slow, and you may see "Too many emails sent. Please wait a moment and try again." If you do, wait and try again later.

There is also a **Continue with Google** button on the sign-in screen. It may not be available in every version of the app.

### Sign in and sign out

- To sign in, enter your email and password and tap **Sign In**.
- To sign out, tap **Sign out** at the top of the screen, or open **Profile** and tap **Sign out** under **Session**.

### If you forget your password

1. On the sign-in screen, tap **Forgot password?**.
2. Enter your email and tap **Send reset link**.
3. Open the email and follow the link. You will be asked for a new password.
4. Sign in with your new password.

If the reset link is old, the app says "This reset link is invalid or has expired." Tap **Request a new link** to get a fresh one.

### Install MoneyWhere as an app

MoneyWhere can be installed on your phone or computer so it opens like any other app. There is no install button inside MoneyWhere. Use your browser's own menu:

- **Android (Chrome):** open the browser menu and choose **Install app** or **Add to Home screen**.
- **iPhone or iPad (Safari):** tap the Share button, then **Add to Home Screen**.
- **Computer (Chrome or Edge):** click the install icon at the right end of the address bar, or choose **Install** from the browser menu.

On some Android phones, pressing and holding the app icon shows a **Voice add** shortcut that opens the app ready to record a transaction by speaking (see [Adding transactions](#adding-transactions)).

### Your first steps

A wallet holds your accounts, categories, budgets and transactions. A good first setup:

1. Tap **Wallets**, type a name under **New wallet** and tap **Create Wallet**.
2. Tap **Open** next to the wallet, then open the **Accounts** tab and add at least one account (for example Cash or a bank account).
3. Open the **Transactions** tab and add your first transaction.

---

## Finding your way around

The bar along the bottom of the screen on a phone (on the side or top on bigger screens) has five places:

| Place | What it is for |
|---|---|
| **Dashboard** | Your month at a glance |
| **Wallets** | Your wallets and everything inside them |
| **Wishlist** | Things you want to buy |
| **Reports** | Charts and tables over time |
| **Profile** | Your details, alerts on this device, export and account deletion |

At the top of every screen you will also find:

- The **sync status** (for example **✓ Synced**), which tells you whether your changes have reached the server. See [Working offline](#working-offline).
- The **bell**, which opens your [Notifications](#notifications).
- **Sign out**.

When you tap **Open** next to a wallet in **Wallets**, you get a row of tabs:

**Transactions · Accounts · Categories · Budgets · Recurring · Members**

Several features live inside these tabs:

- **Events, Reserved funds and Income plans** are inside the **Budgets** tab. Use the switch at the top of that tab: **Monthly / Events / Reserved / Plans**. **Compare events** is at the bottom of the **Events** view.
- **Installments** and loan schedules are at the bottom of the **Recurring** tab.
- **Split mode**, archiving and deleting a wallet are in the **Members** tab.

---

## Dashboard

The Dashboard shows how the chosen wallet is doing this month.

![The Dashboard on a phone showing the summary cards, the Can I afford this? button, the active event and Upcoming & due](images/02-dashboard.png)

![The Dashboard on a desktop screen with the summary cards laid out in a grid](images/20-dashboard-desktop.png)

### Choosing a wallet and a month

- If you have more than one active wallet, use the **Wallet** list at the top to switch. The app remembers your choice.
- Use the arrows (**‹** and **›**) around the month name to move to the previous or next month. The current month is marked with a **Current month** label.

### The summary cards

| Card | What it shows |
|---|---|
| **Budget Remaining** | What is left of this month's budgets. Shows **Over budget** if you went over. |
| **Monthly Income** | Income received this month. Transfers are not counted. |
| **Total Spent** | Everything you spent this month. **Budgeted Spent** is the part that fell in budgeted categories. |
| **Total Balance** | The total of your cash, e-wallet and bank accounts right now. It has a small **Can I afford this?** button (see below). |
| **Reserved** and **Available to spend** | Only shown once you have reserved funds. See [Reserved funds and Available to spend](#reserved-funds-and-available-to-spend). Once you have reserved funds, the **Can I afford this?** button moves to the **Available to spend** card. |
| **Balances** | Only in a Split wallet. Shows whether you owe or are owed. See [Split mode, balances and settle up](#split-mode-balances-and-settle-up). |
| **Owed** and **Net Worth** | Only if you have credit cards or loans. **Owed** is what you owe on them. **Net Worth** is Total Balance minus Owed. |

The month arrows change Budget Remaining, Monthly Income and Total Spent. Account balances are always the current ones, not the ones from the month you are viewing.

### Below the cards

- **Active event:** if an event is running, its progress appears here with an **Open event** button.
- **Upcoming & due:** recurring transactions, installment payments, card interest charges and scheduled reserves that are due or coming in the next 7 days. Tap **Confirm** to record one (you can still change the amount and details), or **Skip** to skip that one occurrence. For a scheduled reserve the buttons are **Reserve** and **Skip**. For a card interest charge they are **Confirm** and **Not charged** (see [Accounts](#accounts)).
- **Budget progress:** how each budget is doing, with a **View budgets** button.
- **Needs attention:** problems worth a look, such as an overspent budget, a credit card over its limit or near its due date, an over-reserved account, changes that have not synced, or **No budgets set for this month** with a **Go to Budgets** button.
- **Wishlist:** the open items of the wallet you are looking at. See below.

### Can I afford this?

Tap **Can I afford this?** to check a purchase before you make it. It opens **Reports** with the **Can I afford this?** check for this wallet, ready for you to type an amount. See [Reports](#reports). The button is hidden while the wallet has no account.

### The Wishlist card

If the wallet has open wishlist items, a **Wishlist** card shows them with how much is funded, and a **View wishlist** button. For each item you can:

- **Keep** or **Drop** an item that says **Still want it?**. **Ask me later** hides the question for **Tomorrow**, **In 7 days** or **In 30 days**.
- **Add funds** to move money toward an item, or **Mark bought** to record the purchase.

Keep, Drop and Ask me later need an internet connection. Everything else about the Wishlist stays in the **Wishlist** tab. See [Wishlist](#wishlist).

### Adding a transaction quickly

Tap **+ Add transaction** (the round button on a phone) to open the add form for the wallet you are looking at.

---

## Adding transactions

You can add a transaction from the Dashboard (**+ Add transaction**) or from **Wallets**, **Open**, **Transactions** (the **+** button). You need at least one account first.

![The New transaction form on a phone with the Expense, Income and Transfer options, amount, account and category](images/03-add-transaction.png)

### Add an expense or income

1. Choose the **Type**: **Expense** or **Income**.
2. Enter the **Amount (₱)**.
3. Choose the **Account**. The app remembers the last account you used in each wallet.
4. Pick a **Category**. Your recently used categories appear as quick buttons above the list.
5. Check the **Transaction Date**. It starts as today.
6. Optionally add a **Note (optional)**.
7. Check **Who Paid** (for an income it says **Received by**). It starts as you.
8. For an expense in a wallet that has events, you may see an **Event** list. See [Choosing an event](#choosing-an-event).
9. Optionally attach receipts under **Receipts (optional)**. See [Receipts](#receipts).
10. Tap **Add Transaction**.

For income, the category is optional. When you are offline, the transaction is saved on your device and sent later. See [Working offline](#working-offline).

### Add a transfer

Use a transfer to move money between your own accounts, for example from your bank to your e-wallet.

1. Choose **Transfer** as the type.
2. Enter the **Amount (₱)**.
3. Choose the **From Account** and the **To Account**. They must be different accounts.
4. Tap **Add Transfer**.

A transfer has no category and no payer, and it is not counted as spending or income. Paying a credit card or loan is done as a transfer into that account; the list shows it as a **Payment**.

### Who paid

In a shared wallet, **Who Paid** lets you record that someone else paid. This is separate from who entered the transaction: the person who recorded it is remembered even if you change the payer.

### Speak instead of type

In browsers that support it, a **🎤 Speak** button appears at the top of the add form. Tap it and say something like "coffee 120 cash". Pick **English** or **Tagalog** in the language list next to it. MoneyWhere only fills in the form. Check the fields, then tap **Add Transaction**. If your browser does not support speech, the button is not shown.

### Choosing an event

For an expense, if the wallet has at least one event and you are allowed to adjust events, the form has an **Event** list:

- **By date** (the start): the expense counts toward an event if its date falls in that event's days and it matches what the event counts.
- **Add to …**: count the expense toward the event you pick, even if its date is outside the event.
- **No event**: shown when the date would otherwise put the expense in an event. It leaves the expense out.

A short line under the list says where the expense will count. The Owner can always choose. A Member can only when the Owner has turned on **Can adjust event expenses** for them. The choice also works offline. See [Events](#events).

### Receipts

You can keep photos or PDFs of receipts with a transaction. A receipt changes no amount or balance. It is only there for your records.

**While adding.** Under **Receipts (optional)** tap **Add receipt** and choose a photo (JPEG, PNG or WebP) or a PDF. You can add up to 5 receipts to one transaction. Each file can be up to 2 MB. Photos are made smaller on your device first, so large photos are fine. Tap **Remove** next to a file to take it out before saving.

- When you are online, the receipts are uploaded right after the transaction is saved. If one cannot be uploaded, the transaction is still saved and the message tells you which receipt was not added. You can add it later from **Edit**.
- When you are offline, the receipts are kept on your device and uploaded once the transaction has synced. The transaction shows a line such as **2 receipts on this device · upload after sync**. If your device cannot keep them (for example it is out of storage space), the message says so, and you can add them from **Edit** after the transaction has synced.

**Later.** Open **Edit** on a saved transaction to see its **Receipts** section. Tap **Open** to view a receipt, **Remove** (then **Confirm remove**) to delete it, or **Add receipt** for another one. Receipt changes are saved at once, not with **Save Changes**. A transaction with receipts also shows a **Receipts · 2** button (the number is how many) on the list, which every member of the wallet can use to view them. A wallet can hold up to 100 receipts. Only the Owner, or the person who recorded the transaction, can add or remove receipts. In an archived wallet receipts can only be viewed.

**Receipts not uploaded.** If a receipt kept on your device cannot be uploaded (for example the file was refused), the wallet's **Transactions** tab shows **Receipts not uploaded (n)** with the reason. Tap **Retry** to try again, or **Discard** (then **Confirm discard**) to remove it from your device. Nothing is thrown away without you choosing it.

Deleting a transaction deletes its receipts too, and the **Confirm delete** step tells you so. To keep copies, see [Your profile and your data](#your-profile-and-your-data).

### Splitting an expense

In a wallet that uses Split mode, the form also has a **Split** section. See [Split mode, balances and settle up](#split-mode-balances-and-settle-up).

![The lower part of the New transaction form in a Split wallet, with Who Paid, the Split options and each member's share](images/03b-add-transaction-split.png)

### Paying a credit card purchase in installments

When you add an expense on a Credit Card account, a **Pay in installments** option appears. See [Installments and loan schedules](#installments-and-loan-schedules).

### Transactions filled in for you

Some transactions are filled in for you when you tap **Confirm** or **Mark bought** elsewhere, for example a recurring transaction, an installment payment, a card interest charge or a purchase from your Wishlist. The add form opens with the details already in place. Check them and save. An expense that is a card interest charge keeps its account and type, because it belongs to that statement.

### Edit or delete a transaction

1. Open the **Transactions** tab of the wallet.
2. Tap **Edit** on the transaction, change what you need and tap **Save Changes**. The form also shows its **Receipts** section.
3. To delete, tap **Delete**, then **Confirm delete**.

Transactions can be added, edited and deleted while you are offline. Some transactions are tied to another record and cannot be changed here: a transfer that belongs to a split settlement says so and is removed by deleting the settlement.

The Owner can edit and delete any transaction. A Member can edit and delete only the transactions they recorded. In an archived wallet no one can add, edit or delete transactions.

---

## The Transactions list

Open **Wallets**, tap **Open** next to a wallet and stay on the **Transactions** tab (or tap it). Transactions are grouped by day, newest first. Each row shows the note (or the category), the account, who paid, the amount and labels such as **Expense**, **Income**, **Transfer** or **Payment**. A transfer that belongs to a split settlement is labelled **Settlement**. Labels also show if a transaction came from a recurring rule, an installment plan, the Wishlist, a reserved fund, a card interest charge (**Interest · 15 Nov statement**), an income plan or an event (**Event: Trip**, with **(added)** if you added it by hand). A **Receipts · n** button appears when a transaction has receipts.

![The Transactions list on a phone with the search box, Filters and transactions grouped by day](images/04-transactions.png)

### Search

Type in the **Search** box. It looks at the note, account, category, who paid and the type. Results update as you type.

### Filters

Tap **Filters** to open the panel. You can filter by:

- **From** and **To** dates
- **Type**
- **Account**
- **Category**
- **Who paid / Received by**

While filters are on, the **Filters** heading shows **On**. Tap **Clear filters** to remove them all. If nothing matches, the list says **No matching transactions**. Filters are not saved; they reset when you leave or reload.

---

## Accounts

Accounts are the places your money sits: cash, e-wallets, banks, credit cards and loans. Open them from **Wallets**, **Open**, **Accounts**.

![The Accounts tab on a phone showing cash and bank accounts and a credit card with its limit](images/05-accounts.png)

### Account types

- **Cash**, **E-wallet** and **Bank** hold money you have. They are grouped under **Cash & bank** and show a **Current balance**.
- **Credit Card** and **Loan** are grouped under **Credit cards & loans**. They show **What you owe**, written as **Owed**, **Paid off** or **In credit**, never as a minus amount.

### Add an account

Only the wallet Owner can add, edit or delete accounts.

1. Tap **+ Add account** (or the **+** button on a phone).
2. Enter an **Account name** and choose the **Type**.
3. Enter the **Opening balance (₱)**, which is what the account held when you started using MoneyWhere. For a credit card or loan it is what you already owed.
4. Optionally add a **Holder (optional)**.
5. For a Credit Card, you can add a **Credit limit (₱, optional)**. For a Credit Card or Loan, you can add a **Due day of the month (1 to 31, optional)**.
6. Tap **Create Account**.

The currency is the same as the wallet's.

### Credit cards and loans

- A card with a limit shows how much you have used, the **Available credit**, and a status: **Within limit**, **Near limit** or **Over limit**. Going over the limit is only a warning. Nothing is blocked.
- With a due day set, the card shows when payment is due. Cards close to their due date also appear under **Needs attention** on the Dashboard.
- Record a purchase on a card as an expense. Record a payment as a transfer into the card. A payment lowers what you owe and is not counted as spending.
- Under a card or loan with an installment plan you will see **Installments: ₱… left**. An asset account that holds a reserved fund shows **₱… reserved**.

### Card statements, minimum payment and interest

A Credit Card can follow its monthly statements. MoneyWhere works out each statement, the minimum payment and the interest that follows a statement you did not pay in full. It is an estimate from the transactions in the app, so check it against your bank's statement.

**Set it up (Owner only, needs an internet connection).**

1. Edit the card and set its **Due day of the month** first. Statements use it as the due date.
2. On the card, tap **Set up statements** (later it says **Card terms**).
3. Enter the **Statement day (1 to 31)**, the day the statement closes, and **Track from**, the first statement to count. Statements before that date are never counted, so setting this up does not create old interest charges.
4. Optionally enter an **Interest rate per month (%, optional)**, a **Minimum payment (% of the statement, optional)** and a **Minimum payment amount (₱, optional)**. The minimum is the larger of the two, and never more than the statement.
5. Tap **Save**. **Turn off** (then **Confirm turn off**) stops it. Interest charges already recorded stay.

**What you see.** The card shows its latest statement with the balance, the minimum and the due date, and whether it is **Paid in full**, **Minimum paid**, **Nothing to pay** or how much is left to pay. Tap **Statements** to see the earlier ones. Paying the whole statement by its due date means no interest.

**Interest charges.** If something is left after the due date, the card shows the estimated interest. MoneyWhere never records it for you. When the charge date comes, it appears under **Upcoming & due** on the Dashboard:

- Tap **Confirm** to open the add form with the card, the amount and the date filled in. Pick a category, adjust the amount to match your bank's statement and save.
- Tap **Not charged** if the bank waived the interest. You can **Undo** that in **Statements**.

A recorded charge is marked **Interest · 15 Nov statement** in the Transactions list. Deleting it makes the charge due again.

### Owed and Net Worth

On the Dashboard, **Owed** adds up what you owe on all credit cards and loans. **Net Worth** is your **Total Balance** minus **Owed**. These two cards only appear once you have a credit card or loan.

### Editing and deleting

- Tap **Edit** to change an account. Once an account has transactions, its type and opening balance are locked. The name, holder, credit limit and due day can still be changed.
- Tap **Delete**, then **Confirm delete**, to remove an account. An account that has transactions (or transactions waiting to sync) cannot be deleted.
- A **Below zero** label appears if a cash, e-wallet or bank account goes negative.

---

## Categories

Categories sort your spending and income. Open them from **Wallets**, **Open**, **Categories**. Only the Owner can add or change categories; Members can use them.

![The Categories tab on a phone listing expense categories with colours and subcategories](images/06-categories.png)

### Kinds

- **Expense categories** can have **subcategories** (for example Food, then Groceries) and can have budgets.
- **Income categories** are optional on income transactions. They have no subcategories and no budgets.

A category's kind is chosen when you create it and cannot be changed later.

### Add a category

1. Tap **+ Add category**, or use **+ Add expense category** or **+ Add income category** in the list.
2. Enter a **Category name** and choose the **Type** (**Expense** or **Income**).
3. For a subcategory, choose a **Parent**, or tap **+ Add subcategory** under a category.
4. Tap **Add Category**.

### Rename, colour, archive, delete

Each category has these buttons:

- **Rename**
- **Colour:** pick a colour for a top-level category. Its subcategories use the same colour. The colour appears next to the category in lists, budgets and reports. Changing it needs an internet connection.
- **Archive:** hides a category from new entries. Its history, budgets and reports stay exactly as they were. Archiving also needs an internet connection. Archived categories are listed under **Archived**, where you can **Unarchive** them. A subcategory can only be unarchived after its parent.
- **Delete:** works only if the category has no transactions, budgets, event limits or recurring rules. Otherwise archive it instead.

---

## Budgets

A budget is a monthly spending limit for an expense category. Open budgets from **Wallets**, **Open**, **Budgets** (the **Monthly** view), or tap **View budgets** on the Dashboard. Only the Owner can add, edit or delete budgets.

![The Budgets tab on a phone with the month selector, summary cards and budget progress bars](images/07-budgets.png)

### Add a budget

1. Use the arrows to choose the month.
2. Tap **+ Add budget**.
3. Choose a **Category** (top-level expense categories only), check the **Month** and enter the **Budget amount (₱)**.
4. Tick **Carry over to next month** if you want unused money (or overspending) to move to the next month. See below.
5. Tap **Add Budget**.

### Reading the summary

- **Budgeted** is the total of this month's limits.
- **Spent in budgets** is the spending in budgeted categories.
- **Remaining budget** is budgeted minus spent. It is not cash on hand. **Over budget** shows if you went over.

Each budget has a progress bar. It changes colour as you get close to and then pass the limit.

### Carry over to next month

When a budget has **Carry over to next month** ticked, it shows a **Carries over** label. What you did not spend in one month is added to the next month's limit. If you overspent, the next month's limit is lowered. You can switch it on or off with **Edit**. When you create a new budget, the setting starts the same as last month's budget for that category.

Carry-over needs the earlier months to be loaded on your device. If they are not, the app tells you and shows plain amounts until you reconnect.

### Edit and delete

Tap **Edit** to change the amount or the carry-over setting, or **Delete**, then **Confirm delete**, to remove a budget.

---

## Wallets and members

A wallet is the boundary of your data. Accounts, categories, budgets and transactions all belong to one wallet. A wallet has one currency, shown as a label on the wallet.

![The Members tab on a phone showing people in the wallet, invitations and wallet settings](images/08-wallets-members.png)

### Create, open and rename a wallet

- In **Wallets**, type a name under **New wallet** and tap **Create Wallet**.
- Tap **Open** next to a wallet to go inside it. Tap **Wallets** at the top to go back.
- The Owner can tap **Rename** at the top of an open wallet.

### Roles

| | Owner | Member |
|---|---|---|
| View the wallet | Yes | Yes |
| Add transactions | Yes | Yes |
| Edit and delete transactions | All | Only their own |
| Accounts, categories, budgets, events | Manage | View |
| Invite, remove members, transfer ownership | Yes | No |
| Archive, change mode, delete the wallet | Yes | No |
| Leave the wallet | No leave button (transfer ownership first) | Yes |

The person who creates a wallet is its Owner.

### Invite someone

Only the Owner can invite. Membership changes need an internet connection.

1. Open the wallet and go to **Members**.
2. Tap **Create invite link**.
3. Copy the link right away (**Copy link**). For security it cannot be shown again.
4. Send the link to the person you want to invite.

Each link works once and expires after 7 days. Open links are listed under **Pending invitations**, where you can revoke a link. If you are not sure it was used, revoke it and make a new one.

### Join a wallet

1. Open the link you were sent. If you are not signed in, sign in or create an account first.
2. On the **Wallet invitation** screen, tap **Join wallet** (or **Not now**).
3. Tap **Go to wallets**. The shared wallet is in your list with a **Member** label.

### Members tab

The **People** section lists everyone in the wallet with their role and the date they joined. The Owner can turn on **Can adjust event expenses** for a Member (see [Events](#events)).

### Remove a member or leave a wallet

- **Owner removes a member:** tap **Remove** next to their name, then tap **Remove member** in the **Remove member?** box. They lose access at once. Their past transactions stay in the wallet.
- **Member leaves:** open **Members** and tap **Leave wallet**, then tap **Leave wallet** again in the confirmation box. You can leave at any time, but you need a new invitation to rejoin. Your past transactions stay. You cannot leave while you have changes that have not synced; sync or discard them first.
- Before someone leaves in a Split wallet, the app reminds you of any open balance they have.

### Transfer ownership

1. Open **Members** as the Owner. A wallet needs another member before this works, so invite someone first.
2. Under **Transfer ownership**, choose the **New owner**.
3. Tap **Transfer ownership**, then tap **Transfer ownership** again in the confirmation box.

You stay in the wallet as a Member.

### Archive a wallet

Archiving makes a wallet read-only. Nothing is deleted.

1. Open **Members** as the Owner.
2. Under **Archive wallet**, tap **Archive wallet…**, then **Archive wallet** to confirm.

While archived: no one can add, edit or delete transactions, open invite links are revoked, and no new ones can be made. Balances, budgets and the Dashboard stay the same. Archived wallets are listed under **Archived** on the Wallets page. To restore a wallet, open it and tap **Unarchive wallet** in **Members**. Revoked invite links are not restored.

### Delete a wallet

Deleting a wallet permanently removes it and everything in it (including its receipts), for you and for every other member. It cannot be undone.

1. Open **Members** as the Owner and scroll to **Delete wallet**.
2. Tap **Delete wallet…**.
3. If you want a copy first, tap **Export my data first**. Receipts are deleted with the wallet, so also download them from **Profile**, **Export your data**, **Download receipts**.
4. Type **DELETE** to confirm, then tap **Delete wallet**.

Deleting needs an internet connection and is blocked while you have changes that have not synced.

---

## Recurring transactions

A recurring rule describes something that repeats, such as rent, a salary or a monthly transfer. MoneyWhere never records one by itself. When a date comes, it shows up on the Dashboard under **Upcoming & due** and you confirm it.

![The Recurring tab on a phone listing recurring rules with Edit, Pause and Delete buttons](images/09-recurring.png)

### Add a rule

1. Open **Wallets**, **Open**, **Recurring**.
2. Tap **+ New rule**.
3. Choose the type (expense, income or transfer) and fill in the amount, account, category, note and **Who Paid** as you would for a normal transaction.
4. Set **Repeats** to **Weekly**, **Monthly** or **Yearly**, and **Every (1 to 12)**. For example, Monthly and 1 is every month; Monthly and 3 is every three months.
5. Enter the **Start date**. This is the first occurrence. For months without that day (such as the 31st), the last day of the month is used.
6. Optionally enter an **End date (optional)**.
7. For an expense or income in a Split wallet, the form has a **Split** section. A new expense rule starts as **Split equally** among the current members, and a new income rule as **Not split**. When you confirm an occurrence, the add form opens with that split filled in. See [Split mode, balances and settle up](#split-mode-balances-and-settle-up).
8. For an income rule, you can choose an **Income plan (optional)**. When you confirm an income from that rule, the plan is applied to it automatically if it fits the amount. It never reserves or moves money. See [Income plans](#income-plans).
9. Tap **Add Rule**.

Saving rules needs an internet connection. Confirming an occurrence works offline.

### Confirm or skip an occurrence

On the Dashboard, under **Upcoming & due**, anything late is under **Due** with an **Overdue** label, and anything in the next 7 days is under **Upcoming · next 7 days**.

- Tap **Confirm** to open the add form filled in from the rule. Change the amount, date, account, category, payer or note if this one is different, then save.
- Tap **Skip** to skip just that occurrence. In **Recurring** it appears under **Skipped occurrences**, where **Unskip** brings it back.

### Pause, edit and delete

- **Pause** stops a rule from showing up. **Resume** starts it again. A rule past its end date shows **Ended**.
- **Edit** changes the rule for future occurrences. Transactions already recorded or skipped are not changed.
- **Delete**, then **Confirm delete**, removes the rule. The transactions it already created are kept.

You can edit and delete rules you created. The Owner can manage every rule.

---

## Wishlist

The Wishlist is for things you want to buy. It helps you wait before deciding and save up step by step. Find it in the **Wishlist** tab of the main navigation. Adding, editing and deleting items needs an internet connection. Adding funds and marking an item as bought also work offline.

![The Wishlist on a phone with items grouped as Still want it, Waiting and Planned, each with a progress bar](images/10-wishlist.png)

### Add an item

1. Tap **+ Add item**.
2. Enter a **Name** and a **Target amount (₱)**.
3. Choose a **Wallet**. **Private** keeps the item visible only to you, but a private item cannot be funded or bought. Choose a wallet to fund it. Items in a shared wallet are visible to its members.
4. If you chose a wallet, you can pick a **Funding account (optional)** (cash, e-wallet or bank, where the money is set aside) and a category.
5. Optionally set a **Target date (optional)**.
6. Choose a **Waiting period**: **No wait**, **1 day**, **7 days**, **30 days** or **Pick a date** (then set **Wait until**).
7. Optionally add a **Note (optional)** and a **Link (optional)**, a web address starting with https:// for the product page.
8. Tap **Add Item**.

### Item stages

Items are grouped into:

- **Waiting:** your waiting period has not ended.
- **Still want it?:** the waiting period is over. Tap **Keep** to plan it or **Drop** to cancel it. Tap **Ask me later** to be asked again **Tomorrow**, **In 7 days** or **In 30 days**.
- **Planned:** you decided to buy it.
- **Bought & cancelled:** finished items.

A cancelled item can be brought back with **Reopen**.

### Fund and buy

- **Add funds** moves money into the item's funding account as a transfer. **Withdraw** takes it back out.
- **Mark bought** opens the add form to record the purchase as an expense.
- Each card shows **Target**, **Funded** and **Left**, with a progress bar. **Details** lists the transfers and the purchase linked to the item.
- **Make private** turns a shared item back into a private one. **Edit** and **Delete** change or remove an item.
- If you added a link, the card shows **Open link** with the website's name. It opens in a new tab.
- **Can I afford this?** opens the check in Reports with the amount still to fund filled in. See [Reports](#reports).

### Price history

Prices change, so you can note what you see. Tap **Details** on an item and find **Price history**. Enter a **Price seen (₱)**, the **Date seen** and optionally a **Note (optional)** such as the shop, then tap **Log price**. The card then shows the latest and the lowest price. Logging a price never changes the item's target. Tap **Use as target** next to a price to open **Edit** with that amount ready. **Delete** removes a price. Anyone who can see the item can log prices, and you can delete the ones you logged (the Owner can delete any in a wallet). Prices need an internet connection.

### The Dashboard card

The wallet's open items also appear on the Dashboard, with **Keep**, **Drop**, **Ask me later**, **Add funds** and **Mark bought**. See [Dashboard](#dashboard).

### Work time

On **Profile**, under **Work time (private)**, you can enter your **Net monthly income (₱)** and **Work hours per week**. The Wishlist then shows what an item costs in hours of work. Only you can see this.

---

## Installments and loan schedules

An installment plan splits a payment into a fixed number of scheduled payments. A plan never moves money by itself. Each payment shows on the Dashboard under **Upcoming & due** when it is due, and you confirm it.

![The Installments section on a phone with plans, next payment dates and View, Edit and End plan buttons](images/11-installments.png)

### Pay a credit card purchase in installments

When adding a new expense on a **Credit Card** account:

1. Tick **Pay in installments**. This needs an internet connection.
2. Optionally enter a **Fee (₱, optional)** and, if you do, its **Fee category**. The fee is a flat amount recorded as a second expense on the card.
3. Enter the **Number of payments (2 to 60)** and the **First payment date**.
4. Optionally choose **Pay from (optional)** (the account suggested when you confirm each payment) and a **Plan note (optional)**.
5. A preview shows the payments. Tap **Add and create plan**.

For an expense you already recorded on a card, tap **Pay in installments** on it in the Transactions list, fill in the same details and tap **Create plan**.

### Loan schedules

For a Loan account:

1. Open **Wallets**, **Open**, **Recurring** and scroll to **Installments**.
2. Tap **New loan schedule**.
3. Choose the **Loan account**, enter the **Amount to repay (₱)**, the **Number of payments (2 to 360)** and the **First payment date**. Optionally choose **Pay from (optional)** and add a note.
4. If the loan has interest, enter the **Interest rate (% per year, optional)**. The label of the amount changes to **Amount still owed (₱)**. Then choose the **Interest method** and an **Interest category**.
5. A preview shows the payments. Tap **Create schedule**.

A schedule only plans the repayments. The borrowing is already recorded, so nothing is added to your accounts when you create it.

**Interest method.** There are two choices:

- **Declining balance:** interest is charged on what you still owe, so each payment has less interest than the one before.
- **Add-on (flat):** interest is charged on the full amount for the whole term, whatever you have already repaid.

When you confirm a payment on a loan with interest, the interest part is also recorded as an expense on the loan, in the interest category. If you delete that payment, its interest expense is deleted with it. The plan screen shows the rate, the interest category and the total interest.

### Extra payments and paying off a loan

Open a loan schedule with **View** and tap **Extra payment** to pay more than the schedule asks. It needs an internet connection.

1. Enter the **Amount (₱)**, or tap **Pay off** to fill in everything still owed.
2. Choose **After this payment**: **Lower the payment** keeps the number of payments and makes each remaining payment smaller. **Shorten the term** keeps each payment the same and needs fewer payments.
3. Choose **Pay from**, check the **Date** and add a **Note (optional)**.
4. Tap **Record extra payment**.

The extra payment is recorded as a transfer into the loan. Paying everything that is still owed ends the loan, and the plan then reads **Paid off early**. The plan screen shows **Term shortened** and the last payment's date when you shorten the term. An extra payment cannot be bigger than what is still owed.

To undo an extra payment, delete its transfer in the **Transactions** list. The confirmation tells you how the schedule changes. While a loan is paid off, delete the payoff payment first. An earlier extra payment cannot be deleted until then, and the list tells you so.

### Following your plans

The **Installments** section lists each plan with its next payment. Tap **View** to see every payment and whether it is **Recorded**, **Due**, **Upcoming** or **Scheduled**.

- **Edit** changes the note, the **Pay from (optional)** account and, for a loan with interest, the **Interest category**. The schedule itself does not change.
- **End plan** stops the schedule (payments already recorded are kept). **Resume plan** starts it again.
- **Delete**, then **Confirm delete**, removes the plan. Its transactions are kept.
- Finished plans show **Completed**.

You can manage plans you created. The Owner can manage all of them. Plans need an internet connection to create or change.

---

## Reserved funds and Available to spend

A reserved fund sets money aside for something, such as Christmas or a laptop, without moving it. The money stays in its account. This is bookkeeping, not spending. Funds live in **Wallets**, **Open**, **Budgets**, **Reserved** view, or tap **View reserved** on the Dashboard.

![The Reserved view on a phone showing Reserved and Available to spend cards and a list of funds](images/12-reserved-funds.png)

### Create a fund

1. Open the **Reserved** view and tap **+ Add fund**. You need a cash, e-wallet or bank account first.
2. Enter a **Name** and choose the account in **Held on account**.
3. Optionally set a **Target amount (₱, optional)** and **Target date (optional)**.
4. Optionally link the fund to a wishlist item or an event under **Linked to (optional)**.
5. Optionally tick **Reserve on a schedule** and enter an **Amount each time (₱)**, how often to **Repeat**, and a **First reserve date**. Nothing is reserved automatically. When the date comes you are asked to reserve or skip.
6. Tap **Create fund**.

### Use a fund

Open a fund with **Open**. Then:

- **Reserve** sets more money aside. You enter an **Amount (₱)**, a **Date** and an optional **Note (optional)**.
- **Release** frees money from the fund. It stays in the account.
- **Spend from fund** records an expense from the fund's account and reduces what is reserved.
- **Delete fund**, then **Confirm delete**, removes it. The person who created a fund, or the Owner, can delete it.

The page also lists **Entries**, anything **Spent from this fund**, and the **Scheduled reserve** with **Reserve** and **Skip** buttons for each date.

### Available to spend

On the Dashboard and in the Reserved view:

- **Reserved** is the total set aside in funds.
- **Available to spend** is **Total Balance** minus Reserved.

If you reserve more than an account holds, it is marked **Over-reserved**.

### Offline

**Reserve** and **Release** work offline, including **Reserve** on a scheduled date. The entry is saved on your device, counted at once, and marked **Saved on this device · waiting to sync**. **Spend from fund** works offline too. Creating, editing and deleting funds, changing a schedule, and **Skip** need an internet connection.

If a fund was deleted before your offline entry synced, the entry is not recorded. It stays on the fund with its message and a **Dismiss** button. The server's version wins.

### Reserved funds report

**Reports** has a **Reserved funds** report with what was reserved, released and spent from funds each month, and how much was reserved at the month's end. See [Reports](#reports).

---

## Events

An event is a budget for a set period, like a trip or a holiday. Open events from **Wallets**, **Open**, **Budgets**, then switch to **Events**. Only the Owner can create and manage events. Changing events needs an internet connection, but the **Event** choice in the transaction form also works offline.

![The Events view on a phone with a trip event, its budget progress and an Open button](images/13-events.png)

### Create an event

1. In the **Events** view, tap **+ Add event**.
2. Enter a **Name**, a **Start date** and an **End date (included)**.
3. Enter the **Event budget (₱)**.
4. Optionally narrow **What counts (optional)** to certain accounts or categories. If you leave it empty, every expense in the wallet during those days counts.
5. Optionally add **Category limits (optional)** with **+ Add category limit**.
6. Optionally set **Repeat (optional)** to **Every year** or **Every few months**. Nothing is created automatically. When the event ends, you can tap **Create next** to start the next one with the same values.
7. Tap **Create event**.

Events are grouped as active, upcoming and ended. An active event also shows on the Dashboard as **Active event**.

### The event page

Tap **Open** to see the budget progress, a **Daily average**, and breakdowns **By category**, **By payer**, **By day** and **Biggest transactions**. You also see **Compared with normal** spending and the **Previous event** for repeating events.

- **Expenses** lists what counts. Use **Exclude** to leave one out, **Add expense** to count another expense from your wallet, and **Remove** to undo an added one. **Excluded** lists what you left out, with **Include again** to put one back.
- **End now** finishes an event early. **Create next** starts the following one.
- **Edit** and **Delete** change or remove the event.
- **Compare the series** shows up when an event repeats. It compares it with the earlier and later events of the same series.

The Owner can let a Member change which expenses count by turning on **Can adjust event expenses** for them in the **Members** tab. Without that, a Member can see events but not change what counts.

### Choosing an event when you add an expense

You do not have to open the event page. When you add or edit an expense, use the **Event** list in the form: **By date**, **Add to …** an event, or **No event**. See [Choosing an event](#choosing-an-event). If you change it while offline, the choice is saved on your device and sent after the expense. If someone else changed the same expense first, or the event was deleted, your choice is not applied. The server's version wins, and the event page lists the choice with its message and a **Dismiss** button.

### Compare events

When the wallet has two or more events, tap **Compare events** at the bottom of the **Events** view. Tick the events to compare under **Events to compare**. You see **Totals** for each event and spending **By category** side by side. Each has a **Download CSV** button. Comparing works offline from what is saved on your device.

### Events in Reports

**Reports** also has an **Events** report that lists the events in the period with their budget, what was spent and how much is left or over. See [Reports](#reports).

---

## Split mode, balances and settle up

A wallet can work in two modes:

- **Shared Log:** every transaction stands on its own. No balancing between members.
- **Split:** expenses and income can be split between members. The wallet then shows who owes whom and lets members settle up.

The Owner switches between them.

![The Balances screen on a phone showing who owes whom, suggested payments, the Between you and… pairs and settlements](images/14-split-balances.png)

### Turn Split on or off

1. Open the wallet, go to **Members** and find **Wallet mode**.
2. Tap **Switch to Split** (or **Switch to Shared Log**). This needs an internet connection and does not work on an archived wallet.

Turning Split on does not split old expenses. You can split an older expense by editing it. Turning Split off keeps existing splits, balances and settle-up working.

### Split an expense or income

In the add or edit form, the **Split** section lets you choose **How to split**:

- **Split equally**
- **Exact amounts:** type each person's share.
- **Percentages:** type each person's percentage.
- **Not split**

Tick the people who take part. A new expense in a Split wallet starts as **Split equally**. Leftover centavos go to the payer. Splits need the member list, so you need a connection at least once to load it.

**Income can be split too.** For an income, the person who received it owes the others their shares. A new income starts as **Not split**. Choose a split if the money is for several people.

A split also comes with expenses you record from other places: a Wishlist purchase, spending from a reserved fund, a voice entry, a card installment fee and a card interest charge. They start as **Split equally** too, and you can change it before saving. A recurring rule can carry a split as well. See [Recurring transactions](#recurring-transactions).

A split transaction shows **Split · 3 people** in the list. Tap it to see each share.

### See who owes whom

Tap **View balances** on the **Balances** card on the Dashboard. The **Balances** screen has:

- **Balances:** each member's position.
- **Suggested payments:** the simplest payments to settle everything. Tap **Settle up** next to one.
- **Between you and…** and **Between others:** what is open between two specific people, after any settlements. Your own pairs come first. Tap a pair to open the transactions behind it, and tap **Settle up** to settle just that pair.
- **Settlements:** the payments already recorded.

### Settle up

1. Tap **Settle up** next to a suggested payment, or **Record a payment** to enter your own.
2. Check **Who pays**, **Who receives**, the **Amount (₱)** and the **Date**. Add a **Note (optional)**.
3. Tap **Record settlement**.

A settlement does not change anyone's account balance by itself. It only clears what is owed between the two people. You can record a settlement you pay or receive. The Owner can record one between two other people. To undo one, tap **Delete** then **Confirm delete** in **Settlements**.

### Settle up with a transfer

If the money really moved between accounts, tick **Also move money between accounts** in the **Settle up** form. Then:

1. If you are a member of more than one wallet, choose the **Wallet** the transfer is recorded in: **This wallet** or another one.
2. Under **Transfer**, choose **New transfer** and pick a **From account** and a **To account** (two different accounts), or choose **Already recorded** and pick the **Transfer to link** from the list of transfers with the same amount. The settlement then takes that transfer's date.
3. Tap **Record settlement**.

The settlement and the transfer are created together. In the Transactions list the transfer is labelled **Settlement** and cannot be edited or deleted on its own. Deleting the settlement deletes the transfer too. If the transfer is in a wallet where you are not allowed to remove it, the transfer stays and only the settlement is deleted. The option is not offered in an archived wallet, and settling needs an internet connection.

---

## Income plans

An income plan says how an income should be divided, for example Needs 50%, Wants 30%, Savings 20%. It is advice only: it never moves money, reserves it or changes a budget. Find plans in **Wallets**, **Open**, **Budgets**, then switch to **Plans**. Plans need an internet connection to change.

![The Plans view on a phone with Planned vs actual cards and saved plans](images/15-income-plans.png)

### Create a plan

1. In the **Plans** view, tap **+ New plan** (or **Create your first plan**).
2. Pick a starting point: **50/30/20**, **Pay yourself first**, **Zero-based** or **Blank**.
3. Enter a **Plan name**.
4. For each line, choose a type (a category, a fund or another label such as Investments). Then choose **Percent of income** or **Fixed amount (₱)** and enter the value. Tap **+ Add line** for more lines.
5. A message shows how much your percentages add up to. They must not go over 100%.
6. Tap **Create plan**.

### Apply a plan to an income

1. In the **Transactions** list, find an income and tap **Plan this income**.
2. Choose a **Plan** (you can adjust the lines for this income only).
3. Tap **Apply**.

The income now shows a label for its plan. Use **Edit plan** to change it for that income only, or **Remove plan** to take it off.

### Reserve now

If a plan has a line for a reserved fund, the **Plan this income** form has a **Reserve now (optional)** section. Tick **Reserve ₱… in** a fund to set that amount aside right away. Nothing is reserved unless you tick it. Then the button reads **Apply and reserve ₱…**, and a last step asks **Reserve ₱… now?** before you tap **Reserve and apply**. If an account does not have enough free money for a reserve, the form says so and you cannot continue until you untick it. Reserving here needs an internet connection.

### Automatic plans on recurring income

A recurring income rule can have an **Income plan (optional)**. See [Recurring transactions](#recurring-transactions). When you confirm that income, the plan is applied for you. An income confirmed offline gets its plan when it syncs.

### Planned vs actual

For each month, **Planned vs actual** shows your **Income**, how much is **Planned**, and what is **Unallocated** (income with a plan but not given a job yet). **Incomes with a plan** lists them. If lines add up to more than the income, it shows **Over-allocated**.

You can edit plans you created. The Owner can edit all and delete any plan.

**Reports** has an **Income plans** report that compares planned and actual amounts for each month and destination. See [Reports](#reports).

---

## Reports

Reports show your money over time. Tap **Reports** in the main navigation.

![The Reports page on a phone with the period selector, charts and tables](images/16-reports.png)

### Choose what to look at

- **Wallets:** open the **Wallets (… of … selected)** panel and tick the wallets to include. Wallets can only be combined if they use the same currency.
- **Period:** choose **6 months**, **12 months**, **Year** or **Custom**. Use the arrows (**‹** and **›**) to move earlier or later. With **Custom**, choose a **From** and **To** month (up to 24 months).
- **Detail month:** picks which month the detail tables show.

If new changes arrive from your wallets, a banner offers a **Refresh** button.

### What you get

| Report | What it shows |
|---|---|
| **Income vs spending** | Income, spending and the difference, month by month. |
| **Spending by category** and **Income by category** | Where money went and came from. Charts show the biggest five; tables list all. |
| **Spending by member** and **Income by member** | Who paid or received. In shared wallets you can switch between **Who paid** and **Whose share**. |
| **Budget performance** | How much was budgeted, spent and left each month. |
| **Net Worth** | Total Balance, Owed and Net Worth at each month end, plus a comparison with last year. |
| **Can I afford this?** | Checks whether a purchase fits (see below). |
| **Forecast** | What to expect in the coming months (see below). |
| **Account analysis** | Income, expenses, transfers and balance for each account. |
| **Reserved funds** | What was reserved, released and spent from funds each month, how much was reserved at the month's end and what was available to spend. |
| **Income plans** | What your income plans planned compared with what was actually done, by month and destination. |
| **Events** | Each event in the period with its dates, status, budget, amount spent, what is left or over and its daily average. |

### Whole wallets or My share

In **Income vs spending**, the category reports, **Net Worth** and the **Forecast** you can switch between **Whole wallets** and **My share**. **My share** counts only your part of shared wallets, using your splits and your payments. In a Split wallet, **Net Worth** in My share also counts what you owe or are owed in splits. **Budget performance** has the same switch.

### Forecast

The **Forecast** looks ahead from your recent months and what is already scheduled. Choose the length with **3 months**, **6 months** or **12 months**. The table shows **Expected income**, **Expected spending**, **Expected net** and **Projected Net Worth** for each month, and what is **Scheduled**: recurring income and spending, loan interest, and installment and loan payments. It needs enough past transactions, otherwise it says there is not enough history yet.

- **Spending from:** **Usual spending** uses your recent average. **Use my budgets** uses the larger of your budget limit and what is already scheduled. It is not offered in **My share**, which uses your usual spending because budgets belong to the whole wallet.
- **Spending by category** shows each category's expected spending for this month and later months, with a **Download category CSV** button.
- **Planned from scheduled income** and **Reserved funds** show lines from income plans and reserve schedules. They are advice and are not counted again in the expected spending.

### Can I afford this?

This check answers whether a purchase fits after the money that is already coming and going. It is an estimate from your balances and the Forecast, and it records nothing.

1. Enter the **Amount (₱)**.
2. Choose **When** you want to buy, from this month onward.
3. If you selected more than one wallet or account, choose what to **Check against**: all selected wallets, one wallet, or one account.
4. Choose a **Safety buffer**: **None** or **One month of spending**. If your cards carry a balance, choose **Cards**: **Pay in full** or **Minimum payment**.

The answer is **Fits**, **Tight** (it fits but leaves less than your safety buffer) or **Doesn't fit yet**, with the amount left or short, the lowest point and the month it would fit if it does not fit now. **How this is worked out** lists every number behind it. Money set aside in reserved funds is not counted as free.

You can also open it from the **Dashboard** (**Can I afford this?**) or from a Wishlist item. From the Dashboard it selects that wallet in Reports if none is selected yet.

### Download your numbers

Each report has a **Download CSV** button that saves a spreadsheet file to your device. **Download transactions** saves all transactions of the selected wallets in the period. **Compare events** has its own CSV buttons too.

---

## Notifications

The **bell** at the top of the screen opens your notifications. A number on the bell shows how many are new (a "9+" means more than nine). Notifications are worked out by the app itself. MoneyWhere does not send push notifications or emails. If you like, it can also show an alert on your device while the app is open in the background (see [Alerts on this device](#alerts-on-this-device)).

![The notification centre on a phone with groups such as Bills & dues, Budgets, Wishlist, Reserved funds and Splits](images/17-notifications.png)

Notifications are grouped as:

- **Bills & dues:** recurring transactions, installments and card interest charges that are due or coming up, and credit cards near their due date or over their limit.
- **Budgets:** a budget that has reached 80% or gone over.
- **Wishlist:** items that are ready for your decision (**Still want it?**), fully funded, or close to their target date.
- **Reserved funds:** reserves to make, funds that are full, over their target date or overspent.
- **Events:** an event starting soon, or reaching 80% of its budget, or going over.
- **Splits:** who owes whom, a reminder when a balance has been open for 30 days or more, and new settlements recorded by someone else.
- **Activity:** transactions other members added to a shared wallet.

Tap a notification to go straight to the right place. Tap **Close** to leave. When there is nothing to show, you see **You're all caught up**. Opening the bell marks what it shows as read, on this device only. Activity from other members needs an internet connection. The rest works offline.

### Alerts on this device

You can ask MoneyWhere to show an alert on your phone or computer when something new appears in your notifications while the app is open in the background. This is an optional setting for each device.

1. Open **Profile** and find **Notifications on this device**.
2. Tick **Device alerts**. Your browser asks for permission. Allow it.
3. Under **Alert me about**, untick any group you do not want. **Activity** is not alerted.

An alert only says how many new notifications there are in each group, for example "2 new in Bills & dues · 1 in Splits". It never shows names or amounts. Tap it to open the notification centre. Nothing is shown while the app is closed, because the alerts come from the running app, not from a server. If the browser blocks alerts, the section says so and how to allow them. On an iPhone or iPad, add MoneyWhere to the Home Screen first (iOS 16.4 or later) and open it from there.

---

## Working offline

MoneyWhere keeps working when your connection drops. You can open data you already loaded, and you can add, edit and delete transactions. Those changes are saved on your device and sent to the server when you are back online. A few other things work offline too (see below).

![A transaction saved offline on a phone showing a pending sync label and the Offline status at the top](images/18-offline.png)

### The sync status

The label at the top of the screen tells you where you stand:

| Label | Meaning |
|---|---|
| **✓ Synced** | Everything has reached the server. |
| **↻ Pending sync (n)** | n changes are saved on your device and waiting to be sent. |
| **⚠ Sync issue (n)** | n changes need your attention. |
| **Offline · …** or **Showing saved data** | You have no connection. You are looking at data saved on your device. |
| **· Live** | You get updates from other members as they happen. |

A pending transaction is shown in your lists and included in balances, with a note such as **↻ Saved on this device · waiting to sync**. Sending is retried automatically.

### When a change is rejected

If the server cannot accept a change, the transaction shows a message in red. Two buttons may appear:

- **Keep server version:** shown when someone changed the same transaction before your offline change arrived. **The server version always wins.** Your offline change was not applied. Tap this to clear it and see the transaction as the server has it.
- **Dismiss:** shown when the server rejected a change, for example because the wallet was archived in the meantime. The change exists only on your device. Dismiss it, and enter it again if you still need it.

The same **Dismiss** button appears on a budget, a reserve or release, or an event choice that the server did not accept.

The app never silently throws away a pending change. It stays on screen until you dismiss it.

### What you can change offline

- **Transactions:** add, edit and delete. Confirming a recurring transaction, an installment payment, a card interest charge or a Wishlist purchase also works, and so do **Add funds** and **Withdraw** on a Wishlist item.
- **Budgets** (the Owner): set, change and remove a monthly budget for a month saved on your device. The budget shows **Saved on this device · waiting to sync** until it is sent.
- **Reserved funds:** **Reserve**, **Release** and **Spend from fund**.
- **The Event choice** of an expense in the transaction form.
- **Receipts** you pick while adding a transaction: they are kept on your device and uploaded after the transaction has synced. They stay on the device if you sign out and upload when you sign in again.

If someone else changed the same thing first, your offline change is not applied and the server's version wins. It stays on screen with a message and a **Dismiss** button (or **Keep server version** on a transaction) until you clear it. See below.

### What needs a connection

These need an internet connection: wallets, members and invitations; accounts and card terms; categories; recurring rules (creating, editing, pausing, deleting, **Skip**); Wishlist items, **Keep**, **Drop**, **Ask me later** and prices; installment plans and extra payments; reserved funds themselves (creating, editing, deleting, schedules and **Skip**); events (creating, editing, ending, changing what counts) and who may adjust them; income plans; settlements; adding or removing receipts on a saved transaction; export; and deleting a wallet or your account. Archiving and changing a category's colour also need a connection. Reports, the notification centre and **Compare events** can be read offline from what is saved on your device. Screens you have not opened before may say they are not available offline yet.

If you leave a wallet, delete a wallet or delete your account, the app first asks you to sync or discard pending changes, including receipts waiting on your device.

---

## Your profile and your data

Open **Profile** in the main navigation. It has these sections: your name and picture, **Your details**, **Work time (private)**, **Notifications on this device**, **Export your data**, **Delete account**, **Session** (**Sign out**) and links to the **Privacy Policy** and **Terms of Service**.

![The Profile page on a phone with the Notifications on this device, Export your data and Delete account sections](images/19-export-settings.png)

### Your details

Under **Your details**, set a **Display name** and, if you like, an **Avatar image URL (https)**, then tap **Save**. Other members see your display name in shared wallets.

### Notifications on this device

Under **Notifications on this device** you can turn **Device alerts** on or off and choose which groups alert you. See [Alerts on this device](#alerts-on-this-device). These settings are kept on this device only and need no connection.

### Export your data

1. On **Profile**, find **Export your data**.
2. Tap **Export my data**. This needs an internet connection.
3. Your browser saves one file with your profile, your wallets and everything in them that you can see, including other current members' transactions in shared wallets. It is created in your browser and is not sent anywhere.

The file contains financial information, so keep it somewhere safe. Changes that have not synced yet are not included. The export is a complete copy of your data in a file for backup. It is not a spreadsheet; for spreadsheets use the **Download CSV** buttons in [Reports](#reports).

**Receipts.** The data file lists your receipts (their details) but does not contain the files. To get the files, tap **Download receipts** under **Receipts** on the same card. It saves one ZIP with the receipt files of your wallets, in folders by wallet and transaction, and shows how many receipts and how much space they take. It needs an internet connection and is created on your device.

### Delete your account

Deleting your account is permanent.

1. On **Profile**, find **Delete account** and tap **Delete account…**.
2. The app checks your wallets and tells you what will happen:
   - Wallets where you are the only member are deleted with everything in them, including their receipts.
   - In wallets shared with others, you are removed. Your transactions stay and are shown as "Former member".
   - Your profile (name and avatar) is deleted and you are signed out everywhere.
3. If you own a wallet that has other members, the app stops you. Open that wallet's **Members** tab, then remove the other members or transfer ownership to one of them, and try again.
4. Tap **Export my data first** if you want a copy. Download your receipts from **Export your data** too, because they are deleted with the wallets.
5. Type **DELETE** to confirm, then tap **Delete my account**.

Account deletion needs an internet connection and is blocked while you have unsynced changes, including receipts waiting on your device ("Sync or discard pending changes first.").

### Privacy and terms

At the bottom of **Profile** and on the sign-in screen you will find the **Privacy Policy** and **Terms of Service**.

---

## Questions and troubleshooting

**I did not get the confirmation email.**
Wait a few minutes and check your spam folder. While the app is in testing, emails are limited and may be slow. If you see "Too many emails sent", wait and try again later.

**It says "Please confirm your email first."**
Open the confirmation email and follow its link, then sign in again.

**It says "Incorrect email or password."**
Check both and try again, or tap **Forgot password?**.

**The Dashboard says "No wallets yet."**
Go to **Wallets** and create one under **New wallet**.

**I cannot add a transaction.**
You need an account first. Only the wallet Owner can add accounts. The add button also disappears in an archived wallet, which is read-only until the Owner unarchives it.

**I cannot add accounts, categories or budgets.**
These are Owner-only. You will see "Only the wallet owner can add accounts." (or categories, or budgets).

**The top of the screen says "↻ Pending sync" and it will not go away.**
You may be offline, or the server may be unreachable. It retries by itself when you reconnect. Open **Wallets**, **Open**, **Transactions** to see each pending transaction and its message.

**A receipt did not upload.**
Open the wallet's **Transactions** tab. A receipt that could not be uploaded is listed under **Receipts not uploaded (n)** with the reason. Use **Retry** or **Discard**. The transaction itself is already saved.

**I cannot add a receipt.**
Receipts must be a JPEG, PNG or WebP photo or a PDF of up to 2 MB, with up to 5 per transaction and 100 per wallet. Adding one to a saved transaction needs a connection and a transaction that has synced. Only the Owner or the person who recorded the transaction can add or remove receipts.

**Device alerts do not appear.**
Check **Profile**, **Notifications on this device**. The browser may be blocking alerts, or the app may not be open in the background. Alerts are never sent while MoneyWhere is closed.

**It says "⚠ Sync issue".**
Open the wallet's **Transactions** tab. Rejected changes show what happened, with **Keep server version** or **Dismiss** buttons. See [Working offline](#working-offline).

**My offline change disappeared and the old values came back.**
Someone changed the same transaction before your change reached the server. The server version wins. Edit the transaction again if you still want your change.

**A button is greyed out.**
It probably needs an internet connection, or the wallet is archived, or you do not have the right role for it.

**"Showing data saved on this device. Reconnect to refresh."**
You are looking at saved data. Reconnect to see the latest.

**I deleted a category by mistake, or cannot delete one.**
A category with history, a budget, an event limit or a recurring rule cannot be deleted. Use **Archive** instead. You can **Unarchive** it later.

**How do I get my data out?**
Use **Export my data** on **Profile** for a full backup, **Download receipts** for your receipt files, or **Download CSV** in **Reports** for spreadsheets.

**Is MoneyWhere ready for everyone?**
Not yet. It is still in testing, and features and wording may change.
