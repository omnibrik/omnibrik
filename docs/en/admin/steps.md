# What a process is made of

## What starts it

| Start | When |
|---|---|
| By button | An employee starts it from the menu or from a record card |
| When a table changes | A record appeared or changed, with a condition |
| On a date in a record | 3 days before a contract ends, on a birthday, a week after a purchase |
| On a schedule | Every few minutes or hours, on weekdays, on the last day of the month |
| A client wrote | A message arrived in any connected channel |
| An email arrived | In the right mailbox, with a condition on subject, text or sender |
| From a link | Anyone opens a form without a CRM account |
| From another service | A service sends data to the address of the process |

## People

- **Task**: an employee does something and fills in a form.
- **Approval**: approve, reject or return. One person, everyone or a majority decides.
- **Calculator**: an employee enters numbers, the result goes into the request.

### If it is rejected

**Approval** asks **What if it’s rejected?**

- **Close the request**: it ends as rejected at once. This is the usual choice.
- **Return to a step…**: the request goes back to whoever did that step, together with the reason.
- **Follow the “Rejected” branch**: the step gets a second exit on the diagram with its own steps. For example, change the record’s status to “Cancelled” and write to the client.

After the steps of the “Rejected” branch the request closes as rejected: reports, the client portal and other services show it next to ordinary rejections. Parallel branches stop at that moment. If you choose **Go on**, the request continues just as it would after approval. A **Condition** step can check what was decided: the value “decision”.

## Data and money

- **Assign records**: hand out table records by rules. For example, 10 clients per call session, no more than 50 a day, never the same one twice. Two people never get the same record at once. The same step decides what happens if the request returns to it: add new records (usually) or take back the previous ones and assign again.
- **Table record**: create, find or edit. For every field you choose what to do with it: **Set a value** or **Clear**. For example, when a bike comes back, clear “Who has it now” and “Return by”. Fields that aren’t in the step stay as they are, and a required field can’t be cleared. A number can also be added or subtracted with a floor, **No less than**, so a balance never goes below zero.
- **Calculation**: a formula over the values of the request.
- **Calculate from table**: how many records, their sum, average, last value.
- **Code**: your own calculation in JavaScript. It runs apart from the system: no network, files or database. It needs the permission **Add code to processes**.
- **AI**: read an email or a document and fill in fields. It appears when AI is turned on, see [AI in the CRM](../services.md).
- **Conversion**: convert an amount to another currency and remember the rate.
- **Transaction**: record income, an expense or an accrual.
- **Create document**: an invoice, a certificate of completion, a contract or a label from a [template](documents.md).

## Logic

- **Condition**: take different branches. You can also send a random share down a branch, for example 10% of the work for a check.
- **For each record**: do the same with every matching record. An error on one does not stop the others.
- **In parallel**: follow several branches at once. The request goes on when all or the first of them are finished.
- **Wait**: wait for a time, a date or until a table record changes. You can set a time limit and a separate branch in case it didn’t happen. Example: [A card that moves the request](../recipes/card.md).
- **Go back**: return the request to an earlier step.
- **Finish**: close the request on this branch with a clear outcome.

## A threshold for an amount

Next to a threshold in a condition there is a currency sign. The system first converts a payment in another currency at the exchange rate, so €900 will not slip past the approval of “more than $1,000”.

- Do you need a threshold in euros? Add the condition “currency is EUR” to the same group, and € appears next to the number.
- Is there no rate for this currency? The request stops with a clear reason instead of passing silently. In a table such a record does not match the condition.
- Table filters, accruals and webhooks compare amounts in the same way.

The exception: **Show when…** and **Required when…** of a form field compare the number itself, without the rate. To demand a document for a large amount, a separate branch of the process is safer.

## Communication

- **Notification**: tell an employee or a role.
- **Message to client**: write where the client wrote from and wait for an answer if needed.
- **Send email**: a letter to any address, with a subject and attachments.
- **Another process**: run a process inside a process.
- **Service tool**: do something in a connected service through MCP.
- **Service request**: send data to another service or get it.
- **Wait for service response**: wait for a payment, a signed document or a call. Example: [Taking payments](../recipes/payment.md).
- **System action**: put together a payroll run, create or block an employee’s sign-in, assign a level.

Modules add their own steps to this list.

## Values and formulas

Any field of a request, a record or an earlier step can be put into text, a condition or a formula: **Insert value**. A step done by a person has two more values: **done by** and **done at**. Put them into a message, a document, a condition or a record field. Fields in formulas are written in curly brackets, values are separated by semicolons:

```
{Price} * {Quantity}
if({Amount} > 100000; {Amount} * 0.05; 0)
```

There are functions for dates (`adddays`, `addmonths`), numbers (`round`, `max`, `min`), text and exchange rates. The full list is under the formula field.
