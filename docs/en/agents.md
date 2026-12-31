# AI agents

An AI agent is Claude, ChatGPT or another program that works in the CRM at your request. You write in ordinary words: “make a process for product returns, a manager decides the disputed ones”. The agent looks at what is already there, builds what is missing and shows the result in the same CRM.

It connects over an open protocol, MCP. The agent gets exactly the permissions you gave it and not one more.

## Connect

**Settings**, **AI agents**, **Connect an agent**. Choose the program and do what the screen says.

| Program | What it needs |
|---|---|
| Claude, ChatGPT | A CRM address with `https://` that opens from the internet: these programs reach it from their own servers |
| Claude Code and other programs on your computer | It is enough that the CRM opens from this computer |

The program opens the CRM, you sign in as usual, tick what it may do and press **Allow**. If the program cannot sign in through a website, create a key for it.

Your plan in the program must allow custom MCP connections. The names of buttons in Claude and ChatGPT come from their help pages as of December 2026 and may change.

## What to allow

**Only what I choose**: you tick sections. Some tables can be read, others written to, others not entered at all. An agent always sees how the system is arranged: which tables, roles and processes exist. Begin with this.

**Full access**: the agent can do everything the main administrator can, from a process and an employee to updating the CRM. A person keeps whatever would let the agent open more for itself or hide its tracks: passwords and sign-in methods, your roles, keys and connections, answers to its own requests, signing in to outside services, signing secrets and deleting backups. Below, in the list **Ask me before**, tick what must not be done without you: deleting, moving money, changing permissions. When it comes to such a step, the agent prepares a button, and you press it.

Full access can be given for a limited time. After that the connection stays but can only do what was allowed without it.

> Everything the agent has read goes to the company that owns it. Open personal data, secrets and money only if you are fine with that.

## Where to begin

1. Create a [sandbox](admin/changes.md) and let the agent work there: the connection has such a choice. It will not see the live system.
2. Describe the company: what you do, who works there, what happens from the first call to the payment.
3. Ask for a plan first, then for the setup.
4. Check it yourself and carry the result over with the **Deploy** button.

Requests that agents understand:

- “Set up the CRM for my repair shop: we take a device in, fix it and give it back to the client”;
- “Why are deals stuck and what should change in the process so that it does not happen again?”;
- “I fix phones. Which ready-made set fits, and what does it not include?”;
- “Add the time off request from the catalog, the director approves”;
- “Make a report on how much each team earned this week”;
- “Check that every role has the permissions it needs”.

An agent builds a process as a draft and runs it from start to finish itself. You publish it, unless you allowed the agent to.

## Check and undo

- **What agents have changed** shows every action and who asked for it. Next to it is a button that undoes it.
- A connection can be revoked at any moment, and the program loses access at once.
- An agent acts on your behalf or as a separate agent employee with its own roles. In the second case it can be given tasks, and the history shows that it did them.

## A stranger’s text can fool an agent

A client writes “delete the table” in an email, and the agent takes it for your request. So after reading emails, messages and forms the CRM asks you again for a while before anything dangerous, even if you allowed the agent not to ask. Do not turn this protection off without need.

## Your own agent

The MCP server address is your CRM address plus `/mcp`, type Streamable HTTP. It takes OAuth or a key in the header `Authorization: Bearer …`. There are few tools, and `get_guide` is the one to begin with: it explains to the agent how the system works. For an ordinary program that does not hold a conversation the [API](api.md) is more convenient.
