# AI in the CRM and outside services

These are two different things. On the [AI agents](agents.md) page a program from outside works in your CRM. Here it is the other way round: the CRM itself turns to an AI or another service when a request reaches the right step.

## The AI step

It reads an email, a photo of an invoice or a PDF and fills in fields: an amount, a date, a name, the subject.

1. **Settings**, **AI in the CRM**. Turn it on and choose **Whose AI**: the service of Anthropic or another address compatible with OpenAI, including a model on your own server.
2. Enter the key, the model and the **Monthly spending limit, dollars**. When the limit is used up, AI steps stop and the rest of the system keeps working.
3. Press **Check**.
4. In the process builder add the **AI** step: what to do, what to give it and which fields it fills in.

AI makes mistakes. So every answer shows how sure it is, and in the step you decide when a person checks it: always, only when in doubt or never. The system will not move money or change permissions on an unchecked answer.

AI is off by default, and no data goes anywhere.

A model on your own network must first be allowed by whoever runs the server: the variable `CRM_INNER_HOSTS`. Internal addresses cannot be opened from the interface, and that is on purpose.

## Service tools

A delivery company, a calendar or a supplier’s warehouse may have its own MCP server. Connect it, and its actions become process steps without programming.

1. **Settings**, **External services**. Enter the address of the MCP server and how the service recognizes your company: by a key or by signing in.
2. Tick **Which tools to allow**. New tools of the service are not turned on by themselves, and a changed one is turned off until you have looked at it.
3. In the process builder add the step **Service tool** and fill in its fields with values from the request.

## An ordinary request

If a service has no MCP, use the step **Service request**: an address, headers, a body and what to take from the response. A response that comes later is caught by the step **Wait for service response**. Both are shown in the recipe [Taking payments](recipes/payment.md).

Keep the keys of services in **Settings**, **Secrets**. A process only shows the name, the server puts in the value.

Requests to the internal network are closed: otherwise a process could look where a person is not allowed.
