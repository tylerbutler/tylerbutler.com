---
title: "Moving beryl's sockets out of one actor"
date: '2026-11-25T18:33:00-08:00'
slug: moving-beryls-sockets-out-of-one-actor
draft: true
tags:
- gleam
- beryl
---

In [beryl][], a crash in Alice's code used to be Bob's problem. Every socket in a beryl instance shared _one_ actor, so
beryl had to catch any panic before it took down the whole room. Giving each socket its own process fixed that, though
it meant rewriting beryl's runtime -- and giving up some ordering I'd been getting for free without realizing it.

<!--more-->

> [!NOTE]
> This post assumes you know the basics of OTP, such as processes and supervisors. If you'd like a refresher, Learn You
> Some Erlang's [Errors and Processes][lyse-errors] and [Who Supervises The Supervisors?][lyse-supervisors] cover them
> well.

I'll use the live poll from the [beryl tutorial][tutorial] as an example, since you may have played with it in [an
earlier post][elm]. Alice and Bob both join `poll:demo` and vote. If Alice's message handler panics, Bob shouldn't
notice.

## One actor for everything

In my post about [applying the Elm Architecture to sockets][elm], I talked about each socket as if it were its own actor
with its own model. That's how the API felt, and it's how I wanted you to think about it. Under the hood, though, I'd
put everything in one runtime actor per beryl instance. That single process held Alice's and Bob's models, their joined
channels, pending replies, and topic subscriptions, and it ran all of your `init` and `update` callbacks too.

That meant beryl couldn't afford to let a callback crash. If Alice's message handler panicked, the runtime actor would
die and take Bob's connection down with it. So the runtime caught each panic and turned it into the smallest protocol
failure it could:

| Panic in | What happened |
|---|---|
| raw `init` | refuse the socket |
| `join` | reject the join |
| a topic message | close that topic |
| `on_info` | close the whole socket |
| a close callback | log it and keep cleaning up |

It worked! OTP even has a name for this pattern: [`gen_event`][gen_event], where one manager process hosts several
handlers and drops whichever one fails. I hadn't set out to build `gen_event`, and I wasn't thrilled once I realized I
had. Most OTP code uses process boundaries to keep failures apart instead, and [Phoenix Channels][phoenix-channels] does
the same, giving each client and each topic it joins its own process. beryl borrowed Phoenix's API and wire format, but
on the server it was playing by different rules.

Putting everyone in one actor had two other problems. If Alice's callback ran slow, Bob sat in line waiting behind her.
And because that panic-rescue code was the only thing standing between one bad callback and every connection on the
node, a bug in it broke the whole runtime. It wasn't a setup I wanted to live with.

## Picking the boundaries

I wrote out four options for splitting the runtime:

1. Keep the shared actor.
2. One process per socket.
3. One process per socket, plus one per joined topic.
4. A new process for each callback.

Option 4 was the first one I crossed off. Copying state into a short-lived process for each event and waiting for an
answer drags in timeouts and cancellation -- and then you still have to figure out what to do when a late answer shows
up after the timeout. That sounded like a lot more trouble than it was worth.

I ended up building both 2 and 3, because beryl has two APIs and each puts state in a different place. With [raw
dispatch][dispatch], your state is one model for the whole socket, so each socket gets a process to hold that model and
run the callbacks that change it. With [channels][channels], each joined topic keeps its own typed state and callbacks,
so each joined topic gets its own process too -- the same split Phoenix uses.

The poll uses channels, so Alice's connection now runs across three processes (plus one more for any other topic she
joins):

- Her **socket actor** owns the protocol: which topics she's joined, the replies she's waiting on, heartbeats, presence,
  and the order of outgoing frames.
- A **topic worker** for `poll:demo` owns her channel state and runs its callbacks: `join`, `on_message`, `on_info`, and
  `on_terminate`.
- A **transport process** owns her WebSocket and writes the frames.

Above them sits the **router**, one actor for the beryl instance. It tracks the local sockets and which topics each one
has joined, and sends broadcasts out to them.

In the poll, the vote handler runs in Alice's topic worker. When Alice votes, her worker asks the application's `store`
actor to record the vote, replies to her with the new totals, and broadcasts them to everyone else on the topic.

## What one mailbox gave me for free

Having one actor read one message at a time had a perk I didn't appreciate until I lost it: every reply, push, and
broadcast went out in the order the runtime produced it, and I never had to think about it.

Once callbacks moved into separate processes, that global order disappeared, and I had to sit down and decide what beryl
still promises. It comes down to two rules:

- Within one topic, the order of your actions is the order on the wire. If a handler returns a reply and then a push,
  Alice's browser sees them in that order.
- Between two topics on the same socket, beryl promises no order, because each topic worker runs its callbacks on its
  own schedule.

The [channels guide][ordering] has the details if you want to dig in.

The split also shrank what a crash costs. An `on_info` panic used to close Alice's whole socket; now it closes only that
topic.

beryl _does_ still catch panics inside those processes, though. A raw dispatch socket runs in one process, so letting a
panic kill it would close every topic on the socket. Catching a topic-message panic lets beryl close only that topic.
Channel workers catch their panics too, holding on to the state from before the crash so `on_terminate` still has
something to clean up with.

A worker can still die without panicking -- another process can kill it, for instance. In that case, beryl closes the
topic with `phx_error`, and Alice's browser has to rejoin. Phoenix handles it the same way, and for the same reason: you
can't run `on_terminate` without the channel state, and that state died with the worker.

Separate processes keep Alice's crash away from Bob, and the rescue code inside each process decides whether Alice loses
one topic or her whole connection. That still left the bigger OTP question: once one of those processes dies, what
should its supervisor do? More on that next time.

[beryl]: https://beryl.tylerbutler.com/
[elm]: /what-if-we-applied-the-elm-architecture-to-sockets/
[dispatch]: https://beryl.tylerbutler.com/guides/dispatch/
[channels]: https://beryl.tylerbutler.com/guides/channels/
[ordering]: https://beryl.tylerbutler.com/guides/channels/#clients-observe-action-list-order
[tutorial]: https://beryl.tylerbutler.com/tutorial/
[gen_event]: https://www.erlang.org/doc/apps/stdlib/gen_event.html
[phoenix-channels]: https://hexdocs.pm/phoenix/channels.html
[lyse-errors]: https://learnyousomeerlang.com/errors-and-processes
[lyse-supervisors]: https://learnyousomeerlang.com/supervisors
