---
title: Roadmap
description: "What Green Tea has shipped and what's planned for core, mesh, and official plugins."
---

## Shipped

- Core runs on Node, Deno, Bun, and Cloudflare Workers. It includes TLS and wss on Node, secure
  response headers, CORS, request size limits, uploads, and Standard Schema validation.
- HTTP routing uses a radix index. Core supports HTML and static files, SSE, NDJSON, and duplex
  WebSockets, with graph introspection and correlated lifecycle events.
- RC.1 froze the public core API and added health probes, response compression, ETags, and cookies.
  RC.2 ships security fixes. [What's new](/docs/whats-new/)
- Experimental mesh ships remote steps and routes over explicitly configured links, with reconnect
  and route recovery. [Mesh guide](/docs/guides/mesh/)
- The official plugin collection includes JWT, rate limiting, and metrics.
  [Available plugins](/docs/guides/plugins/#write-one-publish-one)

## Next

- **First stable core release.** See the [API stability policy](/docs/stability/).
- **Mesh.** Planned work includes teacup support on the edge and more mesh observability. Mesh
  remains experimental and these plans may change.
- **Official plugins.** Continue developing the official plugin collection.

Unreleased mesh work on `develop` includes per-teacup identity and secret rotation, mutual TLS,
peer and RPC latency events, per-peer concurrency limits, parallel connections at boot, degraded
remote steps that recover when their teapot connects, cancellation and streaming across the hop,
and teapot pools with DNS discovery, load balancing, a retry for reads and `reconcile`.
