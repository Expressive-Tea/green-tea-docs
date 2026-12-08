---
title: Handle HTTP errors and customize responses
description: "Throw typed HTTP errors from Green Tea handlers and steps, return structured error bodies, and customize the response with the onError hook."
---

Errors are **thrown, not returned**. Throw a typed error anywhere in the pipeline — a provider, a step, or a handler — and Green Tea converts it to a response at one place.

## The typed errors

All live in `@green-tea/core`:

| Throw | Status |
|---|---|
| `Unauthorized(msg?)` | `401` |
| `NotFound(msg?)` | `404` |
| `NotModified()` | `304`, with no body |
| `Redirect(location)` | `302` + `Location` |
| `ValidationError` | `422` (raised for you by schema validation) |
| `HttpError(status, msg?, body?, headers?)` | any status |
| anything else | `500` (message hidden — internals never leak) |

```typescript
@Step({ provides: 'user', needs: ['db', 'req'] })
class Authenticate {
  run(ctx) {
    const user = ctx.db.find(ctx.req.headers['x-token']);
    if (!user) throw new Unauthorized('invalid token'); // → 401, cuts the request
    return { user };
  }
}
```

By default an error becomes JSON: `{ "error": "<message>" }` (validation adds `source` + per-field `issues`).

## Structured error bodies

An `HttpError` can carry a **body** — return a structured payload instead of the default `{ error }`:

```typescript
throw new HttpError(409, 'conflict', { code: 'DUP_EMAIL', field: 'email' });
// → 409  { "code": "DUP_EMAIL", "field": "email" }
```

The fourth argument adds response headers. Values are `string | string[]`, the same as on
`onError`'s response and on a transformer's: a `set-cookie` array goes out as one `Set-Cookie`
line per element, any other array as one line joined with `, `.

```typescript
throw new HttpError(401, 'session expired', undefined, {
  'set-cookie': setCookie('session', '', { maxAge: 0 }),
});
```

## Responses without a body

Two statuses never carry a body, whatever produced them:

- **`304`.** A `304` goes out with no body and none of the `content-*` headers, on every runtime —
  including one from `throw new NotModified()`, which used to go out with the JSON envelope's
  `content-type`.
- **`204` from a handler that returns `undefined`.** With the default JSON transformer, a handler
  with no `return` answers `204 No Content`, with no body and no `content-type`. Return a value —
  `null` included, which answers `200` with `null` — to keep a `200`. A route with its own
  `@Transformer` decides for itself.

That `undefined` is not an error. It used to be: `JSON.stringify(undefined)` is `undefined`, not a
string, so Node sent an empty `200` labelled `application/json`, and Deno, Bun and the edge answered
`500` for a handler that did nothing wrong.

## A handler returns a value, not a `Response`

A handler returns a plain value, and its transformer turns that into the response. A Fetch
`Response` is not a value. A handler that returns one fails the request with a `TypeError` instead of
going out as `200 {}`, which is what JSON-encoding a `Response` produces. To set the status or
headers, use `@Transformer`. For an error status, throw an `HttpError`.

## Render errors your way — `onError`

Not everything should be JSON. Pass `onError` to `createApp` to render errors however you like — HTML, [RFC 7807](https://www.rfc-editor.org/rfc/rfc7807), content-negotiated, anything. It receives the error and the request, and returns a response — or `undefined` to fall back to the default JSON.

```typescript
import { isHttpError } from '@green-tea/core';

const app = createApp({
  modules: [ApiModule],
  onError(error, req) {
    const status = isHttpError(error) ? error.status : 500;
    // negotiate: HTML for browsers, JSON for API clients
    if (String(req.headers.accept).includes('text/html')) {
      return { status, headers: { 'content-type': 'text/html' }, body: `<h1>${status}</h1>` };
    }
    return undefined; // fall back to the default JSON
  },
});
```

`onError` intercepts **every** HTTP error response — handler/step throws, a `404` for an unmatched route, `405`, a `413` (body too large), and a `400` (malformed body, repeated slash, or malformed path encoding) — so your error surface is consistent across the whole app. HEAD error responses keep the same status and headers but suppress the body. Streaming and WebSocket errors are out of scope (they surface as an error frame or a WebSocket close code, not a response body).

:::note
Errors are also observable without changing the response: subscribe to `request:step:error` (and `stream:error`) on [`app.bus`](/docs/guides/observability/#reaching-the-bus) to log or trace them.
:::

:::tip[Use `isHttpError`, not `instanceof`]
Since `26.9.0-beta.2`, `HttpError` and `ValidationError` carry a brand —
`Symbol.for('green-tea.http-error')` and `Symbol.for('green-tea.validation-error')` — and
`isHttpError` / `isValidationError` check for it.

`instanceof` compares constructors, so it answers `false` for an error thrown by a *different copy*
of core: a plugin package that resolved its own dependency, or an app that installed from npm and
JSR both. That `Unauthorized` used to fall through to a `500`, which is the least useful status it
could have picked. The guard gets it right across copies; `instanceof` cannot.

The string is the public protocol, so a package that imports only types can brand its own errors
with `Symbol.for('green-tea.http-error')` and have them render correctly. `HttpErrorLike` is
exported for that shape.
:::

### If your renderer throws

It falls back to the built-in JSON rendering, and the failure is logged separately, naming both
errors — the one the request suffered and the one your renderer suffered producing a response for
it.

That fallback matters more than it looks, because of *when* `onError` runs. It only runs once
something has already gone wrong, so a renderer that throws means the error happened, the code you
wrote to report it failed, and the answer to the request is now in question. The original error
still gets its response.

It is worth knowing what makes a renderer throw, since none of these look risky while you are
writing them:

```ts
onError(error, req) {
  const type = req.headers.accept.split(',')[0];  // no Accept header → throws
  ...
}
```

`onError` also renders the `404`, so a request to a path you never declared reaches it too — with
whatever headers the caller felt like sending.

### When even rendering fails (Node)

A few failures happen after the point where errors become a response: a custom static resolver
that throws, a header value from your handler that Node refuses to write, or a stream that fails
before its first frame. On Node these no longer reach the process as an unhandled rejection. The
request listener catches them, logs them through `logger.error`, and:

- answers a fixed `500` with `connection: close` while the response is still writable, **without
  calling `onError`**, since your renderer may be what failed;
- destroys the socket once output has started, so the client sees a truncated reply rather than a
  complete-looking one.

No `request:end` is emitted for these requests ([observability](/docs/guides/observability/#requeststart-and-requestend-always-come-in-pairs)).
Deno, Bun and the edge were never affected: they receive `app.fetch`'s promise, and the runtime
answers a rejection with a `500` itself.
