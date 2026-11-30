---
title: "Moving beryl's sockets out of one actor"
date: '2026-11-25T18:33:00-08:00'
slug: moving-beryls-sockets-out-of-one-actor
draft: true
tags:
- gleam
- beryl
---

In [beryl][], a crash in Alice's code used to be Bob's problem. Every socket in a beryl instance shared one actor, so
beryl had to catch every panic before it could spread. Giving each socket its own process fixed that, and it took a
rewrite of beryl's runtime. It also cost me some ordering I'd been getting for free.

<!--more-->

> [!NOTE]
> This post assumes you know the basics of OTP, such as processes and supervisors. If you'd like a refresher, Learn You
> Some Erlang's [Errors and Processes][lyse-errors] and [Who Supervises The Supervisors?][lyse-supervisors] cover them
> well.

I'll use the live poll from the [beryl tutorial][tutorial] as an example, since you may have played with it in [an
earlier post][elm]. Alice and Bob both join `poll:demo` and vote. If Alice's message handler panics, Bob shouldn't
notice.

## One actor for everything

After the [Elm Architecture redesign][elm], each beryl instance ran one runtime actor. That actor held Alice's and Bob's
socket models, the state of every channel they'd joined, every reply they were waiting on, and every topic
subscription. Your `init` and `update` callbacks ran inside it.

That meant beryl couldn't let a callback crash. If Alice's message handler panicked, the actor would die and take Bob's
connection with it. So the runtime caught each panic and turned it into the smallest protocol failure it could:

| Panic in | What happened |
|---|---|
| raw `init` | refuse the socket |
| `join` | reject the join |
| a topic message | close that topic |
| `on_info` | close the whole socket |
| a close callback | log it and keep cleaning up |

This works, and OTP has a name for it: [`gen_event`][gen_event], where one manager process hosts several handlers and
drops whichever one fails. Most OTP code uses processes to keep failures apart instead, and so does Phoenix. [Phoenix
Channels][phoenix-channels] starts a process for each client and each topic it joins, and the process boundaries contain
the damage. beryl copied Phoenix's API and wire format, but on the server, it handled failures differently.

The shared actor had two other costs. If Alice's callback was slow, Bob waited along with her. And the panic handling
became part of beryl's correctness, since a bug in the rescue code was a bug for every connection.

## Picking the boundaries

I wrote down four options:

1. Keep the shared actor.
2. One process per socket.
3. One process per socket, plus one per joined topic.
4. A new process for each callback.

I ruled out option 4 first. It would copy state into a short-lived process for every event and wait for the answer,
which drags in timeouts and cancellation, and the runtime would still have to decide whether a late answer counted.

beryl ended up with both 2 and 3, because it has two APIs, and each one puts state in a different place. With [raw
dispatch][dispatch], your state is one model for the whole socket, so each socket gets a process that holds its model
and runs the callbacks that change it. With [channels][channels], each joined topic has its own state and callbacks, so
each joined topic gets its own process too, the way Phoenix does it.

The poll uses channels, so Alice's connection now involves three processes:

- Her **socket actor** owns the protocol: which topics she's joined, the replies she's waiting on, heartbeats, presence,
  and the order of outgoing frames.
- A **topic worker** for `poll:demo` owns her channel state and runs its callbacks: `join`, `on_message`, `on_info`, and
  `on_terminate`.
- A **transport process** owns her WebSocket and writes the frames.

Above them sits the **router**, one actor for the whole beryl instance. It keeps the list of sockets and the topics each
one has joined, and it sends broadcasts out to them.

The poll's vote handler runs in the topic worker. When Alice votes, her worker asks the application's `store` actor to
record the vote, replies to her with the new totals, and broadcasts them to everyone else on the topic.

## What one mailbox gave me for free

With one actor reading one message at a time, every reply, push, and broadcast went out in the order the runtime
produced it, and I never had to think about it. Once the work moved into separate processes, I had to decide which
orderings beryl still promises. It comes down to two rules:

- Within one topic, the order of your actions is the order on the wire. If a handler returns a reply and then a push,
  Alice's browser sees them in that order.
- Between two topics on the same socket, beryl promises no order, because each topic's worker runs its callbacks on its
  own schedule.

The [channels guide][ordering] has the details.

The split changed what a failure costs. An `on_info` panic used to close Alice's whole socket, and now it closes only
that topic.

beryl still catches panics. A raw dispatch socket is one process, and if a panic killed it, every topic on the socket
would close. So beryl catches a panic in a topic message and closes only that topic. Channel workers catch their panics
as well, and keep the state from before the panic so `on_terminate` has something to clean up.

A worker can still die without a panic, for example if another process kills it. Then the runtime closes the topic with
`phx_error`, and Alice's browser has to rejoin. Phoenix handles it the same way, and for the same reason: beryl can't
run `on_terminate` without the channel state, and the state died with the worker.

Processes keep a crash on Alice's connection away from Bob, and inside a process, the rescue code decides whether Alice
loses a topic or her whole connection. Next, I had to decide what should happen when one of those processes dies.
That's [the next post][restart].

[beryl]: https://beryl.tylerbutler.com/
[restart]: /restarting-a-socket-doesnt-bring-it-back/
[elm]: /what-if-we-applied-the-elm-architecture-to-sockets/
[dispatch]: https://beryl.tylerbutler.com/guides/dispatch/
[channels]: https://beryl.tylerbutler.com/guides/channels/
[ordering]: https://beryl.tylerbutler.com/guides/channels/#clients-observe-action-list-order
[tutorial]: https://beryl.tylerbutler.com/tutorial/
[gen_event]: https://www.erlang.org/doc/apps/stdlib/gen_event.html
[phoenix-channels]: https://hexdocs.pm/phoenix/channels.html
[lyse-errors]: https://learnyousomeerlang.com/errors-and-processes
[lyse-supervisors]: https://learnyousomeerlang.com/supervisors
