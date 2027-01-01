# Processes

A **Process** is the order of work drawn as a diagram. Each run of it is a **Request**: it goes through the steps from top to bottom, and the system hands out tasks, watches deadlines and writes the history.

![The builder: steps on the left, the diagram in the middle, settings of the selected step on the right](../../img/en-builder.png)

## Take a ready one

The quickest way: **Processes**, **Create process**, **From the catalog**. It holds common processes: payment approval, time off request, business trip, hiring, supplier invoice, contract, daily checklist, refund, client question, and everything from the business templates.

1. Find a process with a word, such as “vacation”, or open a group. The card says what starts it and what happens step by step.
2. Check what to use from your system: which table is your clients, which role approves, where the money is recorded. Similar things are already filled in. When it is not certain, the catalog names a similar table and you decide. Nothing fits? Choose “Create” or **Leave empty**. You also see what in your table will get in the way: a required field the process does not fill in, or a field without duplicates.
3. Enter your own numbers if the catalog asks for them: from what amount approval is needed, how many days ahead to remind, what time to send the summary. The usual answer is already there.
4. If the process starts with a button, tick under **Who starts it** the roles that need it. Time off, business trips and expense claims are offered to everyone right away.
5. Press **Create draft**. Only what you chose appears, all at once. You can undo it in the [history](changes.md).
6. The catalog lists what is left to do: assign people to the new roles, add the services the client chooses from, publish the process this one starts.

The draft does nothing. Adjust it, then press **Check**: the button leads to the places left empty. Then **Publish**.

The catalog creates no more roles, tables and categories than you are allowed to create by hand. A new role gets permissions for this process and its tables right away. If you take a role that already works and would not see this process, there is a checkbox under it: “Open this process to the role”. Tables closed to it are opened by a second checkbox, which is off until you tick it. You may not change role permissions? The catalog says who can.

You already have this process, even as a draft? The catalog says so and opens it, so you don’t end up with two.

## Build a process

1. **Processes**, **Create process**, **Build it myself**. Write a name and choose a type: a group of similar processes. No such type yet? Choose **New type…** and name it right there. You can **Start from scratch** or **Copy another process**.
2. Click **Start** and answer the questions on the right: when to launch, what to fill in, how to name requests.
3. Add steps: press “+” on a line or a step in the list on the left. Every step asks who does it, what to do and how much time it takes.
4. Press **Check**. Each issue leads to the step that needs fixing. A process with errors cannot be published.
5. Press **Dry run** and go through the process as each role. Real data does not change and nothing leaves the system. Pick a table record in the form, and its fields are filled in for you: price, status, phone number. The dry run asks you to type what is hidden or not open to you.
6. Press **Publish**.

The **As text** button shows the diagram as a list of sentences. Read it aloud: if it sounds odd, the process is probably built wrong.

Edits save themselves. Undo the last one with `Ctrl Z`.

The builder also opens on a phone: move the diagram with one finger, zoom with two, the actions are at the bottom. It is fine for correcting a step, but a whole process is easier to build on a computer.

## Who does it

A particular person, a role, the author of the request, the team lead or the employee named in a record field. A task given to a role goes to whoever takes it first. It can even be someone without a CRM account: a customer gets a link to the form of their step and sees nothing else.

If there is nobody, the task goes to the substitute, then to the manager, then to an administrator. A request never hangs unnoticed.

### The lead of the right team

**Whoever leads the team** usually means the lead of the team the request comes from. Don’t confuse it with the “Team lead” role: many people can have the role, but a team has one lead. Is HR processing the dismissal of someone from another team? Under “Which team’s” choose **The team from a field** and a field with a team or an employee: the task goes to the person who manages them. The ready-made processes “Hiring” and “Offboarding” work this way.

### Whoever did a step

The repair is finished by the person who inspected it. To do that, choose **Whoever did a step…** in “Who does it?” and then the step itself.

- Did the request return, so the step was done again? The person who did it last counts.
- Did several people decide in an “Approval”? It is the one who voted last.
- Can the step be skipped, for example because it is in another branch? The builder asks who gets the work then. If you leave it open, the company rule decides, and a payment to an employee stops with a clear reason.
- Has the person left or gone on vacation? The usual replacement rules apply.
- Was the step done by someone with a link? Such a step has no employee, and it can’t be chosen.

## Only what fits

A form doesn’t have to offer everything. [Table fields](tables.md#what-can-be-chosen-and-what-is-filled-in-from-the-start) have the same questions.

- For a “Link to table” field, answer **Which records can be chosen?**: for example, bicycles whose “Status” equals “Available”. The right side of the condition can also be a value from the request: the city of the chosen client.
- Records can also be opened to a person without a CRM account, for example a list of services: turn on **Show records to people without a CRM account**. You decide what exactly they see, see the [recipe](../recipes/booking.md#a-catalogue-of-services-in-a-form-from-a-link).
- An “Employee” field has the question **Who can be chosen?**
- For an agreement, turn on **Only “Yes” is accepted: for example, agreement to terms**.

Did two people choose the last available bicycle at the same moment? Make **Table record** the first step and let it change the status to “Rented out”. The system holds the chosen record until this step ends: the first person gets the bicycle, and the second sees “This record has just been taken” and chooses another one. No request is created for them.

## What starts on its own

In the list of processes, those started with a button or a link are at the top. The others wait for their day or for a new record in a table, there is nothing to press: they are gathered below, in the line **Start on their own**. A template card sorts its processes the same way before you install it.

## Versions

A process has a draft and a live version. Requests already started finish on the version they began with, new ones follow the new one. You can go back to a past version: the clock icon, **Versions**.

## Access

Processes are grouped by kind. Permissions on a kind apply to all of its processes and can be changed for a single one: **Set up access**.

- **Start**: who can begin a request.
- **Monitor**: who sees other people’s requests, their team’s or all.
- **Edit**: who changes the process itself.

Publishing never extends the author’s own permissions. If a process writes to a table or records money, the author must have that permission.

A particular person is responsible for each process, by default whoever created it. They see all its requests and get warnings about failures.

## Who sees what

A process may ask for a password, bank details or something personal. Every form field has a question, **Visible to**, and the **Who sees what** tab shows all fields and all participants at once. In detail: [Who sees what in a request](visibility.md).

## Watch the work

The **Monitoring** tab shows on the diagram how many requests are on each step, who has them and where they are late. For all processes at once see [Oversight](oversight.md).

If an automatic step fails, only that request stops. Its page explains why and has a **Retry step** button.

## Training

In the settings of a process or a step you can tick **Show training**: text, a picture, a video, a knowledge base article or a self-check list. The instructions open right in the task. You can make them required before the first one.

## Tips

- Begin with three steps and publish. You will add the rest when you see how people work.
- Name a step with a verb: “checks the payment”, not “check”.
- Save a repeating part as a custom block and put it into other processes as one step.
- Try a big change in the [sandbox](changes.md).
