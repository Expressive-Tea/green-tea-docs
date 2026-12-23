---
title: Official packages
description: "The official plugins, providers and steps: what each kind is, how to wire it into an app, and how to write your own provider or step base class."
---

The official catalogue has three kinds of package. Every one is on [JSR](https://jsr.io/@green-tea),
imports `@green-tea/core` as types only, and has a page on the [package listing](https://green-tea.expressive-tea.io/plugins/) with its
README, its versions and the runtimes it supports.

| Kind         | What you do with it                                                      | Lives for            |
| ------------ | ------------------------------------------------------------------------ | -------------------- |
| **plugin**   | Pass it to `createApp({ plugins })`                                      | The app              |
| **provider** | Extend the base class it exports and put your own `@Provider` on it      | The app, built at boot |
| **step**     | Extend the base class it exports and put your own `@Step` on it          | One request          |

A plugin is the only kind that can listen to the lifecycle bus, so tracing and metrics are plugins.
Everything else ships as a base class.

## The catalogue

| Package                                          | Kind     | What it does                                                                  |
| ------------------------------------------------ | -------- | ----------------------------------------------------------------------------- |
| [`@green-tea/env`](https://green-tea.expressive-tea.io/plugins/env/)                 | provider | Validates the environment with a Standard Schema at boot and publishes it typed |
| [`@green-tea/typeorm`](https://green-tea.expressive-tea.io/plugins/typeorm/)         | provider | A TypeORM DataSource and its repositories, opened at boot and closed with the app |
| [`@green-tea/idempotency`](https://green-tea.expressive-tea.io/plugins/idempotency/) | step     | The `Idempotency-Key` header: a retried write returns the first result       |
| [`@green-tea/jwt`](https://green-tea.expressive-tea.io/plugins/jwt/)                 | plugin   | Loads signing keys at boot and publishes a sign/verify registry               |
| [`@green-tea/rate-limit`](https://green-tea.expressive-tea.io/plugins/rate-limit/)   | plugin   | A per-request limiter with a branded `429`                                   |
| [`@green-tea/metrics`](https://green-tea.expressive-tea.io/plugins/metrics/)         | plugin   | Counts the lifecycle stream and renders the Prometheus text format            |
| [`@green-tea/otel`](https://green-tea.expressive-tea.io/plugins/otel/)               | plugin   | Request, step and mesh-call spans for OpenTelemetry, joined by `traceparent` |

Install any of them with `npx jsr add @green-tea/<name>` (or `deno add jsr:@green-tea/<name>`, or
`bunx jsr add @green-tea/<name>`). They are not on npmjs.org.

## Why providers and steps are base classes

A package could hand you a class that is already decorated. It doesn't, for two reasons.

- **The decorators would not reach your app.** Core keeps the metadata `@Provider` and `@Step`
  write under symbols local to its own module, and a package imports core as types only. A class
  decorated inside the package would be decorated by a different copy of core than the one
  running your app, or by none at all.
- **You keep control.** The token, the module the class lives in and its `needs` are yours, and
  every method is yours to override. There is nothing to configure that a subclass cannot change.

## Wiring the three kinds together

One app with all three: the configuration is validated at boot, the database is built from it,
a repository becomes a node, and order creation is idempotent.

```typescript
import { createApp, Module, Post, Provider, Route, Step, needs } from '@green-tea/core';
import { envProvider, type EnvOf } from '@green-tea/env';
import { repository, typeormProvider } from '@green-tea/typeorm';
import { idempotencyStep, type Idempotent } from '@green-tea/idempotency';
import { otel } from '@green-tea/otel';
import { DataSource, type Repository } from 'typeorm';
import { z } from 'zod';

const schema = z.object({ DATABASE_URL: z.url() });
type Config = EnvOf<typeof schema>;

@Provider({ provides: 'env' })
class Env extends envProvider({ schema }) {}

@Provider({ provides: 'db', needs: ['env'] })
class Db extends typeormProvider() {
  override create({ env }: { env: Config }) {
    return new DataSource({ type: 'postgres', url: env.DATABASE_URL, entities: [Order] });
  }
}

@Provider({ provides: 'orders', needs: ['db'] })
class Orders extends repository(Order, { provides: 'orders' }) {}

@Step({ provides: 'idempotency', needs: ['req'] })
class Idempotency extends idempotencyStep() {}

@Route('/orders')
class OrdersController {
  @Post('/')
  create(@needs('orders') orders: Repository<Order>, @needs('idempotency') once: Idempotent, @needs('body') body: NewOrder) {
    return once(() => orders.save(body));
  }
}

@Module({ mountpoint: '/', providers: [Env, Db, Orders], steps: [Idempotency], controllers: [OrdersController] })
class AppModule {}

const app = createApp({ modules: [AppModule], plugins: [otel()] });
```

`/__graph__` now shows `env → db → orders` and the idempotency step in front of `POST /orders`.
A missing `DATABASE_URL` fails `listen()` before the database is touched.

## The token is said twice

A base class returns its value under a token, as every provider and step does:
`{ db: dataSource }`. It cannot read the token from your decorator, so each factory takes a
`provides` option with a conventional default (`env`, `db`, `idempotency`), and
`repository()` requires one. Keep the two the same. If they differ, boot fails with core's own
message, naming the token it expected:

```text
provider 'config' failed: provider 'config' returned an object with 'env', but it must return an object holding what it provides: return { config: <value> }
```

## Writing your own

The same shape works for a package of your own, or for a base class you share between apps:

- Export a factory that takes options and returns a class with `provide(ctx)` (a provider) or
  `run(ctx)` (a step). `ctx` holds the tokens your decorator `needs`.
- Give the factory an explicit return type, an interface of the methods, so JSR can publish
  declarations for it.
- Take a `provides` option for the token you return, and throw an error that says what to add when
  a token you need is missing.
- A provider that opens something closes it in `dispose()`, which `app.close()` awaits.
- Import core as types only, and apply no decorator.
- Declare the kind in `package.json` as `"greenTea": { "kind": "provider" }`, and add
  `kind: provider` to your entry when you [list it](https://green-tea.expressive-tea.io/plugins/#contribute).

For plugins, see [Plugins](/docs/guides/plugins/).
