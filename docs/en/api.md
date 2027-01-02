# API and webhooks

Through the API your website or program works with the CRM: adds a client, starts a request, fetches a report. Webhooks go the other way: the CRM tells your program about a new event.

All of this is set up in **Settings**, **API and webhooks**.

## A key

The **Keys** tab, **Create key**. Choose on whose behalf it works and what it can do: permissions are given for single tables and processes. The key is shown once, so copy it right away. Keep it on a server, not in the code of a web page, where any visitor can see it.

A key gets nothing beyond the permissions of the person it works for.

## The first request

Every operation is a `POST` to `/api/v1/<operation>` with a JSON body. Check the key:

```sh
curl -X POST https://crm.example.com/api/v1/me.get \
  -H "Authorization: Bearer $CRM_KEY" \
  -H "Content-Type: application/json" -d '{}'
```

The answer says on whose behalf the key works and what is open to it. The same calls in JavaScript:

```js
const crm = async (operation, input, headers = {}) => {
  const r = await fetch(`https://crm.example.com/api/v1/${operation}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.CRM_KEY}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });
  const answer = await r.json();
  if (!r.ok) throw new Error(answer.error.message);
  return answer;
};

// Add a record to the table “Recipients”
await crm('rows.create', {
  base: 'Recipients',
  items: [{ fields: { Name: 'Nina', Email: 'nina@example.com', 'Agreed to receive letters': true } }],
}, { 'Idempotency-Key': 'form-1042' });

// Find records
const { items } = await crm('rows.find', {
  base: 'Recipients',
  filter: [{ field: 'Agreed to receive letters', op: 'eq', value: true }],
  limit: 50,
});

// Start a request
await crm('requests.start', {
  process: 'Taking payments',
  fields: { Client: 'Anna', 'What for': 'Order 7', Amount: 99.5 },
});
```

Tables, processes and fields can be called by the names you see on the screen or by id. A name is convenient, an id is reliable: nobody can rename it.

## Rules

- The list of operations with fields and examples is on the operations tab of the same page. You can try an operation there with your own key. For programs there is an OpenAPI 3.1 description: `/api/v1/openapi.json`.
- The header `Dry-Run: true` does everything and writes nothing: a handy way to try things out. The answer looks like the real one.
- If the connection broke, repeat the request with the same `Idempotency-Key`: no second record will appear, you get the earlier answer. A key is remembered for a day.
- One request can write up to 200 records. Either all of them are written or none.
- To take a whole base while people work in it, read by number: `"sort": [{ "field": "@no" }]`, and for the next page `"filter": [{ "field": "@no", "op": "gt", "value": 200 }]`, where 200 is the last number you got. With `offset` records shift when others add and delete theirs: one comes twice, another never comes.
- Dates a few days ahead: `"filter": [{ "field": "Pay by", "op": "soon", "value": 7 }]`. That’s today and the seven days after it by the company’s clock.
- The usual limit is 100 requests a minute per key. After that comes a 429 and the header `Retry-After`: how many seconds to wait.
- The view limit of the role applies to the key too, and a dry run uses it up as well. If a list is cut short, the `limit` field says when to continue. When there is nothing left to show, you get a 429 with the code `limit`.
- To attach a file, first call `POST /api/v1/files`, then pass the file id in a record field.

An error always looks the same:

```json
{ "error": { "code": "bad", "message": "Check the values: “Email”: This doesn’t look like an email address", "fields": { "Email": "This doesn’t look like an email address" } } }
```

If a name fits several objects, `options` lists the variants.

## Webhooks

The **Webhooks** tab, **Add webhook**. Enter the address of your program, choose events and tables. You can add a condition: only tell about records with an amount over a thousand.

Events: a record created, changed or deleted; a request started, finished or stuck; a task created or done; a message from a client; an employee hired or dismissed.

Messages from a number that is not open to everyone go only to webhooks set up by an administrator or by someone who can use that number.

By default only the kind of event and an id arrive, and your program asks for the details through the API with its own key. This way nothing extra leaves the system, even if the address is wrong.

```json
{ "type": "row.created", "timestamp": "2026-12-29T14:00:02.796Z", "data": { "id": "…", "base": "…", "url": "…", "by": "…" } }
```

Every event is signed according to [Standard Webhooks](https://www.standardwebhooks.com). Check the signature, otherwise anyone can send you an event:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

/** raw: the request body as a string, exactly as it came. secret: from the webhook window, starts with whsec_ */
export function genuine(headers, raw, secret) {
  const id = headers['webhook-id'], at = headers['webhook-timestamp'];
  // Older than five minutes: someone is replaying a captured request
  if (Math.abs(Date.now() / 1000 - Number(at)) > 300) return false;
  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const mine = createHmac('sha256', key).update(`${id}.${at}.${raw}`).digest();
  return String(headers['webhook-signature']).split(' ').some((s) => {
    const theirs = Buffer.from(s.replace('v1,', ''), 'base64');
    return theirs.length === mine.length && timingSafeEqual(theirs, mine);
  });
}
```

