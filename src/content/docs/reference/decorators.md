---
title: TypeScript decorator API reference
description: "Look up Green Tea decorators for wiring modules, providers, and steps, defining HTTP and streaming routes, and injecting handler arguments."
---

Every decorator Green Tea exports, grouped by where it applies. All require `experimentalDecorators: true` in your `tsconfig` — see [Why legacy decorators](/docs/concepts/the-graph/#why-legacy-decorators).

## Structure

### `@Module(options)`

Marks a class as a module and records what it wires together.

```typescript
@Module({
  mountpoint: '/api',        // path prefix for this module's controllers (required)
  providers: [Database],     // app-scope @Provider classes
  steps: [Authenticate],     // request-scope @Step classes
  controllers: [UserCtl],    // @Route classes
})
class ApiModule {}
```

`mountpoint` is required, and `''` mounts at the root. A module that omits it (possible from
JavaScript or transpile-only code, which the type cannot stop) fails `createApp` with
`<Module> @Module metadata is missing mountpoint`.

### `@Route(prefix)`

Marks a class as a controller; `prefix` is prepended to each route path.

## Providers & steps

### `@Provider(options)`

An app-scope value, built once at boot and cached, addressable by `provides`.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `provides` | `string` | — | the token this provider produces (required) |
| `needs` | `string[]` | `[]` | tokens it depends on |
| `optional` | `boolean` | `false` | if it throws on boot, degrade instead of aborting ([details](/docs/guides/dependency-injection/)) |

A provider class may also declare an optional **`dispose()`** method. `app.close()` awaits it during
shutdown, in reverse boot order, so a provider closes before the ones it depends on
([releasing what a provider opened](/docs/guides/dependency-injection/#releasing-what-a-provider-opened)).

A provider has no `export` option: its value is the object it builds, and only data crosses the
[mesh](/docs/guides/mesh/#what-can-cross-data-never-behaviour). Export a `@Step` that returns what
the value carried.

### `@Step(options)`

A request-scope transform that merges keys into the context. Same options as `@Provider`, plus two:

| Option | Type | Default | Meaning |
|---|---|---|---|
| `export` | `boolean` | `false` | expose over the mesh control channel; the step runs on the teapot per request ([mesh](/docs/guides/mesh/)) |
| `guard` | `boolean` | `false` | the step may reject the request, so it runs before the steps it does not need ([guards](/docs/guides/dependency-injection/#guards-run-first)) |

### `@Transformer(fn)`

Method decorator. Turns a handler's return value into `{ status?, headers?, body }`. `JsonTransformer` is the default: it answers `200` with the value as JSON, except that a handler returning `undefined` (no `return`) answers `204 No Content` with no body and no `content-type`. `null` is a value, so it still answers `200` with `null`. A route with its own `@Transformer` decides for itself.

Header values are `string | string[]`. A `set-cookie` array is sent as one header line per element on every runtime; any other array is sent as one line joined with `, `. A `vary` array is merged with the `Vary` that security and CORS inject, and those injected headers otherwise stay authoritative. Every `304` goes out without a body or `content-*` headers, whatever the transformer returned.

### `@Html` / `@Html(path, opts?)`

Method decorator. Marks a buffered `GET`/`POST` handler as serving HTML instead of going through the JSON transformer. Three modes ([details](/docs/guides/html/)):

| Form | Behavior |
|---|---|
| `@Html` (bare) | sends the handler's returned string as `text/html` |
| `@Html('file.html')` | serves that file verbatim; the handler's return value is ignored |
| `@Html('file.html', { template: true })` | renders the file with the handler's returned data, via the built-in `render` engine or `viewEngine` ([createApp](/docs/reference/createapp/)) |

Only buffered `GET`/`POST` routes are supported, and `@Html` can't be combined with `@Transformer` on the same handler — both are validated at boot, not per-request.

## Routes

Method decorators on a controller. All accept `(path, opts?)` where `opts = { export?: boolean, duplicates?: 'array' | 'last', maxBodyBytes?: number, maxParts?: number }`. `maxBodyBytes` / `maxParts` override the server-wide [`limits`](/docs/reference/createapp/) for this route only.

| Decorator | Method | Transport |
|---|---|---|
| `@Get` `@Head` `@Post` `@Put` `@Patch` `@Delete` `@Options` | as named | buffered response |
| `@Sse` | GET | `text/event-stream` — wrap a yielded value in [`sse()`](/docs/guides/streaming/#reconnection-and-the-id-it-needs) to add `id:` / `event:` / `retry:` |
| `@Ws` | GET | WebSocket duplex |
| `@Stream` | GET | negotiated (SSE / ndjson / WS) |

```typescript
@Get('/ping', { export: true })                          // exportable over mesh
@Post('/upload', { duplicates: 'array' })                // repeated form fields → arrays
@Post('/avatar', { maxBodyBytes: 5_000_000, maxParts: 20 }) // per-route upload limits
```

See [Routing](/docs/guides/routing/) for pattern matching and [Streaming](/docs/guides/streaming/) for the transports.

`@Head` and `@Options` declare explicit handlers. When they are absent, the router can provide an implicit buffered-GET HEAD response or an automatic `204` OPTIONS response; those fallbacks are runtime behavior, not decorator metadata.

## Arguments

A handler's signature declares exactly what it wants, in any order.

| Decorator | Injects | Forms |
|---|---|---|
| `@needs('user')` | a graph-produced value (boot-validated) | `('key')` |
| `@ctx()` | the whole accumulated context | `()` |
| `@param(...)` | route params | `()` · `('id')` · `('id', schema)` |
| `@query(...)` | parsed query string | `()` · `('q')` · `(['a','b'])` · `(schema)` |
| `@body(...)` | parsed body (JSON / urlencoded / multipart) | `()` · `('field')` · `(schema)` |
| `@headers(...)` | request headers (whole bag or picked) | `()` · `('authorization')` · `(['a','b'])` · `(schema)` |
| `@header('name')` | one request header (singular alias of `@headers`) | `('x-trace')` · `('x-count', schema)` |
| `@cookies(...)` | request cookies from the `Cookie` header (also `@needs('cookies')`) | `()` · `('session')` · `(['a','b'])` · `(schema)` |
| `@cookie('name')` | one request cookie (singular alias of `@cookies`); `undefined` when absent | `('session')` · `('session', schema)` |
| `@rawBody()` | the body's bytes as they arrived (`Uint8Array`); `undefined` without a body | `()` |
| `@inbound()` | the incoming message stream (WebSocket) | `()` |
| `@abort()` | an `AbortSignal` that fires when the client leaves before the response is complete | `()` |

Passing a [Standard Schema](/docs/guides/validation/) validates and coerces the value before the handler sees it. Full details in [Argument decorators](/docs/guides/arguments/).

To send a cookie, build the header value with `setCookie(name, value, options?)` — `HttpOnly`, `SameSite=Lax`, `Path=/` and `Secure` by default — and put it in a response's `set-cookie` header ([cookies](/docs/guides/arguments/#cookies--cookies-cookie-and-setcookie)).
