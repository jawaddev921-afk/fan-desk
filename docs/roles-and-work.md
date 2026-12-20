# Roles and work: who does what, who tells whom

Status: design, nothing here is built unless it says "today". Written 2026-12-20 from the owner's description and a read of the code.

## The rule behind it all

1. Every role has **one mission**. If two roles can do the same thing, one of them is the owner of it.
2. Every piece of work has **one place** in the app where it is done.
3. Every handoff between roles has a **sender, a receiver and a visible object** (a notification, a queue item, a log line). Never "someone should look at this".
4. Information moves **up** the hierarchy. Work moves **down** it.

```
Owner
 └─ Supervisor            (Analyst later, under Supervisor, read-only numbers)
     ├─ Account Manager   the creator side: what Jazz knows and sells
     └─ Team Manager      the people side: who answers which chat
         └─ Chatter       the chats
```

Account Manager and Team Manager are peers. They never manage each other.

## The rule that settles who answers a late chat

**Chatters answer chats. Everyone else manages the person below them.**

- A Chatter reads, replies, writes notes and approves Jazz's drafts. Nobody else is given those three permissions.
- A Team Manager sees chats, and manages the chatters: nudge the chatter who holds a late chat, or give it to another chatter.
- A Supervisor sees chats, nudges the Team Manager, and in an emergency takes a chat over (it becomes theirs and the log says who took what from whom).
- The Owner holds everything, so a one-person workspace works.
- News goes up the ladder (chatter, Team Manager, Supervisor, Owner). Work goes down it, one rung at a time.

## Who owns which object

| Object | Owner role | Others |
|---|---|---|
| A chat (reply, approve, note) | Chatter, assigned by the Team Manager | Supervisor and Owner may open any chat |
| Assignment of chats, groups, weights | Team Manager | |
| Members, roles, invites | Team Manager (members), Owner (roles) | |
| Creator information: Bio, Train answers | Account Manager | Chatters may read |
| Jazz settings, targeting, on/off | Account Manager | Owner |
| Flows, scripts, bump messages | Account Manager | |
| Products (the PPV sets Jazz sells), vault choice | Account Manager | |
| Fan lists (copy, build, keep up to date) | Account Manager | Team Manager assigns a list to a group |
| Message library | Account Manager edits | Chatters only use it |
| Fan notes and preferences | Chatter writes | Account Manager reads and acts on them |
| OFMAPI connection, AI key, billing | Owner | |
| Activity log, live monitoring | Supervisor | Owner sees the important part |

## Role by role

### Chatter: answer the right chats, write down what you learn
- **Daily loop:** open my queue, take the hottest chat first (tip, PPV, fan waiting), read Jazz's draft, edit or approve, add a note when the fan says something worth keeping, hand the chat on when it is not mine.
- **Decides:** the wording of one reply. Nothing about prices, scripts or Jazz.
- **Receives:** chats from the Team Manager (assignment) and from Jazz (escalation, with the reason).
- **Hands on:** a note or a question to the Account Manager; a chat back to Jazz or to another chatter.
- **Told about:** only chats assigned to me: new message, a tip or PPV, a chat handed to me.
- **Measured on:** replies sent, time to first reply, chats waiting.

### Account Manager: make Jazz know and sell the right things
- **Daily loop:** read what chatters noted and what Jazz could not answer; fill the Bio and Train answers; keep products (PPV sets), scripts, flows, bumps, fan lists and the message library right; check which bumps get replies; check why chats escalate and fix the cause.
- **Decides:** what Jazz says, sells and for how much; who is in a fan list; which bump runs.
- **Receives:** fan questions Jazz could not answer, chatter notes and preferences, replies held for a price that is not on the menu, drafts a chatter keeps rewriting.
- **Hands on:** teaching to Jazz (every change is logged with the name); a request to the Team Manager when a chatter needs coaching.
- **Told about:** the accounts they hold: a missing-information escalation, a chatter note, a held price, Jazz switched off, session expired, a live update about to end.
- **Measured on:** escalations caused by missing information (should fall), bump reply rate, drafts accepted unchanged.

