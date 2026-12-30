# Booking an appointment

A client opens a link, picks a specialist and sees only the free times. Two people cannot take the same one. The day before, the system creates a task to call and remind them.

The quick way: import the [ready setup](../../files/en/booking.json) in **Transfer and history**, add your specialists and create a link (step 4).

## 1. The table “Specialists”

Fields: “Name” and “What they do”, both text. Add the specialists.

## 2. The table “Bookings”

| Field | Type |
|---|---|
| Client | Short text |
| Phone | Phone |
| Specialist | Link to the table “Specialists” |
| Time | Booking time |
| Status | List: Expected, Came, Did not come |

Set up the field “Time”:

- **Who or what is being booked**: from the field “Specialist”. Each specialist gets their own queue.
- **Duration, minutes** and **Break after, minutes**.
- **When can people book?** **During the hours below**: days and hours. A lunch break is set with two intervals. The other answer, **While an employee is on shift**, is described [below](booking.md#hours-from-the-shift-schedule).
- **Clients book at least this many hours ahead** and **And no further than this many days**.

Create a **Calendar** view: it is handy for looking at the day.

## 3. The process “Booking an appointment”

1. **Start**: **From a link**.
2. The form: “Your name” (text), “Phone”, “Specialist” (a link to the table “Specialists”) and “Time” (type **Booking time**). For the time answer the question **Where to take free time from**: “Bookings: Time”, and who is being booked: from the field “Specialist”.
3. The step **Table record**: create a record in “Bookings” and copy all four fields into it. Status: “Expected”.
4. The step **Finish** with the outcome “You are booked”.
5. **Publish**.

## 4. The link

In the settings of the **Start** step press **Create link**. Send it to clients, put it on your site or in a social profile. To open the form right on your site, see [Email, Telegram and website](../admin/channels.md).

A client can choose a specialist or **Anyone who is free**.

## 5. The reminder

The second process, “Remind about a booking”:

1. **Start**: **On a date in a record**, table “Bookings”, field “Time”, 1 day before, at 10:00. Condition: status “Expected”.
2. The step **Task** for the role that calls clients: “reminds the client about the booking”. In the form, a list “Is the client coming”.
3. The step **Condition**: if not, the step **Table record** sets the status “Did not come”.

Someone who books after 10 a.m. for the next day gets no reminder. If that happens in your company, set the reminder a few hours before the visit.

Email or Telegram connected? Replace the task with **Send email** or **Message to client**, and nobody has to call.

## Hours from the shift schedule

Do your people work in shifts? Then the hours don’t have to be kept in two places. To the question **When can people book?** answer **While an employee is on shift** and choose **Whose shifts count**:

- the employee from a field. There must be an “Employee” field next to it: the client chooses a person and sees the time of that person’s shifts;
- **A role or team**. There are as many places at a time as there are such people on shift.

The published schedule is used. Clients don’t see the draft.

Is it a room or a service bay that people book, not a person? Choose it in **Who or what is being booked** and set the role or the team next to it. There will be no more bookings at a time than people on shift. If one person can handle several, turn on **There can be more bookings at a time than people on shift**.

Was a shift cancelled or given away after someone had booked? The booking and the request stay where they are. The person responsible is notified: whoever the record is assigned to, whoever has an open task, or whoever is responsible for the process. They decide who takes the client.

## 6. Check it

Open the link in two windows and pick the same time. The second person sees that the time has just been taken and is asked to choose another.
