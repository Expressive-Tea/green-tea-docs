---
title: Build your first TypeScript API
description: "Install @green-tea/core or scaffold with matcha, enable TypeScript decorators, and build your first API route with a provider and a request step."
---

## Scaffold it

The fastest path is [matcha](/docs/guides/cli/), Green Tea's CLI. It writes a project that runs on the first command — no wiring, no config:

```bash
matcha new my-api            # --runtime node (default) | deno | bun
cd my-api && matcha run
```

## Or install by hand

```bash
npm install @green-tea/core@rc reflect-metadata
# optional, only if you use them:
npm install ws       # WebSocket routes (@Ws) and mesh
npm install busboy   # multipart/form-data file uploads
```

[Green Tea website](https://green-tea.expressive-tea.io/) · [Source on GitHub](https://github.com/Expressive-Tea/green-tea) · [@green-tea/core on npm](https://www.npmjs.com/package/@green-tea/core)

Until the first stable release, release candidates publish under the npm `rc` dist-tag, and the
older betas stay on `beta`. Install with `@rc` explicitly: the day a stable ships, `latest` moves to it
and your installs stay on the channel you meant.

Green Tea runs on **Node ≥ 22, Deno, Bun, and the edge** — the same app, you only swap the entry point. This guide uses Node; see [runtimes](/docs/guides/runtimes/) for the others and for what the edge can't offer.

:::caution[Breaking in RC.1]
Up to 26.9.0-beta.2, `@green-tea/core` ran on Node 18 and 20. Both are end-of-life, so from RC.1
Node 22 is the minimum. If you deploy on Node 18 or 20, upgrade Node before you upgrade Green Tea.
:::

From RC.1 the public API is frozen: releases up to the first stable one are fixes only, with one
exception, [RC.4](/docs/whats-new/). See
[API stability](/docs/stability/) for what that covers and how deprecations work after stable.

Green Tea uses **legacy** TypeScript decorators. Enable them in your `tsconfig.json`:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "target": "es2020",
    "moduleResolution": "node"
  }
}
```

You do **not** need `emitDecoratorMetadata` — Green Tea records argument positions explicitly. See [Why legacy decorators](/docs/concepts/the-graph/#why-legacy-decorators) for the rationale.

## Your first app

A provider produces a value, a step transforms the request context, and a controller handler declares exactly what it needs:

```typescript
import {
  createApp, Provider, Step, Route, Get, Module,
  Unauthorized, needs, param,
} from '@green-tea/core';

@Provider({ provides: 'db' })
class Database {
  provide() {
    const users = { u1: { id: 'u1', name: 'Diego' } };
    return { db: { find: (token: string) => users[token] ?? null } };
  }
}

@Step({ provides: 'user', needs: ['db', 'req'] })
class Authenticate {
  run(ctx) {
    const user = ctx.db.find(ctx.req.headers['x-token']);
    if (!user) throw new Unauthorized('invalid token');   // cut the request
    return { user };                                       // continue
  }
}

@Route('/users')
class UserController {
  @Get('/:id')
  getUser(@needs('user') user, @param('id') id) {          // the signature IS the contract
    return { requested: id, you: user };
  }
}

@Module({ mountpoint: '/api', providers: [Database], steps: [Authenticate], controllers: [UserController] })
class ApiModule {}

const app = createApp({ modules: [ApiModule] });
console.log(app.explain('/api/users/:id')); // auditable: the ordered chain, with origins
await app.listen(3000); // rejects if the port is taken or a provider fails to boot
```

```bash
curl -H 'x-token: u1' http://localhost:3000/api/users/9
# {"requested":"9","you":{"id":"u1","name":"Diego"}}
```

The handler asked for `user` via `@needs('user')`. If nothing in the graph produced `user`, `createApp` would **throw at boot** with a "did you mean…" hint — you never serve `undefined`.

## Where to next

- [The dependency graph](/docs/concepts/the-graph/) — the mental model behind everything.
- [Dependency injection](/docs/guides/dependency-injection/) — providers, steps, and modules in depth.
- [Argument decorators](/docs/guides/arguments/) — everything a handler can inject.
- [Streaming & real-time](/docs/guides/streaming/) — SSE, WebSocket, and ndjson from one primitive.
