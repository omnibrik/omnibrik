# Protecting data

## Sign-in

**Settings**, **Sign in**.

- The second step: an authenticator app, a passkey (Face ID, fingerprint, hardware key), a code by email, Telegram or SMS. Each way is turned on separately, and the second step can be required for each role. Begin with administrators and finance. SMS needs a sending service of your own.
- From where and when people may sign in: only from office networks, only in working hours. These limits do not apply to an administrator, so that a mistake cannot lock everyone out.
- Idle time: how soon the system asks to sign in again.

Passkeys need an address with `https://`.

## Confirm it is you once more

Before something important the system asks you to confirm that it is you if you signed in long ago: usually more than 10 minutes. Important things are permissions and roles, hiring, approving and paying a payroll run, secrets, permanent deletion, replacing the setup from a file. So a stranger at your open computer cannot do anything irreversible. The time is changed in the [Rules](rules.md).

## Hidden fields

- **Secret**: passwords, keys, cards. Stored encrypted; lists, search, reports and exports only show **Filled in**.
- **Hide part of the value**: only a few characters of a phone, an email or a text are visible.
- **Personal data: only visible to roles with this permission**: date of birth, pay rate, documents.

Hidden values can be revealed by a role you have allowed to, and every reveal goes to the log. A number cannot be guessed by trying: a search by a hidden field compares only whole values, and the number of attempts is limited. When a file is imported, the system also says only how many such records exist, not which ones.

Who sees what inside a request is decided in the process itself: [Who sees what in a request](visibility.md).

> Secrets are decrypted with the file `secret.key` in the server’s data folder. Lose it, and nobody can read them again. Copy it together with the database.

Have you connected WhatsApp, Telegram or Instagram [from a regular number or account](messengers.md)? Its sign-in is kept on the same server, separately from the database, and isn’t included in backups. Anyone who gets into the server itself can write to clients on behalf of the company.

## So that nobody walks away with the table

- Give the permission to export to few people.
- In a role, in the **Protection** group, set limits: how many records, cards and hidden values can be opened per hour and per day.
- A watermark shows the employee’s name over table pages. It does not stop a photo of the screen, but you can tell who took it.
- The **Who viewed what** page shows views and unusual activity: an export at night, many records of other people in a row. It tells whether the person opened it themselves or through an AI agent or a program. The log can be downloaded to Excel.
- A person and their keys share one limit: an agent can’t read more than its owner.
- When a file is checked against a hidden field, only the number of matching rows is shown. Whether to show which rows they are is decided in “Rules”, in the data protection group.

## The log

The **Audit log** page: sign-ins, changes, exports, approvals. It cannot be edited or erased through the interface. How long to keep entries is decided on the **Server and storage** page.

## If someone has lost their phone

A backup code from their account lets them in once. No code either? An administrator resets the second step in the employee card, in the sign-in block.

## What the system cannot do

- Hide data from someone who has access to the server itself and its database. Let in only those you trust.
- Take back what has already left by email, Telegram or another program.
