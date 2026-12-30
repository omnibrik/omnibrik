# Who sees what in a request

A process may ask for a password, bank details or a date of birth. The author of the process decides who sees them, for each field separately. Until they decide, a field is visible to everyone the request is open to, and hidden and personal fields are closed the same way as in tables.

## One field

In the settings of a form field there is a line, **Visible to**. Usually it says **Everyone can see it**, that is, everyone the request is open to. Press **Edit** and choose an answer:

| Answer | What happens |
|---|---|
| **Everyone in the request** | Everyone the request is open to sees the whole value |
| **As dots, revealed with a button** | Those who work on the request reveal it, and it goes to the log |
| **Only whoever filled it in and the assignees** | Others will not even see the name of the field |
| **Custom set** | You decide for each participant |

The participants are: who started the request, who filled in the field, whoever does the steps, a role, the team lead, the person responsible for the process, the one who monitors it, the client, other services and AI. Each can see the field **In full**, **As dots**, as the words **Filled in**, or **Can’t view**. If a person fits several lines, the widest one applies.

The builder recognizes a field called “Password” or “Card number” by itself and offers to close it with one click.

## Everything at once

The **Who sees what** tab in the builder: fields in rows, participants in columns. Click a cell to change the answer. **View as** shows the request card the way the chosen participant will see it. The values in it are made up.

If too many people see something important, the system highlights it in words but does not stop you from publishing.

## Dots

- **Who reveals them** and **How dots are revealed**: with a button that leaves a line in the log, or after confirming sign-in. If the author has not chosen, the company’s answer from the [Rules](rules.md) applies.
- Every reveal is visible on the **Who viewed what** page.
- An administrator always knows that the field exists and can reveal it, also with a line in the log. Otherwise there would be nobody to fix a mistake in the rule.

## When the request is closed

You can **Keep** the value, **Hide with dots** or **Erase permanently** in a few days. What is erased leaves the request, tasks, history and notifications, and nobody can bring it back. What was sent to the client, finished documents and table records stay: they have permissions and periods of their own. Before publishing, the system names the report, document or commission that still needs the field.

## What to show the assignee

A task has a question, **What to show the assignee?**. Usually it is **Everything open to them**. Choose **Only what I choose** if two fields out of twenty are enough for the work: the card is shown next to it. The **Assign records** step has a similar question: **What does the recipient see in the record?**

## Where else the rule works

In lists, notifications, emails, documents, reports, exports, the client portal, the API and AI answers. A value calculated from a closed field is never visible to more people than the field itself. Passwords and secrets never get into notifications and never go to AI.

Fields of the table records themselves are closed elsewhere: the role’s permissions on the table, the **Access** tab.

## For the whole company

**Settings**, **Who viewed what**. The **New fields** part decides what to offer the author for passwords, bank details, phones, emails and personal data, which words to recognize them by and how long to keep them. Only new fields get the rule.
