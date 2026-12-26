---
title: Run steps and routes across processes with Mesh
description: "Use the experimental Green Tea Mesh to export steps and routes from one process and use them from another over an authenticated WebSocket link."
---

:::caution[Beta]
Mesh is **beta** — its API and wire protocol may change between releases, and it is not hardened for production yet. It is gated behind an explicit opt-in: `createApp({ mesh, experimental: true })`, and `createApp` **throws** if you configure `mesh` without `experimental: true`. **Don't ship mesh to production yet.**

The mesh exports (`connectLink`, `createMeshControl`, `Manifest`, `MeshConfig` and the rest) are marked `@experimental` and sit outside the API freeze, so they may change in any release. A mesh change stays inside mesh: it never alters the stable API around it. See [API stability](/docs/stability/#mesh-is-beta-and-outside-the-promise).
:::

A **teacup** can depend on a token that physically lives on another node — a **teapot**. `@needs('billing')` resolves the same whether `billing` runs in this process or on a remote one. There's no gRPC layer or message-pattern DSL: there's the [graph](/docs/concepts/the-graph/), and some nodes happen to live elsewhere.

Exports are opt-in (`export: true`) on **steps and routes** — a provider cannot be exported, for a reason [below](#what-can-cross-data-never-behaviour) — and the control channel is gated by a shared secret.

## What runs where

Mesh runs on **Node, Deno and Bun**, as both teapot and teacup, in any combination — a Deno teapot can serve a Node teacup. The wire is JSON over a WebSocket, so peers only have to agree on the protocol version, not the runtime.

**Edge (Cloudflare Workers) is not supported.** The teapot's secret comparison uses `node:crypto`'s `timingSafeEqual`, which workerd's `nodejs_compat` does not provide, and a teacup's links are long-lived outbound sockets a Worker cannot hold. `createApp` with `mesh` throws inside a Worker, and so does `edgeHandler` given such an app, so the mistake surfaces at startup rather than on some later request.

You do **not** need `listen()`. `serveDeno` and `serveBun` boot the graph before they bind, so a teacup has reached its teapots — or spent its `bootTimeoutMs` grace trying — by the time the port opens:

```typescript
await serveDeno(teapot, { port: 3002 });   // control channel served via app.upgrade
await serveBun(teacup, { port: 3003 });    // teapots connected before this resolves
```

Hand `app.fetch`/`app.upgrade` to `Deno.serve`/`Bun.serve` yourself and the graph boots on first use instead, which for a teacup means the first request pays for the connection. `await app.boot()` first if you want that cost at startup.

## Node A — teapot (exposes `config`, `auth`, and a route)

```typescript
@Step({ provides: 'config', needs: [], export: true })
class Config { run() { return { config: { region: 'mx', tier: 'pro' } }; } }

@Step({ provides: 'auth', needs: [], export: true })
class Auth { run(ctx: any) { return { auth: { token: ctx.headers?.['x-token'] ?? 'anon' } }; } }

@Route('/svc')
class Svc { @Get('/ping', { export: true }) ping() { return { pong: true }; } }

@Module({ mountpoint: '/api', steps: [Config, Auth], controllers: [Svc] })
class TeapotModule {}

const teapot = createApp({ modules: [TeapotModule], experimental: true, mesh: { secret: 'shh' } });
await teapot.listen(3002);
```

## Node B — teacup (uses `config` + `auth` with nothing local providing them)

```typescript
@Route('/local')
class LocalCtl {
  @Get('/who')
  who(@needs('config') config: any, @needs('auth') auth: any) {
    return { config, auth };           // both resolved by RPC to the teapot
  }
}
@Module({ mountpoint: '/api', controllers: [LocalCtl] })
class TeacupModule {}

const teacup = createApp({
  modules: [TeacupModule],
  experimental: true,
  mesh: { teapots: [{ url: 'wss://A-host:3002/__mesh__/control', secret: 'shh' }] },
});
await teacup.listen(3003);
// GET B:3003/api/local/who  (x-token: abc)
//   → { "config": { "region": "mx", "tier": "pro" }, "auth": { "token": "abc" } }
```

## How it resolves

`@needs('config' | 'auth')` validates at boot because the teapot announced them in its **manifest** on connect — a list of step names and a list of routes, nothing else. Every export is **request-scope**: one RPC per request, carrying the request envelope, answered by the step running on the teapot. Nothing is resolved once and cached on the teacup, so a remote export holds nothing between requests.

That is also why a **provider cannot be exported**. A provider is a factory whose value *is* the object it builds — a pool, a client, a `db` — and an object is not what a JSON wire carries. What used to cross was whatever half of it survived serialization, cached app-scope on the teacup for the life of the process, out of a cache the teapot no longer stood behind. Export a `@Step` that returns what the provider's value carried instead; the [next section](#what-can-cross-data-never-behaviour) has the shape.

On the teapot, a call runs the exported step and only what that step needs: the providers and steps in its own closure, sliced once at boot the way a route's are. A step nobody asked for does not run, and one that throws cannot break an export that does not depend on it.

A route is exported per method: `@Get('/items/:id', { export: true })` exports the `GET`, and a teacup asking for a `DELETE` on the same pattern is refused unless that handler is exported too. When a remote step fails, its client sees what it would see locally: an `HttpError`'s status and message, or `500 Internal Server Error` for anything else. The full error stays on the teapot, in its `mesh:rpc:error` event.

Remote tokens become synthetic nodes in the local graph with RPC-backed runners, so the rest of the pipeline is unchanged. For non-mesh apps `createApp` stays synchronous; a mesh app defers graph finalization until it boots — connecting to teapots is network I/O — and boots on whichever comes first: `app.fetch`, `app.upgrade` or `listen()`. Whoever triggers it, it happens once.

## A complete example: one REST API on two processes

The core repository has a runnable version of all of this in [`example/mesh/`](https://github.com/Expressive-Tea/green-tea/tree/develop/example/mesh): a small shop split across two nodes, with a test that runs it as two real processes.

- **`billing.ts`** is the teapot. It owns a ledger, which it never exports, and exports a step, `balance`, plus its REST routes under `/billing`.
- **`shop.ts`** is the teacup. Its checkout route needs `balance` exactly as it would need a local step, and it serves billing's routes as if they were its own.

The two halves that matter:

```typescript
// billing.ts: computed on billing, per request, from the caller's route params
@Step({ provides: 'balance', needs: ['ledger'], export: true })
class BalanceStep {
  run(ctx: { ledger: Ledger; params: { customer?: string } }) {
    const customer = ctx.params.customer ?? '';
    const due = ctx.ledger.invoices(customer).filter((i) => !i.paid).reduce((sum, i) => sum + i.amount, 0);
    return { balance: { customer, due } };
  }
}

@Route('/billing')
class BillingController {
  @Get('/invoices/:customer', { export: true })
  list(@needs('ledger') ledger: Ledger, @param('customer') customer: string) { /* … */ }

  @Post('/invoices/:customer', { export: true })
  create(@needs('ledger') ledger: Ledger, @param('customer') customer: string, @body() data: { amount?: unknown }) { /* … */ }
}
```

```typescript
// shop.ts: nothing here says where `balance` lives; only the mesh config does
@Route('/shop')
class CheckoutController {
  @Get('/checkout/:customer')
  checkout(@needs('balance') balance: { customer: string; due: number }) {
    return { customer: balance.customer, due: balance.due, canCheckout: balance.due === 0 };
  }
}

createApp({
  modules: [ShopModule],
  experimental: true,
  mesh: {
    teapots: [{ url: 'ws://127.0.0.1:3401/__mesh__/control', secret }],
    reconnect: { initialDelayMs: 100, maxDelayMs: 1_000 },
  },
});
```

Run it from a checkout of the core repository. Start billing first: checkout needs `balance` at boot, and a teacup refuses to boot without a producer for a token it needs.

```bash
npx tsx example/mesh/billing.ts      # teapot on :3401
npx tsx example/mesh/shop.ts         # teacup on :3400, in a second terminal
```

```bash
curl localhost:3400/shop/checkout/ada                      # {"customer":"ada","due":40,"canCheckout":false}
curl -X POST -H 'content-type: application/json' \
     -d '{"amount":10}' localhost:3400/billing/invoices/ada   # served by billing, through the shop
curl localhost:3400/billing/invoices/ada                   # both invoices
```

Now stop billing. The shop keeps running, and everything that needs billing answers `503` with `retry-after`: the checkout, and billing's own routes. Start billing again and the shop reconnects on its own within about a second. The ledger lives in memory, so it starts over. That is the whole failure story of a teapot that [goes away](#when-a-teapot-goes-away) and [comes back](#reconnecting), on your machine, in four commands.

## Inspecting a mesh graph

`inspect()`, `graph()` and `explain()` are synchronous, but a mesh graph is not knowable until its teapots have been asked — so on a mesh app they throw until the graph is resolved. `await app.ready()` resolves it:

```typescript
await app.ready();       // connects the teapots; a no-op on a non-mesh app
app.graph();             // now includes the remote steps
```

A teapot's steps appear in the teacup's graph, wired to the local routes that need them. The routes a teapot *serves* do not: the teacup forwards them, but `graph()`, `explain()` and `inspect()` describe only the routes it plans itself, so a remote route is in the teapot's own graph rather than this one.

Write those two lines and your code works against either kind of app without knowing which it got. `ready()` deliberately does **not** boot providers — resolving the graph and being ready to serve are different things, and drawing a diagram should not open your database connections. Serving (`fetch`/`upgrade`/`listen`) boots them too and shares the same memoized step, so calling both never resolves the graph twice.

The dev routes (`/__graph__`, `/__openapi__`) need none of this: a request boots the app before the route runs.

## What can cross: data, never behaviour

The wire is JSON, so a mesh export carries **values**, not handles.

```typescript
@Provider({ provides: 'db', export: true })
class Db { provide() { return { db: new Pool() }; } }   // ✗ does not compile, and fails the boot
```

A `Pool` has methods and private state, and JSON keeps neither — and a provider's value is always
that kind of thing, which is why `export` is not among `@Provider`'s options at all. TypeScript
rejects it at the decorator; a JavaScript caller that passes it anyway reaches the boot error, which
names the provider and the replacement:

```
mesh: provider 'db' cannot be exported — a provider is a factory whose value is the object
itself, and the mesh transports data, not objects. Export a @Step instead, which runs on the
teapot per request and returns its result.
```

Export what the handle *produces* instead:

```typescript
@Step({ provides: 'customer', needs: ['db'], export: true })
class Customer {
  run(ctx) { return { customer: this.db.find(ctx.headers['x-customer']) }; }   // ✓ data
}
```

A step's *result* is checked too: the teapot refuses one it cannot transport, on the side that still
holds the real value, and names what sat where:

```
mesh cannot transport 'db': result.db is a Pool instance. The wire is JSON, so a mesh
export carries data, never behaviour — export what the handle produces rather than the handle.
```

It is an allowlist: primitives, plain objects and arrays. **`Date` is refused too**, because it would
arrive as a string rather than the type you declared — the same silent difference in a smaller
costume. Send an ISO string or a number and let the far side decide what it is.

:::caution[Before this check existed]
An export of a handle answered **HTTP 200 with `{}`**. It passed every `if (db)`, had no methods, and
failed as `db.query is not a function` somewhere else entirely. If you have a teapot exporting
something with behaviour, it has never worked — it has been failing at the call site.
:::

## Streaming routes and cancellation

Exported routes can stream. An `@Sse` or `@Stream` route on the teapot streams through the teacup's own encoders on Node, Deno and Bun, one chunk per read, so a slow client slows the teapot instead of filling a buffer. A client that disconnects cancels the teapot's iterator, and a teapot that goes away mid-stream ends the stream with an error. `@Ws` routes are not exportable.

Calls are cancelled across the hop, too. When a call times out or its client disconnects, the teacup sends `cancel`, and the exported step or route gets the signal through `ctx.abort` or `@abort()`, so it can stop work nobody will read. The teapot records it as `mesh:rpc:error` with status 499, and the call keeps its in-flight slot until the work settles. A timeout still answers 504. The teacup notices a client that left within about 50 ms on Node and about 150 ms on Deno, because it checks waiting calls on a timer rather than adding a listener to every request.

`HEAD` on a remote `GET` route works like a local one: the teacup forwards it as a `GET` and drops the body, so the client gets the `GET`'s status and headers. An explicit remote `HEAD` route still takes precedence.

## One teapot per route

A route must be exported by exactly **one** teapot entry. If two entries export the same method and effective match shape — including patterns that differ only by parameter name, such as `/:id` and `/:name` — boot **fails**, naming both patterns and both teapots:

```
mesh: ambiguous remote route 'GET /api/shape/:name' from ws://b/__mesh__/control
conflicts with 'GET /api/shape/:id' from ws://a/__mesh__/control — two teapot entries
export it, and green-tea will not choose between them. If they are copies of one teapot,
list their urls under one entry to balance calls across them; otherwise export it from a
single teapot.
```

Two entries are two different teapots as far as Green Tea knows, so picking one would be an arbitrary answer you could come to depend on. Copies of one teapot go in one entry, as a [pool](#pools). Step tokens are unique for the same reason.

Different shapes can still collide. Suppose one teapot exports `/u/:id(\d+)` and another exports `/u/:n(\d{1,3})`. Both accept `0`, so boot fails with `mesh: ambiguous remote route …: both match '0' (GET /u/0)`. A plain param next to a constraint that accepts every segment fails as unreachable. These are the [overlapping-constraint rules](/docs/guides/routing/#overlapping-constraints-fail-at-boot) local routes follow.

**Local routes win.** If you declare a route locally *and* import the same effective method/shape from a teapot, yours takes precedence — that is how you override a teapot — and Green Tea warns so a shadowed export doesn't look like a broken one:

```
[green-tea] mesh: route 'GET /api/svc/ping' is exported by teapot ws://a/… but also
declared locally — the local route takes precedence and the remote one will not be
reached. Remove one if that is not what you meant.
```

## When a teapot goes away

A dead upstream is not a broken service, and the status says which:

| What happened | Status |
| --- | --- |
| The teapot has not connected yet, so its routes are not registered | **404** Not Found, until it connects — see [below](#when-a-teapot-is-not-there-yet) |
| The link is down and reconnecting (closed, or the heartbeat gave up) | **503** Service Unavailable, with `retry-after` |
| The link gave up for good (`reconnect: false`, or a permanent refusal) | **404** Not Found — its routes were removed |
| The link is up but the teapot didn't answer in `timeoutMs` | **504** Gateway Timeout |
| The teapot answered with an error | whatever it said |

503 arrives **immediately** — a closed socket cannot deliver the frame, so waiting `timeoutMs` (30s by default) would just make the caller pay for a verdict already known.

Each teacup pings its teapots every `heartbeatMs` (15s by default) and closes a link after two unanswered rounds. This is what catches a **half-open** connection — a dropped route, a killed container, a NAT that timed out — where the socket still looks open with nobody home. Without it, a teacup only finds out on the next request, which pays the full timeout first.

```typescript
mesh: { teapots: [...], heartbeatMs: 5000 }   // notice sooner, chatter more
```

Ping and pong are ordinary mesh frames rather than WebSocket protocol pings, because the platform `WebSocket` on Deno and Bun does not expose `ws.ping()` — a protocol-level heartbeat could not work on every runtime mesh supports.

## Reconnecting

A teacup reconnects to a teapot that comes back, with exponential backoff and jitter — 500 ms doubling to a 30 s ceiling. The jitter matters when several teacups went down together: without it they return in lockstep and stampede the teapot the moment it answers.

```typescript
mesh: { teapots: [...], reconnect: { initialDelayMs: 500, maxDelayMs: 30_000 } }
mesh: { teapots: [...], reconnect: false }   // fail once and stay down
```

While a link is down its RPCs answer **503 immediately**, with `retry-after` set to the seconds until the next attempt, and `Allow` still lists its routes. A reconnected link is simply usable again on the next RPC. There is nothing to invalidate or re-register: a remote export holds nothing between requests, so there is no cached value a returning teapot could disagree with.

`app.close()` is terminal for a link: one the application hung up on never reconnects. Otherwise closing an app would leave a process that cannot exit.

**A link that gives up has its routes removed.** That is a link dropped with `reconnect: false`, or one the teapot refuses permanently (a wrong secret, a protocol mismatch) while it is reconnecting. Its routes then answer **404** and leave `Allow`, because no 503 can promise that waiting helps. A refused reconnect used to retry forever; it now stops, with a warning that names the teapot.

**Reconnection is not failover.** It returns to the *same* teapot. To keep serving while one copy is down, run several copies as a [pool](#pools).

### A returning manifest that no longer backs the graph

The graph was validated at boot against the manifest the teapot announced then, and it is already serving requests. So if a teapot comes back without a **step** the graph was validated against, the connection is **refused** rather than adopted:

```
mesh: refusing to reconnect to ws://a/__mesh__/control — its manifest no longer exports
step 'billing', which the graph was validated against at boot. Retrying in case this is
a partial deploy.
```

The link keeps retrying, because a rollback or a half-finished deploy can still restore it, and the refusal is logged once per distinct manifest rather than once per attempt. Serving against a manifest that no longer backs the graph would surface as a 500 that looks like your code.

Extra steps are the other direction and are simply **ignored**: the graph is fixed at boot, so new tokens are not spliced into a running app.

**Routes are not part of the graph, so a returning teapot's routes replace its old ones.** A route it added is served; one it dropped answers `404`. A missing route never refuses the connection. Two cases refuse a single route instead, logged with a warning while the teapot's other routes keep serving:

- it conflicts with a route another teapot already serves (the same shape, or an [overlapping constraint](#one-teapot-per-route));
- it sits on a reserved path: `/__mesh__/control`, or `/__live__` and `/__ready__` with `health` on.

At boot either one still fails the boot. Every change to a teapot's routes emits `mesh:routes` with `{ url, added, removed }` ([lifecycle events](/docs/guides/observability/)).

This is a named policy rather than implicit behaviour:

```typescript
mesh: { teapots: [...], onManifestChange: 'refuse' }      // the default
mesh: { teapots: [...], onManifestChange: 'reconcile' }   // for rolling deploys of a pool
```

`'reconcile'` takes a manifest as it comes, which is what a rolling deploy of a [pool](#pools) needs: members may export different steps and routes, at boot and after it, and a returning teapot is taken with the manifest it now has. Each call goes only to members that export what it calls, so a route one member added never reaches a member that would 404. A step no member exports answers 503 until one does. The graph still stays as boot built it, so a step that appears only after boot is not added.

## When a teapot is not there yet

A teapot that is thirty seconds behind and a teapot that does not exist look identical for the first thirty seconds, and a container that is merely late should not fail a deploy. `bootTimeoutMs` is the grace for that:

```typescript
mesh: { teapots: [...], bootTimeoutMs: 30_000 }   // the default is timeoutMs
mesh: { teapots: [...], bootTimeoutMs: 0 }        // one attempt, no grace
```

Every teapot gets its budget at the same time: they are connected in parallel, so three absent teapots cost one `bootTimeoutMs`, not three. Their steps and routes still register in config order, so the graph does not depend on which one answers first.

Within that budget the connection is retried with backoff. When it passes, the teacup **warns and starts without that teapot**, and keeps retrying it in the background with the `reconnect` backoff (not with `reconnect: false`). It can, because every export is a step or a proxied route: nothing needed that link resolved *at boot*, and a step is nothing but later.

Starting is not degrading, though, and the difference is worth stating exactly. A teapot that never connected sent no manifest, so the teacup learned nothing about it — no step runners, no routes, a graph identical to the one it would have had if that teapot were never configured. Its routes therefore **404**, through the ordinary unmatched-route path, because nothing was ever registered to match. **503** is what a teapot that connected and *later* died answers: that link exists, its steps and routes are registered, and the dead link is what returns the status. Never reachable and reachable-then-gone are different situations, and they read differently on purpose.

**When a late teapot connects, its routes are served, with no restart. Its steps are not added**, because the graph was validated at boot without them, except the ones a local node needs, which come back as described below.

The warning names the teapot and says no manifest was exchanged, so a 404 on one of its routes before it connects has a line to point back to:

```
mesh: teapot ws://a/__mesh__/control unreachable after 7 attempt(s) over 30000ms (…) — starting
without it. No manifest was ever exchanged, so none of its steps or routes are in this graph: its
routes 404 like any path that was never registered, and what local nodes need from it answers 503
until it connects. This line is what a later 404 on one of its routes points back to.
```

**What local nodes need from an absent teapot is served degraded.** When a local step or handler `@needs` a token nothing provides and at least one teapot did not connect, the teacup does not fail the boot: it registers a request-scope step for that token which answers **503** with `retry-after`. It warns once, naming the token, the absent teapots and a did-you-mean hint, and emits `mesh:degraded`. When a late teapot exports the token it is served again and `mesh:restored` fires. If every late teapot connects and none exports it, one error says so, which is almost always a typo.

With every teapot connected at boot an unknown token still **fails the boot**, so a typo stays a boot error. The mesh contributes request-scope steps only, never providers.

**A refusal is not retried.** A wrong secret or a protocol-version mismatch is the teapot's decision and will be the same decision in thirty seconds, so it fails at once rather than spending the whole budget to reach an identical error. The same refusal while a link is reconnecting ends the link, as [above](#reconnecting). The two are told apart by whether the socket ever opened: a peer that accepted the connection and then hung up rejected you on purpose, while one that never accepted it may simply not be listening yet.

Every retry is logged *and* emitted as `mesh:boot:retry`, so a slow boot is visible to whatever collects [lifecycle events](/docs/guides/observability/) and not only to whoever happens to be watching a terminal. It is kept separate from `mesh:disconnect`, which means a link that was up and went away — this one never came up.

## Pools

Several copies of one teapot go in one entry, as a pool. The teacup treats them as one teapot and spreads calls across them:

```typescript
mesh: {
  teapots: [
    // a fixed list
    { name: 'billing', urls: ['wss://billing-1:4000/__mesh__/control', 'wss://billing-2:4000/__mesh__/control'], secret },
    // or one member per address in DNS, such as a Kubernetes headless service
    { discover: 'wss://billing.ns.svc:4000/__mesh__/control', balance: 'least-inflight', secret },
  ],
}
```

- Each call goes to the next connected member, **round robin**. `balance: 'least-inflight'` sends it to the member with the fewest calls waiting instead, which suits long, uneven calls.
- A member that is down is **skipped**. Only when every member is down does a call answer 503 with `retry-after`. A member absent at boot joins once it connects.
- A **GET or HEAD route** cut off by its member dropping is retried once on another member. Steps and writes are never retried, because they may already have run.
- Members must export the same steps and routes, or the boot fails, unless `onManifestChange: 'reconcile'` (see [above](#a-returning-manifest-that-no-longer-backs-the-graph)).
- `discover` resolves its host to one member per A/AAAA address, with the url's scheme, port and path, and resolves it again every `discoveryIntervalMs` (30 s by default): new addresses join and missing ones leave. A failed lookup keeps the members the pool already has, and a name that does not resolve at boot starts like an absent teapot. With `tls`, the certificate is checked against the host the url names.
- `name` labels the pool in logs and `mesh:*` events, and defaults to the first url (or the `discover` url). Every member shares `secret` and `tls`. A plain `url` is a pool of one.

## A request keeps its identity across the hop

The RPC envelope carries the caller's `requestId` and `traceId`, and the teapot **adopts** them rather than opening its own — the same rule an incoming `x-request-id` gets, applied at the process boundary. So one request that crosses the mesh produces one trace, not two unrelated ones, and the teapot's `request:step:*` events carry the id the teacup already had.

The envelope also carries `url`, so a proxied handler sees the path its caller asked for.

Both are **optional on the wire**, which is why the protocol version did not move for them: a teapot running an older version of Green Tea ignores what it does not recognise and keeps answering. You lose the correlation of that hop and nothing else.

## Who is calling: per-teacup identity

With one shared `secret` a teapot cannot tell its teacups apart, and the secret cannot change without taking every peer down at once. `secrets` gives each teacup its own, keyed by an id you choose:

```typescript
// teapot
mesh: { secrets: { web: process.env.WEB_SECRET!, jobs: [process.env.JOBS_OLD!, process.env.JOBS_NEW!] } }

// teacup "jobs": unchanged, it sends its own secret as before
mesh: { teapots: [{ url: 'wss://billing:3002/__mesh__/control', secret: process.env.JOBS_NEW! }] }
```

The teapot knows who connected from **which secret matched**. Nothing new travels on the wire: the `hello` frame and protocol v1 are unchanged, and a teacup needs no change to be identified.

The id arrives as `scope` on the teapot's `mesh:connect`, `mesh:disconnect` and `mesh:rpc:error` events ([lifecycle events](/docs/guides/observability/)). Under the shared `secret` it is unset.

**Rotating a secret.** A list accepts every secret in it. Add the new one next to the old, move the teacup to the new one, then drop the old: no moment where the teacup and the teapot disagree.

Boot refuses what would make the identity a guess or the gate empty: `secret` and `secrets` together, two teacups sharing a secret, an empty secret or an empty list. Each handshake compares every configured secret with no early exit, so its timing says nothing about which teacups exist.

## Mutual TLS

`wss://` encrypts the link; mutual TLS also decides **which teacups may open it**: a teacup without a client certificate the teapot's CA signed never reaches the handshake.

The teapot side is the TLS `createApp` already has, served with `app.listen()`:

```typescript
import type { TlsOptions } from '@green-tea/core';

const teapot = createApp({
  modules: [BillingModule],
  experimental: true,
  // requestCert and rejectUnauthorized are not declared on TlsOptions yet (the API freeze holds
  // the type until stable); listen() hands them to node:https as given.
  tls: { key, cert, ca: clientCa, requestCert: true, rejectUnauthorized: true } as TlsOptions,
  mesh: { secrets: { web: webSecret } },
});
await teapot.listen(3002);
```

The teacup presents its certificate per teapot:

```typescript
mesh: {
  teapots: [{
    url: 'wss://billing:3002/__mesh__/control',
    secret: webSecret,
    tls: { cert: webCert, key: webKey, ca: serverCa },
  }],
}
```

- `cert` and `key` go together; `ca` is the authority that signed the **teapot's** certificate, when the runtime would not trust it. `ca` alone trusts a private teapot without presenting a certificate.
- `tls` needs a `wss://` url, and `createApp` refuses it on `ws://` or with a `cert` but no `key`.
- The teacup connects through the `ws` peer dependency on every runtime, because no platform `WebSocket` takes a client certificate the same way. It must be installed; without it `createApp` fails.

**mTLS gates who connects; it does not say who they are.** Identity stays `secrets`. Reading it from the certificate is not portable: Bun exposes no peer certificate.

| Teapot served with | Requires the client certificate |
| --- | --- |
| `app.listen()` on Node | yes |
| `app.listen()` on Deno | yes (through `node:https`; `ws` must be installed) |
| `app.listen()` on Bun | yes |
| `serveDeno()` | **no**: `Deno.serve` has no client-certificate option. Use `listen()` for a Deno teapot |
| `serveBun()` | not with `createApp({ tls })`, which it refuses. Use `listen()` |

## Keeping the control channel honest

The channel is authenticated, but an unauthenticated peer still gets to send bytes at it, so two limits bound what it can do before proving anything:

- **A handshake deadline.** A peer that connects and never sends `hello` is hung up on after 10 seconds. The teacup has always bounded its side; this is the teapot's.
- **Frame size and queue caps, tighter before `hello`.** `decode` runs `JSON.parse` on peer-controlled input, so an oversized frame is refused with close code `1009` *before* parsing, since parsing is the expensive part being defended. Until the peer's `hello` is accepted, the channel takes frames of at most 64 KiB and queues at most 16, closing `1009` or `1013` past that, so an unauthenticated peer can make a teapot hold about 1 MiB per connection. Once `hello` is accepted, a frame may be up to `6 × limits.maxBodyBytes + 1 MiB` (7,048,576 bytes at the 1 MB default) — six times because JSON escaping can grow a body that much, plus room for the envelope — and the queue holds 4,096 frames, or `maxWsQueue` if larger. These bounds are the control channel's own; user `@Ws` routes keep `maxWsMessageBytes` and `maxWsQueue`.

  On Node a peer that sends more than 64 KiB before its `hello` is dropped before `ws` assembles the frame. Bun and Deno offer no per-socket limit to hold that to, so there an unauthenticated peer can still make the teapot receive one frame up to the post-`hello` bound before it is refused. If untrusted peers can reach a Bun or Deno teapot's `/__mesh__/control`, limit frame size at the proxy in front of it.

- **A cap on each teacup's concurrent calls.** `maxInflightPerPeer` (default 256) bounds how many RPCs one connection may have running on the teapot. The teapot announces its cap, and the teacup holds the calls that do not fit and sends them in order as others finish. The wait counts against `timeoutMs`. A call answers `503` with `retry-after: 1` when it gets no slot in that time, when four calls per slot already wait, or when open streams hold every slot. Remote steps that overlap take a slot each, so a route with three of them uses three. A cancelled call keeps its slot until its work settles, so without a cap a step that ignores its abort signal lets one peer pile up unbounded work. It counts per connection. A cap that is not a positive integer fails the boot.

:::caution[The secret travels in the handshake]
The shared secret is sent verbatim in the `hello` frame. Over `ws://` that puts it in front of anyone on the path, so **use `wss://`**. `createApp` refuses a `ws://` teapot that is not on loopback (`localhost`, `127.0.0.0/8`, `[::1]`), before anything connects. A private network that already encrypts the link, such as a service mesh doing mutual TLS, is a real deployment the framework cannot tell apart from an exposed one, so it can opt in with `mesh: { allowInsecure: true }`; each such teapot is still logged as a warning.
:::

## Status page

`mesh: { status: true }` serves `GET /__mesh__/status`, the mesh's counterpart of [`/__graph__`](/docs/guides/introspection/#the-dev-endpoint). A browser gets HTML; `Accept: application/json` gets JSON.

- **On a teacup**, each teapot entry with its balance strategy and members, and for each member whether its link is up, its calls in flight, and the p50/p99 of its last 256 answered calls. Then the steps and routes the entry exports, and the tokens served [degraded](#when-a-teapot-is-not-there-yet).
- **On a teapot**, the teacups connected to it, counted by [identity](#who-is-calling-per-teacup-identity); `shared` is the one-secret form.

```json
{
  "teapots": [{
    "name": "billing", "balance": "round-robin",
    "members": [
      { "url": "wss://billing-1:4000/__mesh__/control", "up": true, "inflight": 2, "p50": 3.1, "p99": 12.4 },
      { "url": "wss://billing-2:4000/__mesh__/control", "up": false, "inflight": 0 }
    ],
    "steps": ["invoice"], "routes": ["GET /api/billing/:id"]
  }],
  "degraded": [],
  "teacups": {}
}
```

![The /__mesh__/status page of a teacup with three teapots: accounts, a billing pool of two members, and a shipping teapot that is down, with shipment served degraded](../../../assets/guides/mesh-status.png)

With `devGraph` on as well, `/__graph__` draws each teapot's remote steps in their own colour, with a legend chip per teapot, and a token served degraded in grey.

![The /__graph__ view of the same teacup: user from teapot accounts in orange, invoice and tax from teapot billing in pink, the local step order in purple, and shipment dashed grey because its teapot is down](../../../assets/guides/mesh-graph.png)

Like `devGraph`, it shows the mesh's topology unauthenticated: a development tool, off in production. In production, collect the `mesh:*` [lifecycle events](/docs/guides/observability/) instead. The page listens to them only while it is on, so an app without it does no extra work per call.

## Failure matrix

What a caller and an operator see for each failure. Every row runs on Node, Deno and Bun in core's test suite (`test/fixtures/mesh-failures.ts`), so the three runtimes answer the same way.

| Failure | Status | `retry-after` | Event | Log |
| --- | --- | --- | --- | --- |
| Teapot absent at boot: a route it would export | 404 | no | `mesh:boot:retry` | warn: `unreachable after N attempt(s)` |
| Teapot absent at boot: a token a local node needs | 503 | yes | `mesh:degraded` | warn naming the token |
| Teapot refuses the teacup (wrong secret) | boot fails | — | — | the refusal |
| Link drops, reconnecting | 503 | yes | `mesh:disconnect` | — |
| Link gives up (`reconnect: false`): a route it exported | 404 | no | `mesh:routes` | — |
| Teapot does not answer within `timeoutMs` | 504 | no | `mesh:rpc:error` | — |
| Teapot answers with an error | what it answered | no | — | — |
| Over the teapot's `maxInflightPerPeer`, a slot frees within `timeoutMs` | 200, after waiting | no | — | — |
| Over the teapot's `maxInflightPerPeer`, no slot in time | 503 | yes | `mesh:rpc:error` | — |
| One pool member down | 200, from another member | no | `mesh:disconnect` | — |
| Every pool member down | 503 | yes | `mesh:disconnect` | — |

Events are [lifecycle events](/docs/guides/observability/). A row is added here when its failure gets a test on all three runtimes.

## Protocol version

Peers are separate processes on separate deploy cadences, so the wire is versioned: `MESH_PROTOCOL_VERSION` travels in the `hello` and `manifest` frames, and a mismatch is refused on both sides with both versions named. A teapot checks the version **before** the secret — a skewed peer is not an authentication failure, and reporting it as one would send you hunting the wrong bug.

**The version is a compatibility boundary, not a changelog.** It moves only when a peer on the old version would *misparse a frame or misbehave silently* — a field removed, renamed or retyped, a new **required** field, or a new frame type that expects an answer the old peer cannot decode. Adding an **optional** field is none of those, so it does not move the number: `decode` validates only what a frame type requires and passes extras through. Bumping per change would make the number mean "work happened" rather than "we are incompatible", which is the one thing it exists to say.

:::note[Limitations]
A teapot that is down when a teacup *boots* is started without: its routes 404 until it connects, and its steps are never added. The graph stays as boot built it under either `onManifestChange` policy. Mesh does not run on the edge yet.
:::
