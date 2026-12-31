# Stock with live balances

Receiving adds to the balance, issuing subtracts from it. However many people take goods at the same moment, the balance never goes below zero: whoever did not get enough sees it at once.

The quick way: download the [ready setup](../../files/en/stock.json) and import it: **Settings**, **Transfer and history**, **Import setup**. The templates have a bigger version with sales and a report. Below is the same thing by hand, it takes 10 minutes.

## 1. The table

Create a table “Materials” with these fields:

| Field | Type |
|---|---|
| Name | Short text, tick **No duplicate values** |
| Balance | Number |
| Reorder when this much is left | Number |
| Price | Money |

Add a couple of records and enter how much there is now.

## 2. The process “Receive material”

1. **Create process**, **Build it myself**, **Start from scratch**.
2. Click **Start** and under **What to fill in at the start?** add two fields: “Material” (type **Link to table**, table “Materials”) and “How much came in” (**Number**). Both **Must be filled in**.
3. Add the step **Table record**:
   - **What to do with the record?** Edit.
   - **Which record to change?** From the field “Material”.
   - **Which values to write?** The field “Balance”, **Add**, **From the request**, “How much came in”.
4. **Publish**.

## 3. The process “Issue material”

Copy the receiving process and change **Add** to **Subtract** in the step. Then:

1. Press **No less than…** and leave 0.
2. To the question **What to do if there isn’t enough?** answer **Follow a separate branch**. Two branches appear on the diagram: enough and not enough.
3. In the “not enough” branch put a **Notification** to the author of the request and **Finish** with the outcome “Not enough”.

## 4. Check it

Enter a balance of 10 and issue 6 three times. One goes through, two requests close as “Not enough”, and the balance is 4.

## So that nobody edits the balance by hand

In the role, open the fields of the table “Materials” and make “Balance” view-only. Processes will still change it, but a person cannot type in a number of their own.

## What to add

- A reminder every morning that it is time to reorder: start **On a schedule**, the step **Calculate from table** with the condition “Balance is less than the threshold”, then a **Notification**.
- The money spent on supplies: a **Transaction** step in the receiving process.
- A history of movements: a **Table record** step that creates a record in a table “Movements”.
