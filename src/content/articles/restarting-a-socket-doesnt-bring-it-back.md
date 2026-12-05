---
title: "Restarting a socket doesn't bring it back"
date: '2026-11-25T18:35:00-08:00'
slug: restarting-a-socket-doesnt-bring-it-back
draft: true
tags:
- gleam
- beryl
---

For most of [beryl][], losing state in a crash is fine. When a socket crashes, I *want* its state gone, and I want the
client to build a new one. That meant working out what beryl's supervisors should do when a socket dies. The answer is:
almost nothing.

<!--more-->

> [!NOTE]
> This post assumes you know the basics of OTP, such as processes and supervisors. If you'd like a refresher, Learn You
> Some Erlang's [Errors and Processes][lyse-errors] and [Who Supervises The Supervisors?][lyse-supervisors] cover them
> well.

"Let it crash" is the most famous advice in Erlang (for a lot of people, it's the only Erlang advice they know). When a
process hits something it doesn't expect, it dies, and its supervisor starts a fresh copy. The fresh part is easy to
skip past. A restarted process comes back with its initial state, and for most processes, that's what you want. For a
WebSocket connection, the initial state is wrong.

I'll use the live poll from the [beryl tutorial][tutorial] as an example, since you may have played with it in [an
earlier post][elm]. Alice and Bob both join `poll:demo` and vote, and the poll's `store` actor records the totals. Then
something goes wrong on Alice's connection. Her vote should still count, Bob shouldn't notice, and her browser should get
back to a working connection without her doing anything.

[In the last post][moving], I split beryl's runtime so that each connection gets its own processes. Alice's has three: a
**socket actor** that owns the protocol, a **topic worker** for `poll:demo` that runs the channel's callbacks, and a
**transport process** that owns her WebSocket. One **router** per beryl instance keeps track of every socket.

## Restart is not recovery

The next step seemed clear: supervise these processes and restart them when they crash. That's what supervisors are
for.

Alice's socket actor holds all of this, though:

- the application's model for her connection,
- the topics she has joined,
- replies it still owes her, each tied to a `ref` her browser is waiting on,
- heartbeat and rate-limit state,
- presence tracking refs, and
- the functions it uses to write to and close her WebSocket.

A supervisor can restart the process, but it can't put any of that back. A new socket actor could run `init` again,
except `init` needs Alice's connection request and token. It would have to rejoin `poll:demo` too, and `join` needs the
payload her browser sent. Without a new handshake from her browser, a restart could:

- run authorization or accounting a second time,
- send duplicate join-time messages,
- hand out new refs while her browser still holds the old ones,
- start from default state that contradicts what the application already stored, or
- accept a topic she already left.

The protocol already has a way to rebuild all of this: the client reconnects, which runs `init`, and rejoins each topic,
which runs `join` with fresh references. The [Phoenix JavaScript client][phoenix-js] does both on its own, with backoff,
so beryl leaves the recovery to the client.

OTP gives every supervised process a restart policy. `Permanent` processes always restart, `Transient` ones restart only
after a crash, and `Temporary` ones never restart. beryl makes socket actors and topic workers `Temporary`, so when one
stops, its supervisor cleans up after it and leaves it stopped.

When Alice's `poll:demo` worker crashes, her browser rejoins the topic and can ask for the current totals with
`get_state`. Her vote is still there, because the store recorded it. The store also monitors each worker (a monitor gets
a message when the process it watches dies), so it cleans up Alice's old join even though `on_terminate` never ran.

## Then why supervise sockets at all?

A supervisor helps even when it never restarts anything. OTP tools can list its children, and it handles shutdown
timeouts and kills the processes that won't stop. So beryl starts socket actors from a shared [factory
supervisor][factory].

The catch is that `factory_supervisor.start_child` is synchronous. The factory waits for each child to finish starting
before it handles the next request, so every new connection on the node goes through one mailbox. If Alice's socket ran
`init` while it started and her `init` was slow, Bob's connection would wait behind it.

beryl admits a connection in two steps. First, the factory starts the socket actor in a `Booting` phase, and the
actor returns without running any of your code. Then the transport hands the actor to the router, which checks the
request, starts monitoring the actor, adds it to its tables, and tells it to go. Only then does the actor run your `init`
and answer the transport. The factory waits only for the quick part, and `init` runs for many connections at once.

A `Booting` actor gives up after a deadline. If its transport dies before reaching the router, nothing else would tell
the actor to stop, and orphans would pile up under the factory.

