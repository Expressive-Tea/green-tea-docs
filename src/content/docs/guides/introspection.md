---
title: Graph introspection
description: "The graph is data. Explain one route, walk the structure, render it as Mermaid or DOT, and serve liveness and readiness probes."
---

Because the request/boot pipeline is an explicit [dependency graph](/docs/concepts/the-graph/),
it is **data you can read** — not a chain you have to reconstruct by reading source files in
order. Everything on this page is a different projection of that same structure: a route
explanation, a plain object, a diagram.

Introspection answers *what will run*. For what actually ran on a given request, see
[observability](/docs/guides/observability/).

## Explain one route

`app.explain(route)` returns the exact execution chain for a single route — the ordered nodes,
each with its kind, origin, and declared `needs`/`provides`:

```typescript
const e = app.explain('/api/u/me');
// { pattern: '/api/u/me', method: 'GET', transport: 'buffer', chain: [...] }

console.log(e.chain.map((n) => `${n.kind}:${n.name}`));
// → ['step:user', 'handler:me']

console.log(e.chain[0]);
// → { name: 'user', kind: 'step', origin: 'module:M', needs: [], provides: ['user'] }
```

The chain is the transitive closure of the handler's `@needs` — the same set the framework
actually runs for that route, and nothing more. If a step you expected is missing, it is
missing because nothing on that route asked for it.

`origin` is what makes this useful in a large application: it tells you *which module* put a
node in the chain, so a surprising dependency traces back to the declaration that introduced
it rather than to a guess.

An unknown path throws rather than returning an empty chain:

```typescript
app.explain('/api/nope');  // Error: no route: /api/nope
```

## Walk the graph yourself

`app.graph()` returns the whole structure as a plain object. Use it when you want to query the
application rather than look at it — a test asserting that nothing outside `auth` provides
`user`, a script listing every route that touches the database, a custom renderer.

```typescript
const view = app.graph();
// view.nodes  → GraphNodeView[]  { name, kind: 'provider' | 'step', origin, needs, provides }
// view.routes → GraphRouteView[] { pattern, method, transport, chain: string[] }
```

Two things worth knowing before you assert against it:

- **The framework contributes its own nodes.** `logger`, `events` and `rooms` appear with
  `origin: 'builtin'` even in an application that declared neither. Filter on `origin` when you
  mean "the nodes I wrote".
- `routes[].chain` holds node **names**, while `explain()` returns the resolved nodes. Use
  `graph()` to survey, `explain()` to inspect.

## Render it

Two renderers, same graph, different destinations.

```typescript
console.log(app.toMermaid());  // flowchart, for a README or a docs page
console.log(app.toDOT());      // Graphviz DOT, for `dot -Tsvg` and large graphs
```

Prefer **Mermaid** when the diagram is going somewhere that renders it inline — GitHub,
Starlight, most wikis — with no toolchain involved. Prefer **DOT** when you want to control
the layout, export SVG or PDF, or when the graph has grown past what a flowchart renders
legibly; Graphviz handles hundreds of nodes that Mermaid will not.

Both are text. Committing the output and diffing it on a pull request is a cheap way to make
an unintended change to the pipeline visible.

## The dev endpoint

`devGraph: true` mounts `GET /__graph__`, which serves the same graph without a build step:

```typescript
const app = createApp({ modules: [ApiModule], devGraph: true });
// GET /__graph__                    → HTML viewer
// GET /__graph__  Accept: text/plain → raw Mermaid source
```

:::caution
`devGraph` exposes your application's structure — every provider, step and route — over HTTP,
unauthenticated. It is a development tool. Leave it off in production.
:::

For the machine-readable description of your **HTTP surface** rather than its internals, see
[OpenAPI](/docs/guides/openapi/), which projects the same graph into a spec.

## Degraded optional providers

`app.degraded()` returns the names of optional providers running in a **degraded** state — an
optional dependency that failed to initialize but did not abort boot.

```typescript
const down = app.degraded();  // → ['cache']
```

It is a health signal: partial availability should be something you report rather than something
a user discovers. The built-in readiness probe below already reports it, so you do not need an
endpoint of your own for it.

## Health probes — `createApp({ health })`

`health: true` serves two endpoints for load balancers and orchestrators:

