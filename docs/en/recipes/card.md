# A card that moves the request

A manager takes an order, the workshop works on a board. Someone moves the card to “Ready”, and the request goes on by itself: the client gets a message, and the manager gets a task to hand the order over. Not a single extra button.

## 1. The table “Orders”

| Field | Type |
|---|---|
| Order | Short text |
| Status | List: New, In progress, Ready, Handed over |

Create a **Board** view by the field “Status”: this is where the cards are moved.

## 2. The process “Order”

1. **Start**: by button. The form has the field “What we make”.
2. The step **Table record**: create a record in “Orders”. The name comes from the form, the status is “New”.
3. The step **Wait**. To the question **What to wait for?** answer **A record to change**.
   - **Which record to watch?** The one from the step that created the order.
   - **What should become true?** “Status” is “Ready”.
   - **How long to wait?** **No longer than** 3 days.
   - **If it didn’t happen in time?** **Follow a separate branch**.
4. Two branches appear on the diagram. In “It didn’t happen in time” put a **Notification** for the manager: “The order has not been ready for three days”.
5. After the branches, the step **Task**: “hands the order over”, and then **Table record** with the status “Handed over”.
6. **Publish**.

After either branch the request goes on. If a late order should be closed, put **Finish** at the end of the branch. Want to keep waiting? Put **Go back** there, to the waiting step.

## Which records can be watched

- The one the request started from.
- The one created or found by the step **Table record**.
- The one chosen in a “Link to table” field.
- Assigned records. There may be several: **Wait until all of them match** or **Any one is enough**.

Does the record already match when the request reaches the step? Then it won’t wait.

## 3. Check it

Start a request, open the board and move the card to “Ready”. The next step appears in the request at once. While it waits, its card shows which record it is waiting for and until when.

There is no board in a test run, so the system asks you: the record changed in time or it didn’t.
