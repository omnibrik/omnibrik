# Orders from an online shop

A buyer paid for an order on the website, and the shop told the CRM about it: the table got a record with the phone and the items, and a manager got a task. No more copying orders by hand.

The same way you connect a form on your website, a site builder, a survey service, a payment system and a delivery company: anything that can send webhooks. The CRM must be open from the internet over `https`, otherwise the service cannot reach it.

The quick way: import the [ready setup](../../files/en/orders.json) in **Transfer and history**. It has a table, a process and the mapping for the example message below. All that’s left is to catch a message from your shop and correct what is taken from where.

## 1. The address

Create a process and answer the question **When does the process start?** with **From another service**. Press **Create link** if there is no address yet, and copy it.

In the settings of the shop find “Webhooks” or “Notifications”. Paste the address, choose the event “Order paid” and the JSON format if the shop asks about it.

## 2. A sample message

Press **Catch a sample** in the CRM and “Send test” in the shop. No such button? Make a small order yourself. The process doesn’t have to be published for this.

Don’t want to wait and there is an example in the shop’s help? **Paste an example**. To get acquainted, take this one:

```json
{
  "id": "evt_1842",
  "type": "order.paid",
  "order": {
    "number": "1042",
    "total": 10990,
    "customer": { "first_name": "Anna", "last_name": "Smith", "phone": "+1 202 555 0123", "email": "anna@example.com" },
    "items": [{ "name": "Kettle", "price": 7000 }, { "name": "Mug", "price": 3990 }]
  }
}
```

## 3. What goes where

Press **Choose what goes where**. If the form of the process is still empty, the CRM lists what it recognized in the message: press **Add these fields**. If there are fields already, press **Match for me**.

Check the three places where services differ most:

- The amount. In the example 10990 is 109.90. Turn on **The amount is in the smallest units: 1099 is 10.99** for it.
- The name. The first and the last name come separately: put both values into one field.
- The items. There are several of them, and the field gets a list separated by commas: “Kettle, Mug”.

At the bottom of the window **What the result is** shows the request. Is everything right? **Done**.

## 4. Which messages to take

A shop writes not only about payments. For **Which messages to take?** add a **Condition**: `type` equals `order.paid`.

For **Did the same thing arrive twice?** turn on **Do not start a second request** and choose the order number. The shop sends the message again if the CRM didn’t answer at once, and there will still be only one order.

## 5. Checking the sender

If the shop showed a secret or a signing key next to the address, turn on **Accept only verified ones** and press **Add secret**. The CRM fills in the way of checking by itself if it saw a signature in the sample message. With the check a stranger’s order won’t get through, even if someone has learned the address.

## 6. What the process does next

1. **Table record**: create a record in “Orders”.
2. **Task** for a manager: “calls the client and packs the order”.
3. **Publish**.

## If something didn’t arrive

Open **Message log** in the start:

| In the log | What to do |
|---|---|
| Empty | The shop didn’t send anything: check the address and the event in its settings |
| **Skipped** | A condition worked. If it shouldn’t have, correct it |
| **Repeat** | There was such an order already. Usually this is right |
| **Partly accepted** | There is a request, but some field is empty: it says which one. Correct what goes where |
| **Not accepted** | It says which field didn’t fit. Correct the settings, publish, open the message and press **Retry** |
| **Not accepted** with a line and a character | The shop sent broken text. Retrying it is useless: show this place to the shop’s support |
| **Sender not verified** | The secret in the CRM and in the shop is different |
