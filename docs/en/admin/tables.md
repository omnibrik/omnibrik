# Tables and fields

## Create a table

1. **Tables**, **Create table**. Write a name and what the table is for.
2. On the **Fields** tab add fields. On the right you see at once that **This is what the form looks like**.
3. On the **Access** tab decide who the table is open to. Until you do, only administrators and roles with a rule “for new tables” see it.

The first field usually serves as the record’s name: it is shown in lists, links and search. You can choose another one on the **Name and appearance** tab.

## Field types

| Field | What for |
|---|---|
| Short text, Long text | A name, a note |
| Number, Money, Currency | Money can be in the main currency, a fixed one or a different one in every record |
| Date, Date and time | A deadline, a meeting |
| Booking time | A client or an employee picks only a free time, see the [recipe](../recipes/booking.md) |
| List, Multiple options | Status, type. A list makes a board |
| Yes or no | Consent, a tick. A required field asks for **Yes** or **No** and won’t let you skip it |
| Phone, Email, Link | Checked on input, used to find duplicates |
| File | A contract, a photo, up to 25 MB each |
| Employee, Team | The person or department in charge |
| Link to table | An order is linked to a client |
| Formula | Counted from the fields of the same record: `{Price} * {Quantity}`. Is there an exchange rate in it? Choose when to recalculate: only when the record is edited, or also once a day |
| Rollup field | A sum or a count from another table: how much a client has bought |
| Field from a linked record | The client’s phone in an order card |
| Secret | A password, a key, a card. Stored encrypted, revealed with a button |

A field can be marked **Must be filled in**, **No duplicate values** and **Personal data: only visible to roles with this permission**. A field can be shown or required only under a condition: **Show when…**, **Required when…**.

## What can be chosen and what is filled in from the start

These questions are in the field window. The usual answer limits nothing.

- **Which records can be chosen?** For a “Link to table” field. Answer **Only matching ones** and add a condition: “Status” equals “Available”. You can also compare with a neighboring field and with a field of the record chosen in it: the city of the bicycle equals the city of the client. Until a client is chosen, the system asks to fill that in first.
- **Who can be chosen?** For an “Employee” field: people with these roles, people from this team, or the team of the person filling in the form. A team counts together with the teams inside it.
- **Default value**: a fixed one, today, now, the person creating the record, or their team. Every new record gets it if the field was left out: by hand, by import, through the API or from a process. Cleared it in the form? The field stays empty. Existing records don’t change.
- **Only “Yes” is accepted: for example, agreement to terms**. For a required “Yes or no” field. Without this mark, “No” is an answer too.
- **Include in totals below the table**. For numbers and money. A field with a name like “Number”, “Code” or “Year” is not added up by itself, the others are. You can change either answer.

The server checks the conditions wherever the value comes from: a card, a form, an import, the API, an AI agent. What was already in the record is not an error: the bicycle has been rented out, and you can still edit the old rental record.

Is the field used for selection hidden from a role? The list would give its value away, so the person can’t choose and sees why. The answer can be changed in **Company rules**.

## A word that opens a link

The table says “Anna”, and a click opens Anna’s page. This takes two fields: the word itself and the address.

1. Click the name of the column with the word and choose **Set up field**.
2. In the list **What clicking the value opens** choose **A link from a new field**. The system adds a “Link” field by itself. If you already have a field with the address, choose that one.
3. Press **Save field** and enter the address in each record. You can hide the address column afterwards.

A word with an address is colored and underlined, a word without one stays as it is. This works for text, a number, an amount, a date or a list option. A phone, an email and a file open their own thing. If the address field is closed to someone, they see just the word.

## Import from Excel

1. Open a table and choose import from a file. `xlsx` or `csv` up to 25 MB will do, with column names in the first row.
2. Match columns with fields. You can create a missing field right there. The system suggests its type: the one that fits more than half of the values in the column, and it recognises phone numbers and emails by their content. You can change the suggested type.
3. Decide what to do if a record already exists: skip it, update it or create one more. Duplicates are found by any field, including one you are creating now.
4. Press **Check**. The system shows how many records it will create, where the errors are and which rows are duplicates: the row number in the file and what it matches. A word among numbers is also listed as an error: correct it in the file or choose the “Text” type for the column. Nothing changes in the table until you confirm the import.

Were there links under the words in the file? Another column appears next to such a column, for example “Name: link”. Create a field for it, and the words will open the same pages. Links from Google Sheets are carried over the same way: download the sheet as `xlsx`. When you export to Excel, the words stay links too.

If a process starts on new records, tick **Don’t start processes for these records**: otherwise importing a thousand clients starts a thousand requests.

## Change a field

You can change the type at any time. Before that you see how many values will not carry over. Undoing it through **Transfer and history** brings the values back too.

Deleted records, fields and tables stay in the trash. How long is decided in **Settings**, **Server and storage**.

## Duplicates

The table menu, **Find similar records**. Phones and emails are compared regardless of how they are written: `+1 (202) 555-01-23` and `+1 202 555 01 23` are one number. Do people write local numbers without a plus? [Choose the country](general.md#local-phone-numbers). Merging moves requests, links, files and the discussion to the main record, and it can be undone.

## Who can see what

The **Access** tab has the same permissions as the role. A usual set for a manager: sees all records, adds, edits their own, does not export. Exporting to Excel is a separate permission: give it to few.