### Team Manager: every chat has a person, nobody is overloaded
- **Daily loop:** check chats nobody owns and chats waiting too long; rebalance by group and weight; approve new members and give them accounts; look at how each chatter is doing and who is idle.
- **Decides:** who answers what, how many chats each person holds, who joins.
- **Receives:** requests from the Account Manager about coaching; members asking to join.
- **Hands on:** chats to chatters; problems with a person to the Supervisor.
- **Told about:** a chat in human mode with no owner, a chat waiting longer than the limit, a join request, a member removed (their chats need a new owner), a chatter who is far over or under the load.
- **Measured on:** time to first reply, unowned chats (should be zero), spread of load.

### Supervisor: see everything, catch what slipped
- **Daily loop:** watch the live feed; every escalation and every action is there with a name; look at chats that waited or were answered badly; step in when an alert reaches them.
- **Decides:** whether a problem is a people problem (Team Manager) or a Jazz problem (Account Manager) and sends it there.
- **Told about:** everything that the two managers get, plus every action in the log. The last rung of the escalation ladder.
- **Measured on:** open escalations, oldest waiting, how fast alerts are handled.

### Owner: only what is big
- **Told about:** a session expired, sends failing, a member or role removed, a flow or script deleted, Jazz settings changed, a big spender, anything that sat unhandled through the whole ladder.
- **Decides:** roles, billing, connection, who is Supervisor.
- **Reads:** the Supervisor's summary, not the feed.

### Analyst (later, not now)
Read-only numbers: reply rates, bump results, per-chatter performance. No chat notifications.

## The escalation ladder (nothing waits without an owner)

A chat that needs a person goes: **assigned chatter** → (after N minutes with no reply) **Team Manager** → (after 2N) **Supervisor** → (after 4N) **Owner**. Each step is a notification with the chat link and how long it has waited. A chat in human mode with **no** chatter goes straight to the Team Manager. Missing-information escalations go to the **Account Manager** in parallel, because the chat is answered by a person but the cause is a gap in Jazz.

N is a setting with a sensible default (suggest 10 minutes), owned by the Team Manager.

## Handoffs that must exist as an object

| From | To | The object |
|---|---|---|
| Jazz | Chatter | escalation with reason, in the chat and the bell |
| Jazz | Account Manager | "fan asked something not in the Bio" item, with the chat link |
| Chatter | Account Manager | fan note or preference, tagged so it can be picked up |
| Account Manager | Jazz | the change itself, logged as "taught Jazz" with name, account, what |
| Team Manager | Chatter | assignment (who assigned, when: stored today) |
| Anyone | Supervisor | the activity log |

## What the app does today (read from the code)

- Every member gets the **same top bar** (Inbox, Creator, Communications, Jazz, Team, Connection), hidden by permission, and lands on the Inbox. There is **no home screen per role** and no "my next task".
- Roles are a table of permissions. Nothing says what a role is **for**.
- Escalations show in the bell per account with the reason. No timer, no ladder, no owner.
- The activity log (new) records team changes, escalations and session expiry. It does not yet record who changed flows, scripts, products, Bio or the library.
- Fan notes exist. They are not a handoff: nobody is told.
- Message library: create, edit and delete all need only `library.use`, which chatters hold. A chatter can change the shared library.
- Assignment, groups and weights exist. Whether a removed member's chats get a new owner was not checked.

## Build order

1. Role-based notifications by the hierarchy above (replaces the level dropdown). Events: chatter note, "Jazz could not answer", "taught Jazz".
2. Library split: `library.use` (use) and `library.manage` (edit).
3. Team Manager: unowned chat, chat waiting too long, and the escalation ladder with timers.
4. Account Manager: escalation reasons summary, drafts chatters rewrite.
5. A home screen per role ("my queue", "my alerts", the three numbers that role is measured on) and a first-login checklist per role.
6. Analyst, when asked.

## Open questions

- Is "PPV set" a product (one price, some media) or a bundle of several items sent together? Bundles may need more than products.
- How long should a chat wait before the ladder moves up (default 10 minutes)?
- Does the Team Manager see chats of every account, or only the accounts they were given?
