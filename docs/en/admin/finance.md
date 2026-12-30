# Finance

This is management accounting: how much money there is, where it came from and where it went. It does not replace bookkeeping or tax reports.

## Start

1. Choose the main currency if you did not do it in the wizard. A chosen one can be changed while there are no transactions or accruals.
2. In the **Finance** section, on the **Settings** tab, create accounts: a bank, a till, a wallet. Enter the **Opening balance**.
3. Check the income and expense categories.

## Transactions

The **Transactions** tab: **Income**, **Expense**, **Transfer** between accounts. A recorded transaction cannot be edited or deleted, only reversed: both entries stay in the history.

Most transactions are recorded by processes. In the ready-made payment approval process an employee asks for a payment, a manager approves, finance pays, and the expense appears by itself.

The CRM does not send money to people or suppliers. It records what you did in the bank.

## Currencies

- Every amount has its own currency. Amounts in different currencies are never added without conversion.
- Rates update themselves. The **Rates** tab shows how fresh they are. You can enter a rate by hand or connect your own source.
- If there is no rate for the date of a transaction, the system says so instead of using zero.
- For buying and selling you can keep separate rate sets with a markup.
- The markup of a set applies once, even if the deal does not include the main currency. You sell USDT for pounds with a 2% markup: the client pays 2% above the average rate.
- A threshold in a process condition is compared at the exchange rate too, see [A threshold for an amount](steps.md#a-threshold-for-an-amount).

## Budget and reports

- **Budget**: a monthly plan by category next to the actual figures.
- **Cash flow**: money in and out by category, team and project. Exports to Excel.
- **Overview**: balances, income and expenses for the month.

Close a month once you have checked it: nobody can change its transactions after that.

## Several legal entities

Add a second company in the finance settings, and each one gets its own accounts, details and documents. Reports are counted for one or for all together. A role can be limited to chosen companies.
