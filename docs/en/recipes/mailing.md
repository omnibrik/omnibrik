# Email campaign

Only those who agreed get the letter, each with their own name. Before sending you see how many there are, and after it a summary arrives.

> You may write only to people who gave their consent. In many countries sending without it is fined.

First connect a mailbox: **Settings**, **Email**. The quick way: import the [ready setup](../../files/en/mailing.json) in **Transfer and history**, then publish the process.

## 1. The table “Recipients”

Fields: “Name” (text), “Email” (email, **No duplicate values**), “Agreed to receive letters” (**Yes or no**). Addresses can be [imported from Excel](../admin/tables.md).

## 2. The process “Email campaign”

1. **Start** by button. The fields “Subject” (text) and “Letter” (**Long text**).
2. **Calculate from table**: table “Recipients”, conditions “Agreed: yes” and “Email is filled in”. The result goes into the field “Recipients count”.
3. **Approval** by whoever is responsible for campaigns: “allows sending ‘Subject’, recipients: 214”. This is the last chance to notice a mistake.
4. **For each record**: the same table and the same conditions. Set a limit under **No more than**.
5. Under this step, **Send email**. To: the email of the current record. Put the name into the text: “Hello Anna”.
6. **Notification** to the author: how many were sent and how many failed. These numbers are among the values of the step.

## What the system does itself

- Adds an unsubscribe link to every letter. Those who unsubscribed get no more campaigns, while replies about their own requests still arrive.
- Sends no more letters per hour than the mailbox allows. The rest go later.
- Does not stop if one address rejects the letter: it goes into the list of errors.

The request shows how many have been processed and has a **Stop** button.

## Check it

Add three recipients: two with consent and one without. Start the campaign: the approval says “recipients: 2”, and two people get letters.

## Tips

- Mail services limit the number of letters per day. For thousands of addresses you need a separate mailbox or a campaign service.
- Send the first campaign to yourself and two colleagues: add a temporary condition “Name equals …”.
