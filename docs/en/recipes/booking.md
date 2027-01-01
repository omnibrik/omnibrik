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

Create a **Calendar** view and answer the question **Opens as**: **Day**. What you can do in it is described [below](booking.md#day-and-week-in-the-calendar).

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

## Day and week in the calendar

A calendar with a date and time has three views: **Month**, **Week** and **Day**. Everyone switches them on their own, and the browser remembers it.

- **Day**: each specialist has a column, even with no bookings. The height of a card shows how long the booking lasts, its colour shows the status. Hours off and the break after a booking are grey, and the red line shows the current time.
- **Week**: seven columns, one per day. At the top you choose whose bookings to show. When there are more bookings at once than fit side by side, click the number, such as “+3”, and that day opens.
- Click an empty spot: a form opens with the time and the specialist already filled in.
- Drag a card to another time, day or specialist. The system won’t give away time that is taken. Made a mistake? Click **Undo**.
- On a phone there is a list of the day instead of the grid, and finished bookings are folded. Choose a specialist, and their free time appears between the bookings.

**Taken** on the grid means the specialist is busy at that time, but what with is not open to you: someone else’s booking, a booking in another table or a request that is not finished yet. The calendar gives neither the name nor the number of such bookings.

The hours follow the company’s time zone, even if you look from another city. The open day is in the page address: you can send the link to a colleague, and “Back” returns to the same day.

Would you like an empty spot to open a process, such as “Book a client”, and not a record? Build a [section](../admin/menu.md#a-calendar-in-a-section) with this calendar and choose the process in it. After the start the calendar stays on the same day, and the request opens from the message at the bottom.

A field closed to a role is not shown in the calendar. If the service is closed, all bookings have the usual length.

## Hours from the shift schedule

Do your people work in shifts? Then the hours don’t have to be kept in two places. To the question **When can people book?** answer **While an employee is on shift** and choose **Whose shifts count**:

- the employee from a field. There must be an “Employee” field next to it: the client chooses a person and sees the time of that person’s shifts;
- **A role or team**. There are as many places at a time as there are such people on shift.

The published schedule is used. Clients don’t see the draft.

Anyone who can open the calendar also sees the hours when a person can be booked today and later. When that person worked before is seen only by those who can see their schedule.

Is it a room or a service bay that people book, not a person? Choose it in **Who or what is being booked** and set the role or the team next to it. There will be no more bookings at a time than people on shift. If one person can handle several, turn on **There can be more bookings at a time than people on shift**.

Was a shift cancelled or given away after someone had booked? The booking and the request stay where they are. The person responsible is notified: whoever the record is assigned to, whoever has an open task, or whoever is responsible for the process. They decide who takes the client.

## Services of different length

A haircut takes half an hour, colouring takes two hours. The duration can come from the service itself.

1. Create a table “Services”: a name, a number field “Minutes”, a price. If your specialists don’t all do everything, add a field with those who do it: “Employee” or a link to the table “Specialists”.
2. In the table “Bookings” add the field “Service”, a link to this table.
3. In the settings of the field “Time” answer the question **How long does a booking last?**: **As long as the chosen service says**. Choose **Where the service is chosen** and **Where the service keeps its minutes**.
4. To the question **Who does it?** answer **Whoever is named in the chosen service**, and clients will be offered only the right specialists.
5. In the process let the step **Table record** pass the service to “Bookings” too, together with the specialist and the time. If you forget, the time taken stays the same as the client saw, but the record won’t show what they are booked for. The check before publishing reminds you about it.

How it is counted:

- Several services chosen: their minutes add up. They are done by someone who can do each of them.
- A service has no minutes, or the number makes no sense: the usual duration is used, the one in **If the service has no minutes**.
- A service has zero minutes: it adds no time. This is how you enter a discount or gift wrapping. If nothing else is chosen, the usual duration is used.
- Nobody is named in a service: anyone will do.
- **Offer a time every, minutes**: how often bookings start. For services of different length 15 or 30 is handy.
- You changed the minutes of a service: future bookings become longer or shorter. If someone else is already booked right after, the booking keeps its length and nobody is moved.
- You changed the rules of the field “Time” itself, for example turned on the duration from the service for the first time: existing bookings don’t lose their time. Those that no longer have enough room keep their length, and the system tells you how many there are.
- One booking holds one specialist and one time. Two rooms at once? Make two bookings.
- You merged two cards of one service, specialist or room: their bookings move to the main one. If both are booked for the same time, the system first asks you to move one of those bookings.

## A catalogue of services in a form from a link

A person without a CRM account doesn’t see your tables. To let them choose the service themselves, allow it in the field.

1. In the process form add the field “Service”, a link to the table “Services”.
2. To the question **Which records can be chosen?** answer **Only matching ones**: for example, “In the catalogue” equals “Yes”.
3. Turn on **Show records to people without a CRM account** and choose **What is shown next to the name**: price, minutes.
4. You can also turn on **Several can be chosen**. A field people book doesn’t have this option: one booking holds one thing.

A condition can’t compare a personal or hidden field with what the visitor typed: by changing the answer they would find it out from the list. The system won’t publish such a form, and if the field was made personal later, it closes the list.

Only the names and the chosen fields of matching records go outside. Personal and hidden fields, files, employees and links can’t be chosen. A record that isn’t in the list won’t be accepted. Up to 50 records are shown at a time, search finds the rest. Such a form can be published by someone who sees the whole table themselves.

The same works in a form on your site, in the client account and in a task for a person without a CRM account.

## Booking for several days

A flat, a room, a car, a bicycle: people take days, not hours. There is a field type for this, **Booking by days**.

1. The table “Flats”: a name, a price, the terms.
2. The table “Stays”: the guest (text), “Flat” (a link to the table), “Check-in” (type **Booking by days**).
3. In the settings of “Check-in” choose **Booked until**: the field “Check-out” of the type “Date”. If you don’t have it yet, the system will add it. To the question **What is being booked** answer: from the field “Flat”.
4. **The last day of a booking**: **Free for the next one** suits a flat, a check-out and a new check-in can fall on the same day. **Also taken** suits rental, where a booking can last one day.
5. Set the shortest and the longest booking and how many days ahead a client can still cancel it.

In the card, in a table cell and in the form from a link you get a calendar instead of two dates: taken days are crossed out. Two bookings of one place never overlap, even if two people send the form in the same second. A request is cancelled or a record deleted: the days are free again. In a **Calendar** view a booking stands on all its days and can be dragged as a whole.

To see what is free as well, switch the calendar to **Booking grid**: flats as rows, days as columns, bookings as bars. It shows two weeks or thirty days.

- Click an empty cell: a form opens with the flat and the days already filled in.
- Drag a bar to other days or to another flat. Pull its right edge to change the last day.
- On a check-out day the cell is split in two: some leave, others arrive. To the left of a check-in the night before is free: click there, and the booking starts the day before.
- **Taken** with no name: these days are held by a booking you can’t see or by an unfinished request.

In the process form add the same three fields, and to the question **Where to take free days from** answer “Stays: Check-in”: then bookings from the site and by phone won’t overlap. The step **Table record** must pass the check-in, the check-out and the flat.

One booking holds one place. A guest takes two flats: make two bookings. Through the API move both days in one request: a check-in without a check-out won’t be accepted.

## 6. Check it

Open the link in two windows and pick the same time. The second person sees that the time has just been taken and is asked to choose another.
