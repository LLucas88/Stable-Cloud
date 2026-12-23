<div align="center">

<img src="./public/favicon.svg" width="80" alt="Stable Cloud">

# Stable Cloud

**Multi-account AI gateway and usage console**

*Trace a model call from the account that sent it to the quota reserved and the charge recorded after a disconnect.*

[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](./lib/server/gateway.ts)
[![React](https://img.shields.io/badge/React-19-20232A?logo=react)](./app/admin)
[![Node.js](https://img.shields.io/badge/Node.js-24-417E38?logo=nodedotjs&logoColor=white)](./tests)
[![SQLite](https://img.shields.io/badge/SQLite-003B57?logo=sqlite)](./runtime/sqlite-d1.mjs)

[简体中文](./README.md) · **English**

[Features](#features) · [Console](#console) · [Architecture](#architecture) · [Run the tests](#quick-start)

</div>

---

## 🎯 Who pays when a stream disconnects?

A client can lose the connection after the provider has already generated tokens. Retrying may start a second generation. Refunding the reservation immediately may hide a real cost.

Stable Cloud tracks **response recovery** separately from **cost confirmation**. A client can look up a recoverable response by request ID. If usage cannot be confirmed, the gateway can flag the call as `uncertain` for an administrator to review. Both paths refer to the same request.

<a name="features"></a>

## ✨ Core features

### 01｜Detect retries before dispatch

The [gateway](./lib/server/gateway.ts) requires an `Idempotency-Key` for Chat Completions and Responses. The [quota module](./lib/server/quota.ts) looks up the key within the account and compares request fingerprints. Both duplicate cases return HTTP 409, with distinct recovery steps.

| Same account and key | Error code | Client action |
| --- | --- | --- |
| Same fingerprint | `idempotent_replay` | Check the original request state before retrying |
| Different fingerprint | `idempotency_conflict` | Review the payload and use a fresh key for a new task |

### 02｜Recover a response after a disconnect

For `POST /v1/responses`, set `stream: true` and send `X-Stable-Response-Recovery: 1` to opt in. Query the original request with `GET /v1/responses/{id}`.

The [recovery module](./lib/server/response-recovery.ts) checks account ownership and encrypts cached content. Recovery has a 1 MiB size limit and a 10-minute retention window. After expiry, some requests can still return `pending_confirmation`. The charge remains open even when the response body is gone.

### 03｜Separate reserved funds from confirmed spend

Before dispatch, the gateway records the quota bucket, price version and estimated cost. Confirmed usage settles at the actual amount. Cancellation before dispatch can release the reservation. For ambiguous outcomes, an administrator can record the amount and a note in the [reconciliation view](./app/admin/reconciliation/page.tsx). Historical usage retains the original quota currency across model price changes.

<a name="console"></a>

## 🧭 Admin console

| View | Question it answers |
| --- | --- |
| [Accounts](./app/admin/accounts/page.tsx) | Which accounts need a quota adjustment or renewal? |
| [Models](./app/admin/models/page.tsx) | Which models and prices are configured? |
| [Usage](./app/admin/usage/page.tsx) | How much did each account use during a given period? |
| [Reconciliation](./app/admin/reconciliation/page.tsx) | Which calls still need a confirmed charge? |

<a name="architecture"></a>

## 🏗️ Architecture

```mermaid
flowchart LR
  C[API client] --> G[Model gateway]
  G --> P[OpenAI / DeepSeek]
  G --> Q[Quota ledger]
  G --> R[Response recovery]
  A[React admin console] --> B[Admin API]
  B --> Q
  Q --> D[(D1 API / SQLite)]
  R --> D
```

- **Login isolation.** The [client](./app/api/auth/login/route.ts) and [admin console](./app/api/web/auth/login/route.ts) track failed attempts by account and IP separately. A successful login on one route leaves failures on the other intact.
- **Storage adapter.** [Vite](./vite.config.ts) maps the Workers environment to a [Node.js runtime](./runtime/node-env.mjs). A [SQLite adapter](./runtime/sqlite-d1.mjs) provides the D1-style database interface locally.

<a name="quick-start"></a>

## 🧪 Run the tests

With Node.js 24, run the following from the repository root. The tests use local fixtures and require no provider API key.

```bash
node --test tests/*.test.ts tests/login-isolation.test.mjs
```

Three useful starting points are [login isolation](./tests/login-isolation.test.mjs), [transaction rollback when a price write fails](./tests/rollout-usd-credit.test.ts) and [keeping token-count failover away from generation traffic](./tests/openai-count-egress.test.ts).

> **Running the full service**  
> The [local runtime](./runtime/node-env.mjs) requires an absolute path in `STABLE_DATABASE_PATH`. The script referenced by `db:migrate:local` is absent, and the [migration directory](./drizzle) contains only the response recovery migration. Running the service requires an initialized database and server configuration.
