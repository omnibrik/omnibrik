# Employees, teams and roles

## Employees

**Employees**, **Add employee**. You need a name and at least one role; the login is made from the name. Once you choose a team, **Leads this team** appears next to it. The temporary password is shown once.

- **Block sign-in** stops access at once and ends every open session. The person stays in the team: this is for a lost phone or while you are checking something.
- **Offboard** closes the sign-in and hands their work over. What exactly is written below.
- **Reset password** gives a new temporary one. The second sign-in step is reset separately, in the sign-in block of the employee card.

Personal details, pay rate and documents live in the employees table. You add fields to it the same way as to any other table.

## When someone leaves

Press **Offboard**. The window lists in advance what the person was in charge of and where it goes:

| What they had | Where it goes |
|---|---|
| Open tasks | To the substitute. Without one: to free people with the same role, then to the team lead or an administrator |
| Assigned records | Together with the tasks, the rest return to the table |
| Conversations with clients | To the substitute if the Inbox is open to them. Otherwise they become shared, and colleagues are told |
| An unfinished shift | It is closed, and its hours go to the timesheet |
| Future shifts | They stay in the schedule without a person. Put others on them |
| Upcoming bookings and classes | They stay with the person. You see how many before the dismissal, and afterwards those who edit the whole table are told. Change the employee there |
| Processes they were responsible for | They stay without a responsible person. Choose a new one in the process settings |
| The team they managed | It stays without a manager. Administrators get a notification |

The final payment and paperwork are handled by the ready-made dismissal process, if you have installed it. The person’s history and name stay.

You can **Rehire** at any moment. Time off set before they left no longer applies, and the person has to be made the team lead again: someone else may have taken the place.

## Teams and departments

**Teams**, **Create team**. You choose its people in **Team members**: a person belongs to one team and leaves the previous one. Every team has a team lead who gets its approvals and overdue tasks. Until one is appointed, they go to the lead of the department above it, and if there is none, to the administrator. The “Team lead” role alone is not enough for that. To make a department, drag one team onto another: any team that contains others becomes a department. Its lead sees everything below.

Archive a team you no longer need. If it is still chosen in a process, under **Who can be chosen?**, in a bot or in other settings, the window names these places: choose another team there first.

## Roles

A role decides what a person sees and can do. A person may have several roles: if at least one allows something, it is allowed.

Open **Roles** and choose one. Permissions are arranged in groups:

- **Tables**: who sees records (**All**, **Their team’s**, **Own**), who adds, edits, imports and exports. Single fields can be hidden or closed for editing.
- **Processes**: who starts them, who monitors requests, who edits the process itself. Permissions are given for a kind of process and can be changed for a particular one.
- **Menu sections**, **Reports**, **Calculators**: which of them are visible.
- **General permissions**: hire people, manage finance, read the log and so on.
- **If they manage a team**: what a manager knows about their people. For example, whether they see pay rates and can assign bonuses.
- **Protection**: the watermark and viewing limits.

Press **View as this role** to see its menu.

Good to know:

- The server checks permissions on every request. The menu only hides what is not needed.
- You cannot give a permission you do not have. Your own roles and team are changed by an administrator.
- A change takes effect at once, nobody has to sign in again.
- The same permissions are visible from the other side: in a table on the **Access** tab, in a process under **Set up access**.
- The last administrator cannot be dismissed or blocked.
- A role can be deleted once it is not used anywhere. The system names the places: a mailbox, a menu, shifts, the knowledge base.
- What is visible inside a request is decided by the process itself: [Who sees what](visibility.md).

## Time off

People set their own time off and substitute in their account; a manager can do it for them. While someone is away, the substitute gets their new tasks and conversations with clients. No substitute? The conversations become shared, so that a client does not wait in silence.

Need an approval first? Take **Time off request** from the [process catalog](processes.md): once approved, the time off records itself. To cancel it, set the status in the “Time off and absences” table to “Canceled”, the **Time off canceled** process takes it from there.

## The employee’s account

**Settings**, **My account**. Here you decide which tabs and blocks employees see about themselves, which **Profile fields** they change on their own and which only after approval. A role may have differences of its own.

## Working time and shifts

Time tracking is off until you turn it on: **Settings**, **My account**. There you also choose whether to count activity in the CRM or shifts by button. Employees see a notice about it and have to acknowledge it. Many countries require written notice of time tracking, so check in advance.

The schedule is made in the **Shift schedule** section. The rules for swaps, rest and understaffing are on the **Shift types and rules** tab.
