# Taking payments

The process issues an invoice in a payment service, waits for the payment, verifies it with the service itself and records the income.

You need a contract with a payment service, its key and its API description. The CRM must be open from the internet over `https`, otherwise the service cannot report the payment. There are no ready bank connections in the box, so replace the addresses and field names below with your own.

The quick way: import the [ready setup](../../files/en/payment.json) in **Transfer and history** and change the address `pay.example.com` in two steps. Without the key the process stays a draft.

## 1. The key

**Settings**, **Secrets**: add “Payment service key”. You cannot look at it later, only replace it. It never gets into the log or the history.

## 2. The form

**Start** by button, the fields “Client”, “What for” and “Amount” (**Money**).

## 3. Issue an invoice

The step **Service request**:

- **Where to send the request?** `POST`, the address from the service’s description.
- **Which headers to add?** Usually `Authorization` with the value `Bearer {Secret}`.
- **What to send?** For example:

```
{"amount": {Amount}, "order": {Request number}, "callback": {Wait for service response: address for the response}}
```

- **What to save from the response?** The invoice number and the payment link.

The address for the response appears in the list of values once you have added step 5. The amount is sent as a plain number: 250 or 99.9. If the service expects cents, put a **Calculation** step with the formula `{Amount} * 100` before the request and send its result.

## 4. Send the link to the client

If the client writes through a connected channel, use **Message to client**. If you only know their email, **Send email**. While there are no channels, a **Notification** to the author of the request is enough: they will forward the link.

## 5. Wait for service response

- **Which response is suitable?** For example, `status` equals `paid`. The request ignores all other responses.
- **Verify the signature?** Turn it on if the service signs its messages: a stranger’s request will not get through.
- **How long to wait?** For example, 3 days.

The step has two branches: the response came and no response.

## 6. Verify

In the first branch put one more **Service request**, a `GET` by invoice number, and save the status and the amount. Then a **Condition**: the status is `paid` and the amount is no less than in the request.

Do not skip this step. A message about a payment cannot be taken at its word: someone else may have learned the address for the response, or the client may have paid less.

## 7. Record the income

In the “yes” branch: a **Transaction**, income, the account and category, the amount from the verified response. In the other branches: a **Notification** to the author of the request and **Finish**.

## Check it

First press **Check** at the bottom of the request step: you see the real answer of the service. Then run one request in the payment service’s test mode. Even if it reports the same payment twice, there will be one transaction.