```typescript
const app = createApp({ modules: [ApiModule], health: true });
// GET /__live__   → 200 {"status":"ok"}
// GET /__ready__  → 503 {"status":"booting"} … 200 {"status":"ok"} … 503 {"status":"draining"}
```

- **`/__live__`** answers `200 {"status":"ok"}` whenever the process answers. It says the process is
  up, nothing more.
- **`/__ready__`** says whether to send it traffic:

  | State | Response |
  |---|---|
  | booting — until `boot()` resolves | `503 {"status":"booting"}` |
  | ready | `200 {"status":"ok"}` |
  | ready, with degraded optional providers | `200 {"status":"degraded"}`. The names are in the boot log and `app.degraded()`, not in a public probe. |
  | draining — from the moment `close()` starts | `503 {"status":"draining"}` |

  The state only moves forward: a boot that finishes after `close()` started stays draining.
  `close()` here is Node's `app.close()` or the `close()` that `serveDeno()` / `serveBun()` return.
  On the edge there is no `close()`, so `/__ready__` never reports `draining` there.

Probes are answered by the adapter, ahead of `maxConcurrentRequests` and the route table, so a busy
server never sheds them, and they run no step, provider, plugin or `onError`. They also emit no
lifecycle event: `logRequests` and metrics plugins do not see them, which keeps a probe every few
seconds out of your request logs. Security headers still apply, plus `cache-control: no-store`.
Both paths answer `GET` and `HEAD`; any other method gets `405` with `Allow: GET, HEAD`. The match is
on the exact path, so a query string is ignored.

While `health` is on, both paths are reserved: a route at `/__live__` or `/__ready__`, local or
spliced from a teapot, fails the boot.

### Draining before shutdown — `drainDelayMs`

```typescript
createApp({ modules: [ApiModule], health: { drainDelayMs: 5000 }, shutdownTimeoutMs: 15000 });
```

A load balancer only stops routing to an instance after it has seen `/__ready__` fail. Without a
delay, Node closes idle keep-alive connections as soon as `close()` starts, so the probe usually
sees a refused connection rather than a `503`. `drainDelayMs` (default `0`) keeps the listener open
that long after `close()` starts, with `/__ready__` already answering `503`, before connections
drain.

That window is spent out of the shutdown budget, not added to it. `createApp` throws when
`drainDelayMs` plus `teardownTimeoutMs` exceeds `shutdownTimeoutMs` (default 10 s), and on any
`health` value other than `true`, `false` or `{ drainDelayMs?: number }`.

### Kubernetes deployment

Give Kubernetes time to withdraw the Pod from Service endpoints before it sends `SIGTERM`.
For an app listening on port `3000`, add these settings under the Deployment's `spec.template.spec`.
Merge the container settings into your app's existing container entry.

```yaml
terminationGracePeriodSeconds: 30
containers:
  - name: api
    lifecycle:
      preStop:
        exec:
          command: ["sleep", "5"]
    readinessProbe:
      httpGet:
        path: /__ready__
        port: 3000
      periodSeconds: 2
      failureThreshold: 1
```

The exec hook requires `sleep` in the container image. Kubernetes 1.30+ enables the native sleep
action by default. To use it, replace `exec` with `sleep: { seconds: 5 }` under `preStop`.
[Kubernetes lifecycle hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/)

```typescript
createApp({
  modules: [ApiModule],
  handleSignals: true,
  health: { drainDelayMs: 5_000 },
  shutdownTimeoutMs: 15_000,
});
```

With `handleSignals: true`, `SIGTERM` triggers `close()`. During the first five seconds of that
shutdown, `health.drainDelayMs` keeps the listener open with readiness answering `503`. Keep
`terminationGracePeriodSeconds` above the sum of the hook and app shutdown budgets. Here the hook
uses 5 seconds and the app budget is 15 seconds, including the drain delay.
[Kubernetes Pod termination](https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/)

## Related

- [The graph](/docs/concepts/the-graph/) — why the pipeline is a graph at all.
- [Observability](/docs/guides/observability/) — what actually ran, per request, with timings.
- [OpenAPI](/docs/guides/openapi/) — the same structure projected as a spec.
- [Testing](/docs/guides/testing/) — `explain()` as an assertion about wiring.
