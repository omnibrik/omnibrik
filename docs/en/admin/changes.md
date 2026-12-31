# Transfer, history and sandbox

## History and undo

**Settings**, **Transfer and history**, the **History** tab. Every change to roles, tables, processes and other settings is here: who made it and what changed. **Undo changes** reverts one change, while records, requests and people stay as they are.

If changing a field type erased some values, undoing brings them back too.

## Transfer a setup

The **Transfer** tab exports how the system is arranged to a file: roles, tables, processes, menus, reports. Employees, records, transactions, passwords and keys are not in it.

**Import setup** takes such a file from this or another CRM. First you see what will change, and only then decide whether to apply it. Either everything is applied or nothing.

The setup file is readable: you can keep it, compare it and edit it. AI agents work with it too.

## Templates

The **Templates** tab: a catalog of ready solutions and your own templates. Ready ones are grouped and can be searched with ordinary words. Before you install, the card shows what will appear, what is not there and what to connect later.

A template adds to the system and deletes nothing. It recognizes your tables, roles and fields: if “Clients” already exists, a new template uses it and only adds the missing fields. A role that does not need contacts, such as “Warehouse”, does not see phones, emails or fields the template knows nothing about in your table. Installing the same template again is safe: what you renamed or removed does not come back.

Some templates bring the first records, such as services with their length. Before you install, you see the list and the switch **Add samples, you can edit or delete them**. They appear only in tables that have no records yet. Undoing the installation removes them too, except those you have edited or already use.

Need one process instead of a whole template? Take it [from the process catalog](processes.md).

## Sandbox

**Settings**, **Sandbox**. This is a separate system with your setup where you can change anything. Nothing leaves it: emails, requests and messages go to the list **What would have been sent**.

1. **Create a copy**. Choose made-up records or real ones without personal data.
2. Change a process, a role or a table.
3. **Check**: sign in as any role, move the clock forward so that deadlines and schedules fire.
4. **Deploy**: tick what to carry over to the live system. If the same place has changed there in the meantime, the system asks which version to keep.

A **Sandbox** strip stands above every page of the copy, so it is hard to mistake it for the live system.
