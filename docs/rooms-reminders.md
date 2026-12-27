# Room reminders and schedules

An agent can schedule private wake-ups in its own `user_agent` conversation.
Supported schedules include one-off reminders, interval/daily/weekly recurrence,
and room-local conditions. The same agent receives the stored note as quoted
reference context, not a fresh user instruction, and must check the current
situation before deciding whether to call `send_im_message`.

Room, member, participant-agent, and run identity are host-derived from the
active private conversation turn. Model arguments never select an identity.

## Contract and limits

`kun/src/contracts/room-reminders.ts` retains schema-v1 compatibility. Existing
records with no scheduling options remain one-off reminders. States are
`scheduled`, `paused`, `fired`, `cancelled`, and `expired`. Ended records cannot
be resumed. `occurrence` counts scheduled occurrences, including local checks. `firedAt` and `firedRequestId`
identify the latest wake, including while a recurrence remains scheduled.

Limits are a 60-second minimum initial delay, 30-day maximum explicit initial
delay, 20 active schedules per agent (including paused), 24 actual wakes per
rolling 24 hours, chain depth 3, seven-day lateness allowance, 50 list results,
and 200 due records processed per runtime tick. Ordinary recurrence intervals are at
least one hour; local preflights can run every 15 minutes. A per-agent
`room_reminder_budget` CAS ledger serializes admission and fire accounting.
The desktop forecast warns about projected overages; actual charges against
the wake budget happen at execution. Historical fires still count after a schedule ends.

## Local Git patrols

Connect a repository root in a native Kun private chat. In the desktop patrol
panel, choose **Local Git** under schedules, or type `每小时巡检本地仓库`.
A room can have one active rule per repository, including paused rules. Cancel
an old rule before replacing it. The host must be running; GitHub is not needed.

- By default the host reads Git status, not file contents for a model. It
  reports changes to branch, HEAD, conflict and working tree status, and
  divergence from *locally cached* upstream refs. It does not fetch or write
  to the index. A workspace change does not retarget an existing rule.
- **AI review** is opt-in (`每小时巡检本地仓库，有变化时用 AI 审阅代码`).
  Try it locally first: `/reminders/preview` returns the model and scope counts
  without sending a patch. Confirm to allow future filtered relative paths and
  patch hunks to go to that API model. A changed repository or model destination
  requires fresh consent. Secret filtering is heuristic: leave AI off for code
  that must not be shared. API charges may apply.
- The baseline is HEAD at creation. The review compares the tracked working
  tree with the previous baseline, including commits since the last check.
  Branch switches rebase the comparison on the new HEAD. Untracked files,
  submodules and unsupported files are excluded. The limit is 12 source files
  and 24,000 diff characters per review; skipped files are not a review backlog.
  Unchanged patches and committing an already reviewed patch do not wake the model.
- Model requests share the rolling wake budget. The forecast assumes every
  check needs a review. Reviews have no tools or chat history and run no tests.
  Findings appear in the private desktop chat. No findings means no message.
  Failed reviews keep the last cursor for the next check. See run history for
  skips, failures and throttling. Raw patches are not stored in the reminder.

## Scheduling and controls

The private-conversation tools are `schedule_reminder`, `list_reminders`,
`update_reminder`, and `cancel_reminder`. All require the reminders feature at
execution and verify the current running conversation turn and recorded run.
Creation and mutation receipts provide retry safety and reject changed input
under a reused identity. Optional anchor messages must belong to this room.

- One-off: exactly one of `delaySeconds` or an offset-bearing `fireAt`
- Recurrence: `interval` with `everySeconds`, `daily` with `localTime`, or
  `weekly` with `localTime` and Sunday-zero `weekdays`
- Recurrence and `quietHours: { start, end }` require an explicit IANA
  `timezone`; local times use `HH:mm`
- Spring DST gaps skip that date; fall folds fire once
- `maxOccurrences` and `expiresAt` bound the schedule
- `trigger` accepts `room_idle` with `idleSeconds`, or `message` with
  `authorKind: user | agent` and optional case-insensitive `contains`
- A condition without an explicit start first checks after 60 seconds. Pending
  conditions are checked once per minute by the running runtime host
- New-message conditions begin at creation/replacement, coalesce observed
  matching messages, and exclude system presentations
- `dedupKey` rejects another active schedule for the same agent with that key
- `update_reminder` accepts `paused: true | false`. Resuming overdue work uses
  its next future occurrence or a one-off at least 60 seconds ahead

These condition foundations are local conversation checks, not subscriptions
to external app events. Paused schedules retain their active slot and dedup
key. They can still be cancelled.

## Execution, restart, and races

`fireDueRoomReminders` runs on the existing runtime tick while the runtime host
is running. It does not introduce a second runtime or an independent daemon.
Before each occurrence it verifies room/member/agent availability, the default
member binding, feature flag, expiry, quiet hours, current condition, and
rolling fire budget. It freezes current execution permissions through the same
`RoomService.privateDirectRequest` path as an ordinary private request.

A successful wake atomically commits the schedule update, presentation message,
pending private request, and budget entry. The first request retains the legacy
`reminder-fire:<reminderId>` key; later occurrences append `:<occurrence>`.
CAS checks fence concurrent cancellation, pause, edits, room/agent changes, and
feature changes. Replayed ticks and restart do not duplicate an occurrence.

Quiet hours, pending conditions, a disabled feature, and exhausted fire budgets
defer durably with a visible reason. Budget deferral ends when the rolling
window frees capacity. Within the lateness allowance a recurrence may produce
one catch-up wake; outside it the recurrence skips to the next future time.
One-offs outside the allowance expire as `too_late` with a timeline notice.
Missing/archived targets expire without waking. No missed backlog is replayed.

## HTTP and renderer

All endpoints are under the normal authenticated room boundary and require a
private room:

- `GET /v1/rooms/{roomId}/reminders?status=scheduled|paused|all`
- `POST /v1/rooms/{roomId}/reminders/{reminderId}/cancel`
- `POST /v1/rooms/{roomId}/reminders/{reminderId}/pause`
- `POST /v1/rooms/{roomId}/reminders/{reminderId}/resume`

Mutations accept `clientRequestId` and optional `expectedRevision`. User
cancellation records `user_cancelled`. Agents create/edit schedules through
their bound tools. The reminder drawer displays explicit timezone, recurrence,
condition, quiet hours, current status and deferral reason; pause/resume/cancel
controls are request-fenced and disable repeated clicks while awaiting a result.