- Answer with a code 200–299 quickly and do the work afterwards.
- If the program did not answer, the CRM repeats the delivery for about a day, less and less often. So one event may come twice: remember `webhook-id`.
- The order is not promised: events are sent at the same time, and one that failed arrives later than the next ones. `timestamp` tells which happened first.
- The delivery log and the **Retry** button are on the same page. Was your program down for a long time? One button above the log sends everything that has not arrived.

## Receive messages from another service

An online shop, a form on your website, a payment system, a delivery company: almost every service can send a webhook, that is, write to your address when something happens. The CRM accepts such messages with a process that starts **From another service**. No programming is needed: the CRM shows what arrived, and you choose with the mouse what goes into which field. The recipe [Orders from an online shop](recipes/orders.md) goes through it step by step, and all the questions of the start are described in [From another service](admin/steps.md#from-another-service).

The address of a process looks like this: `https://your-crm/api/hook/…`. The last part is random, it tells the CRM which process the message is for.

| What | How |
|---|---|
| Method | `POST`. The CRM answers `GET` and `HEAD` when **Reply to the check** is on or while it waits for a sample message |
| Body | `application/json`, `application/x-www-form-urlencoded`, `multipart/form-data` without files: files are skipped |
| Size | Up to 4 MB |
| How often | Up to 120 messages a minute per process address, then the answer is 429 |

If you write your own program and don’t want to map anything, send simple JSON. Its keys are the names of the form fields:

```
POST /api/hook/…
{ "Name": "Anna", "Phone": "+1 202 555 0123" }
```

This is how any process works while nobody has chosen what goes where.

What the CRM answers:

| Code | What it means |
|---|---|
| 200 | The message was read. A message skipped by a condition and a repeat get 200 too, so that the service doesn’t send them again |
| 400 | The message doesn’t fit: it is written with an error or a required field is empty. The reason is in the answer and in the log |
| 401 | The signature or the secret word doesn’t match |
| 404 | There is no such address: the link was replaced or the process was unpublished |
| 413 | The message is too big |
| 429 | Too often |

Paths to values, if you set things up with a file or through an AI agent:

| Path | What it is |
|---|---|
| `customer.phone` | A value in a nested object |
| `items.0.name` | The name of the first item |
| `items.*.name` | The names of all items |
| `orders.*.items` in “A separate request for each item” | All items of all orders. The path `orders.*.number` then takes the number of the order the item is in |
| `answers.[name=email].value` | The answer to the question with this name, wherever it stands |
| `@headers.x-topic` | A request header |
| `@query.source` | A value from the address after “?” |
| `@body` | The whole message |

A dot inside a key is written with a backslash: `user\.name`.

## A promise

Operations under `/api/v1` are not renamed, and their fields do not change their meaning. New optional fields may appear, so do not break on unknown ones.
