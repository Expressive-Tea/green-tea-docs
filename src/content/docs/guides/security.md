---
title: Transport security
description: "Configure TLS, CORS, security headers, and trusted proxies in Green Tea, and control which origins can open browser WebSocket connections."
---

Four `createApp` options cover TLS, proxying, CORS, and response headers: `tls`,
`trustProxy`, `cors`, and `security`. See the [`createApp` reference](/docs/reference/createapp/)
for the full option list.

## TLS (native https/wss)

```typescript
import { readFileSync } from 'fs';

const app = createApp({
  modules: [App],
  tls: { key: readFileSync('key.pem'), cert: readFileSync('cert.pem') },
});
```

When `tls` is set the server serves https, and WebSocket upgrades become wss on the same
port — no other changes.

:::note[Node only]
Native TLS is `app.listen()` on Node. `serveDeno()` and `serveBun()` serve through their runtime's
own listener, so they **reject** an app created with `tls` rather than serve it as plain HTTP.
On those runtimes, configure TLS on the runtime's server or terminate it at a proxy, as you would
on the edge.
:::

## `trustProxy`

```typescript
const app = createApp({ modules: [App], trustProxy: true });
```

Behind a reverse proxy, reads `X-Forwarded-Proto` / `X-Forwarded-For` to populate
`ctx.protocol` (`'http' | 'https'`) and `ctx.ip` (read via `@ctx()`), on every runtime. `ctx.ip` is
the **right-most** `X-Forwarded-For` entry, the one your proxy appended; the entries to its left are
whatever the client sent. Off by default —
forwarded headers are ignored (and spoofable) until you opt in. It trusts the immediate hop
unconditionally; there's no CIDR allowlist yet.

With `trustProxy` on and no `X-Forwarded-For` header, `ctx.ip` falls back to the socket peer. That
is the same on Node, `serveDeno()` and `serveBun()`. See
[Runtimes](/docs/guides/runtimes/#the-client-address--ctxip) for where the peer is and is not
available.

## CORS

Off unless `origins` is set.

```typescript
const app = createApp({
  modules: [App],
  cors: { origins: 'https://app.example.com', credentials: true },
});
```

`origins` accepts `string | string[] | '*' | (origin) => boolean`. A preflight `OPTIONS`
request (with `Access-Control-Request-Method`) is auto-answered with 204 before explicit or
automatic OPTIONS routing. A bare OPTIONS request is instead handled by an explicit `@Options`
route or the router's automatic `204` + `Allow` response.

- With `credentials: true`, the server **never** sends `Access-Control-Allow-Origin: *` — it
  echoes the concrete allowed origin (or blocks the request).
- `origins: '*'` with `credentials: true` **fails `createApp`**. Together they would let any site
  make credentialed reads. List the trusted origins, or, if an open credentialed API is really the
  intent, write it as a predicate (`origins: () => true`) so the decision is visible in the code.

### When `origins` is a predicate

A predicate is the reason the option takes a function at all: the shapes it exists for are lookups —
an allowlist in Redis, a tenant query, a regex over a parsed URL. Two things are worth knowing before
you put I/O in one.

**It is consulted once per request.** Once for a normal request, once for a preflight, and not at all
when the request carries no `Origin` header — the predicate is only reached when there is an origin
to judge. You can put a round-trip in it without it being charged twice.

**A predicate that throws denies the origin.** The failure is logged and the request is answered
without CORS headers, so the browser blocks it. It is not a 500 and it is not an open door: a lookup
that failed has not said yes, and a backing store being briefly unavailable must never widen an
allowlist. Watch the logs for it — from the outside, a broken lookup and a genuinely disallowed
origin look the same to the caller, which is the price of failing closed.


## `security` (headers, ON by default)

Applied to every HTTP response. Disable everything with `security: false`, or override
individual headers with an options object.

| Header | Default |
|---|---|
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `SAMEORIGIN` |
| `Referrer-Policy` | `no-referrer` |
| `X-DNS-Prefetch-Control` | `off` |
| `Strict-Transport-Security` | `max-age=15552000` (180d) — **only when the connection is secure** (native TLS, or `trustProxy` + `X-Forwarded-Proto: https`); no `includeSubDomains`/`preload` |
| `Content-Security-Policy` | not set — pass `security: { csp: "..." }` |

```typescript
const app = createApp({ modules: [App], security: { csp: "default-src 'self'" } });
```

:::note[Scope caveat]
`security` and `cors` headers apply to HTTP responses; they do **not** apply to the
WebSocket handshake (101/upgrade) response.
:::

## WebSocket origins

CORS does not apply to WebSockets: a browser opens one from any page and sends the user's cookies
with it. So every adapter checks the upgrade's `Origin` itself, and refuses with `403` unless:

- there is no `Origin` header (not a browser: a server, a CLI, a test client),
- the `Origin` is on the same host as the request, or
- `cors.origins` allows it.

`Origin: null` is refused. The mesh control channel is exempt, since it authenticates with its
secret. A browser client served from another origin, or an app behind a proxy that rewrites `Host`,
needs that origin in `cors.origins`.

:::caution[TLS + trustProxy]
HSTS is emitted only when the connection is judged secure. With `trustProxy: true` that
judgement trusts the incoming `X-Forwarded-Proto` header — so a client that spoofs
`X-Forwarded-Proto: http` past a permissive proxy can make the server treat the request as
insecure and **suppress the HSTS header**. Only enable `trustProxy` behind a proxy that
strips and sets forwarded headers itself, and terminate TLS where you control that hop.
:::

## Hardening that needs no option

These hold by default, with nothing to turn on:

- **Request bodies** are refused with `413` while they arrive, before an oversized body is buffered,
  on every runtime: [uploads](/docs/guides/uploads/#when-the-limit-is-checked).
- **Inbound WebSocket messages** are capped at 1 MiB each and 16 unread per connection
  (`maxWsMessageBytes`, `maxWsQueue`), closing with `1009` / `1013`:
  [streaming](/docs/guides/streaming/#inbound-limits).
- **Static files** never resolve outside the static root, through `../` or through a symlink, and
  an escape is a `404`, not a `403`. Dotfiles (`/.env`, `/.git/config`) are never served: [HTML & views](/docs/guides/html/#static-files--createapp-static-).
- **Slow clients** cannot hold Node's connection slots: a socket still sending headers past
  `headersTimeoutMs` is closed within a second, and a WebSocket peer that stops answering pings is
  dropped within a minute.
- **`ctx.ip`** is the client address on Node and through `serveDeno()` / `serveBun()`, so anything
  keyed on it, such as a rate limiter, does not put every client in one bucket:
  [runtimes](/docs/guides/runtimes/#the-client-address--ctxip).

## What core does not do

Core ships TLS and wss, secure response headers, and CORS. Core leaves authentication,
authorization, rate limiting, CSRF protection, and sessions to the application. Compose them through
steps and plugins. The getting-started example uses an `Authenticate` step that provides `user` to
handlers with `@needs('user')`. [Authenticate example](/docs/getting-started/#your-first-app) ·
[Official plugins](/docs/guides/plugins/#write-one-publish-one)

## Defaults

| Option | Default |
|---|---|
| `tls` | off (plain http/ws) |
| `trustProxy` | off |
| `cors` | off (same-origin only) |
| `security` | ON (HSTS only when the connection is secure) |

## Related

- [`createApp` reference](/docs/reference/createapp/) — every construction option
- [File uploads / multipart](/docs/guides/uploads/) — request-body handling
