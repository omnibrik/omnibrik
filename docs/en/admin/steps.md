# What a process is made of

## What starts it

| Start | When |
|---|---|
| By button | An employee starts it from the menu or from a record card |
| When a table changes | A record appeared or changed, with a condition |
| On a date in a record | 3 days before a contract ends, on a birthday, a week after a purchase |
| On a schedule | Every few minutes or hours, on weekdays, on the last day of the month |
| A client wrote | A message arrived in any connected channel. You can name words: “stop” isn’t triggered by “stop-light”, while “deliver” also finds “delivery” |
| An email arrived | In the right mailbox, with a condition on subject, text or sender |
| From a link | Anyone opens a form without a CRM account |
| From another service | A service sends data to the address of the process |

A start on a date waits for its day. A contract was entered five days before it ends, and the reminder is set for two weeks before? Such a record is normally skipped. Turn on **Don’t skip late records**, and the request starts right away.

The time can be counted in working days: a visit on Monday is mentioned on Friday. Working days and holidays are set in [general settings](general.md#working-time).

### From another service

An online shop, a form on your website or a payment system writes to the address of the process by itself. You don’t have to know what is inside its messages.

1. Choose **From another service**, copy the address and paste it into the settings of the service. There it is usually called a webhook or a Webhook URL.
2. Press **Catch a sample** and make a test order in the service. The CRM waits for half an hour, and the process doesn’t have to be published for this. If you have an example from the service’s help, press **Paste an example**.
3. Press **Choose what goes where**. On the left is everything that arrived, with examples. On the right choose a form field, **Do not take** or a new field. The CRM matches similar ones by itself: **Match for me**.
4. At the bottom of the same window is **What the result is**: the request filled in from this message.

What else you can choose in the window:

- There are several values, for example the items of an order. Take **All, separated by commas**, **First**, **Last**, **Add them all up** or **Count how many there are**.
- **A separate request for each item**: one message with a list starts as many requests as there are items in it. A message with more than 100 is not accepted, and the log says so.
- Is there a list inside a list, for example the items of each of several orders? Choose the inner one: a request starts for every item and gets the number of its own order. An empty place in the list doesn’t shift the other lines.
- The first and the last name came separately? Put both into the same text field, and they are joined with a space.
- The service sends amounts in cents: 1099 instead of 10.99. Turn on **The amount is in the smallest units: 1099 is 10.99**.
- A number like 1,299: thousands or a fraction? The CRM reads an amount of money as one thousand two hundred ninety-nine. For an ordinary number it shows a warning, and you choose whether it’s thousands or a fraction.
- A date like 03/04/2026: say what comes first, the day or the month.
- Does the form have a “Link to table” field? For **Where to take records from** choose a list, and the CRM adds a table record for every item. To avoid duplicates, choose the field that finds an existing record.

The other questions of the start:

- **Which messages to take?** For example, only those where `status` equals `paid`. The CRM skips the rest and marks them in the log.
- **Did the same thing arrive twice?** Services send a message again if the answer is late. Turn on **Do not start a second request** and show where the order number is. If a message has no number, the request still starts, and the log and the history say that it wasn’t checked for a repeat.
- **Check the sender?** You need the secret the service showed next to the address. The CRM understands an HMAC signature, a signature together with the time, Standard Webhooks and a simple secret word. It suggests the way from the sample message. A Standard Webhooks secret starts with `whsec_`: copy all of it, the CRM won’t save a cut one.
- **Does the service check the address?** Some services open the address first and wait for an answer. While the CRM waits for a sample message, it answers by itself; after that you need **Reply to the check**.

The **Message log** window shows the latest messages: accepted, skipped or not accepted, and why. **Partly accepted** means the request started but some value didn’t fit: it says which one. A message with an error in its own text is shown as it came, with the line and the character where it is broken. It can’t be retried: only the service can fix it. Fixed the settings? Open the message and press **Retry**. A double click doesn’t start a second request. If a message is not accepted, the editors of the process get a notification. The log is kept as long as **Sent webhooks** in **Server and storage**.

The values themselves are visible to those who can see all requests of the process. Passwords, keys and card numbers are hidden from everyone.

## People

- **Task**: an employee does something and fills in a form.
- **Approval**: approve, reject or return. One person, everyone or a majority decides.
- **Calculator**: an employee enters numbers, the result goes into the request.

### If it is rejected

**Approval** asks **What if it’s rejected?**

- **Close the request**: it ends as rejected at once. This is the usual choice. Employees see “Rejected” and the reason in the result. Reports and the client portal show just “Rejected”: whether the client sees the reason is set separately, in the portal settings.
- **Return to a step…**: the request goes back to whoever did that step, together with the reason. They get the notification “Sent back for changes”. The **Return to an earlier step** step says the same when someone else’s work is returned. When people go on with their own work, it is an ordinary new task.
- **Follow the “Rejected” branch**: the step gets a second exit on the diagram with its own steps. For example, change the record’s status to “Cancelled” and write to the client.

After the steps of the “Rejected” branch the request closes as rejected: reports, the client portal and other services show it next to ordinary rejections. Parallel branches stop at that moment. If you choose **Go on**, the request continues just as it would after approval. A **Condition** step can check what was decided: the value “decision”.

## Data and money

- **Assign records**: hand out table records by rules. For example, 10 clients per call session, no more than 50 a day, never the same one twice. Two people never get the same record at once. The same step decides what happens if the request returns to it: add new records (usually) or take back the previous ones and assign again.
- **Table record**: create, find or edit. For every field you choose what to do with it: **Set a value** or **Clear**. For example, when a bike comes back, clear “Who has it now” and “Return by”. Fields that aren’t in the step stay as they are, and a required field can’t be cleared. A number can also be added or subtracted with a floor, **No less than**, so a balance never goes below zero. The question **Who owns the record?** is described [below](#who-owns-the-record).
- **Calculation**: a formula over the values of the request.
- **Calculate from table**: how many records, their sum, average, last value.
- **Code**: your own calculation in JavaScript. It runs apart from the system: no network, files or database. It needs the permission **Add code to processes**.
- **AI**: read an email or a document and fill in fields. It appears when AI is turned on, see [AI in the CRM](../services.md).
- **Conversion**: convert an amount to another currency and remember the rate.
- **Transaction**: record income, an expense or an accrual. The money came yesterday and was marked today? Pick a date field under **On what day to record it?**
- **Create document**: an invoice, a certificate of completion, a contract or a label from a [template](documents.md).

### Who owns the record

**Table record** asks **Who owns the record?** Usually a new record belongs to the requester, and an existing one keeps its owner. You can choose something else:

- **Whoever did a step…**: the deal goes to the person who took the call.
- **Employee from a field**: someone named in the form or written in another record.
- A role: its people get records in turn. The next one goes to whoever has waited longest since a process gave them a record of this table, even if they have already passed it on. Records that people created or took themselves don’t count. Anyone on time off is skipped. **People on shift first** gives records to those who are working right now.

The record’s team changes together with the owner, and the owner gets a notification. Did they get many records at once? There is still one notification, with their number. Is there nobody to give the record to? The request goes on, and its history says why.

To make the owner follow a field everywhere, not only in processes, turn on **This person owns the record** in an “Employee” field, see [Tables and fields](tables.md#who-owns-the-record). If that field doesn’t allow everyone, only the people it allows take turns.

## Logic

- **Condition**: take different branches. You can also send a random share down a branch, for example 10% of the work for a check.
- **For each record**: do the same with every matching record. An error on one does not stop the others.
- **In parallel**: follow several branches at once. The request goes on when all or the first of them are finished.
- **Wait**: wait for a time, a date or until a table record changes. You can set a time limit and a separate branch in case it didn’t happen. Example: [A card that moves the request](../recipes/card.md).
- **Go back**: return the request to an earlier step.
- **Finish**: close the request on this branch with a clear outcome. **Show this outcome to the person who submitted the request by link** tells them how it ended instead of the general “Request sent”: “You are booked” or “No seats left, you are on the waiting list”. It works when the request finishes right away.

## Time limits

Tasks, approvals, waiting and the steps that wait for an answer have a time limit. In minutes and hours it usually runs without a break, at night too.

- **Only count working hours**: time stops at night, on weekends and on holidays. A request comes on Friday half an hour before closing with a limit of one hour: it ends on Monday half an hour after opening. Working hours are set in [general settings](general.md#working-time).
- **Only count shift hours**: for steps done by an employee. Time counts while they have a scheduled shift.

A limit in working days already follows the working hours.

## A threshold for an amount

Next to a threshold in a condition there is a currency sign. The system first converts a payment in another currency at the exchange rate, so €900 will not slip past the approval of “more than $1,000”.

- Do you need a threshold in euros? Add the condition “currency is EUR” to the same group, and € appears next to the number.
- Is there no rate for this currency? The request stops with a clear reason instead of passing silently. In a table such a record does not match the condition.
- Table filters, accruals and webhooks compare amounts in the same way.

The exception: **Show when…** and **Required when…** of a form field compare the number itself, without the rate. To demand a document for a large amount, a separate branch of the process is safer.

## Communication

- **Notification**: tell an employee or a role.
- **Message to client**: write where the client wrote from and wait for an answer if needed. Who to write to and what to do if it fails is described [below](#who-to-write-to-and-what-if-it-fails).
- **Send email**: a letter to any address, with a subject and attachments.
- **Another process**: run a process inside a process.
- **Service tool**: do something in a connected service through MCP.
- **Service request**: send data to another service or get it.
- **Wait for service response**: wait for a payment, a signed document or a call. Example: [Taking payments](../recipes/payment.md).
- **System action**: put together a payroll run, create or block an employee’s sign-in, assign a level, [mark time off](#time-off-from-a-process).

Modules add their own steps to this list.

### Time off from a process

**Record time off** writes the days and the substitute after an approval, **Cancel time off** removes those days. Tasks, shifts and bookings follow at once, and the substitute is told by the system. A ready process, **Time off request**, is in the [catalog](processes.md).

- The permissions of the person who submitted the request are checked. Anyone can record their own time off, someone else’s is recorded by their manager or by HR.
- The person’s other time off stays. Do the days overlap? The latest decision counts.
- All the days have already passed? It is too late to record them, and the action returns “no” in the value **time off recorded**. You can put a condition on it.

### Who to write to and what if it fails

The question **To whom?** in **Message to client** has two answers.

- **To this request’s client**: whoever wrote to you, or the person whose record started the request.
- **To the client from a field**: whoever is selected in a “Link to table” field. For example, a deal started the request, and you need to write to the client selected in it. The address comes from the phone or email in that record. If they have written or called before, the message goes to the same conversation. The system doesn’t write to a deleted client.

This step and **Send email** ask **If it can’t be sent?**

- **Stop the request**: when there’s nowhere to write, the request stops with a clear reason, and the step can be repeated. This is the usual choice.
- **Follow a separate branch**: the branches “Sent” and “Failed” appear on the diagram. The request takes the second one if the client has no address, the channel isn’t connected, the message wasn’t delivered or the recipient unsubscribed. Put a task there: call the client.

With a filled “Failed” branch you can publish the process before email is connected: the system only warns you. Sometimes an email service reports a refusal later, after a few hours. By then the request has moved on, and the refusal stays in its history.

## Values and formulas

Any field of a request, a record or an earlier step can be put into text, a condition or a formula: **Insert value**. A step done by a person has two more values: **done by** and **done at**. Put them into a message, a document, a condition or a record field. An employee field has one more value, **role**: a condition can use it to send a request different ways, for example to a doctor or to a technician. Fields in formulas are written in curly brackets, values are separated by semicolons:

```
{Price} * {Quantity}
if({Amount} > 100000; {Amount} * 0.05; 0)
```

There are functions for dates (`adddays`, `addmonths`, `monthend`, `month`: “May 2027”, `when`: “Tue, Jan 5, 19:00”, `datetime`, `nextday`: the next Tuesday or Thursday), numbers (`round`, `max`, `min`), text and exchange rates. Inside a text, write an amount with `money(amount; currency)`: “150 000 $”. The full list is under the formula field.