I set a bar before I benchmarked this: the factory had to keep at least 90% of the old startup throughput. At 2,000 new
connections per second, it cleared the bar with no cost I could measure. That's one rate on one shared machine, though,
so it doesn't tell you anything about capacity.

## The guardian

A socket actor monitors the router, so if the router dies, the actor gets a `DOWN` message and stops. But an actor reads
its mailbox only between callbacks. If Bob's `update` is stuck in a slow call when the router dies, his socket actor
won't see the message. (Your `update` won't block. Someone's will.) The factory survives the router restart, so the
factory won't stop the stuck actor either, and when `update` returns, the actor belongs to a router that no longer
exists.

Each socket actor starts a small guardian process before it runs any of your code:

```gleam
fn guard_socket_owner(router_pid: Pid, socket_pid: Pid) -> Nil {
  let _guardian =
    process.spawn_unlinked(fn() {
      let router_monitor = process.monitor(router_pid)
      let socket_monitor = process.monitor(socket_pid)
      let exited =
        process.new_selector()
        |> process.select_specific_monitor(router_monitor, fn(_) {
          SocketOwnerRouterExited
        })
        |> process.select_specific_monitor(socket_monitor, fn(_) {
          SocketOwnerActorExited
        })
        |> process.selector_receive_forever
      case exited {
        SocketOwnerRouterExited -> process.kill(socket_pid)
        SocketOwnerActorExited -> Nil
      }
    })
  Nil
}
```

All the guardian does is wait for one of two processes to die. If the router goes first, the guardian kills the socket,
whether or not a callback is stuck. If the socket goes first, the guardian exits. It watches the two exact process IDs
and never looks anything up by name or socket ID, so a cleanup that runs late can't kill a newer socket that reused the
old one's ID.

The guardian uses monitors, not links. A link ties two processes together so that when one crashes, the other does too,
so linking Bob's socket to the router would also work in reverse: a crash in his socket would take down the router and
every other connection with it. Monitors only go one way. The router dying gets Bob's socket killed, and Bob's socket
dying never reaches the router.

A socket killed this way skips its `Closed` and `on_terminate` callbacks, which is fine: the router that would have
delivered any broadcasts or cleanup updates from them is already gone. The presence actor cleans up through its own
monitor, and the transport closes the WebSocket when it sees the router go down. The guardian costs one extra process
and two monitors per connection, which is cheap on the BEAM. It's the most boring process in beryl, and I'd like to keep
it that way.

## What survives what

The supervision tree today looks like this:

```text
beryl internal supervisor (one-for-one, 3 restarts / 5 seconds)
|- socket factory supervisor (Permanent)
|  `- socket actor (one per connection, Temporary)
|     `- topic worker supervisor (channel layer only)
|        `- topic worker (one per joined topic, Temporary)
|- router actor (Transient)
`- limiter supervisor (optional)
```

- If a topic worker dies, that topic closes and the client rejoins it.
- If a socket actor dies, that connection closes and the client reconnects.
- If the factory dies, every connection it owned closes. The router cleans up after them, and a new factory starts
  accepting connections.
- If the router dies, every connection closes, the router restarts with no sockets, and clients reconnect.
- If the internal supervisor sees three restarts in five seconds, it gives up and passes the failure to your
  application's supervisor.

The limiter is the exception, which is why it got [its own post][heirloom]. Its counts survive a limiter crash, so a
restart doesn't open a window with no limits.

Anything else that should survive belongs to your application. Alice's vote survived because the poll's store held it,
and neither her socket nor her topic worker ever did. The die in the [Floodgate post][floodgate] keeps its value when
Bob closes his tab for the same reason: the document actor holds it.

If you're building on beryl, that's the rule to plan around: put anything you can't afford to lose in a process you own,
and let the client rebuild the rest. The [supervision guide][supervision] covers shutdown order and restart limits in
more detail.

[beryl]: https://beryl.tylerbutler.com/
[moving]: /moving-beryls-sockets-out-of-one-actor/
[heirloom]: /keeping-ets-tables-with-heirloom/
[elm]: /what-if-we-applied-the-elm-architecture-to-sockets/
[floodgate]: /fluid-framework-server-on-beryl/
[supervision]: https://beryl.tylerbutler.com/guides/supervision/
[tutorial]: https://beryl.tylerbutler.com/tutorial/
[phoenix-js]: https://hexdocs.pm/phoenix/js/
[factory]: https://hexdocs.pm/gleam_otp/gleam/otp/factory_supervisor.html
[lyse-errors]: https://learnyousomeerlang.com/errors-and-processes
[lyse-supervisors]: https://learnyousomeerlang.com/supervisors
