<div align="center">

<img src="./public/favicon.svg" width="80" alt="Stable Cloud">

# Stable Cloud

**多账号 AI 模型网关与用量管理后台**

*从一次模型调用出发，跟踪谁发起了请求、预留了多少额度，以及断流后该如何结算。*

[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)](./lib/server/gateway.ts)
[![React](https://img.shields.io/badge/React-19-20232A?logo=react)](./app/admin)
[![Node.js](https://img.shields.io/badge/Node.js-24-417E38?logo=nodedotjs&logoColor=white)](./tests)
[![SQLite](https://img.shields.io/badge/SQLite-003B57?logo=sqlite)](./runtime/sqlite-d1.mjs)

**简体中文** · [English](./README.en.md)

[核心能力](#features) · [管理后台](#console) · [系统架构](#architecture) · [快速验证](#quick-start)

</div>

---

## 🎯 模型已经开始生成，客户端却断线了，怎么算钱？

客户端没收到完整回答，上游却可能已经消耗了 Token。直接重发可能触发第二次生成，立即退回额度又可能漏记成本。

Stable Cloud 把**回答能否找回**和**费用能否确认**分开处理。客户端可以按请求 ID 查询可恢复的回答。网关拿不到可靠用量时，会把请求标为 `uncertain`，交给管理员核对。两条路径都能追溯到同一笔请求。

<a name="features"></a>

## ✨ 核心能力

### 01｜识别重试，避免重复发起生成

[网关](./lib/server/gateway.ts)要求 Chat Completions 和 Responses 请求携带 `Idempotency-Key`。[额度模块](./lib/server/quota.ts)按账号和键查找已有请求，并比较请求指纹。两种重复提交都会返回 HTTP 409，但客户端可以据此采取不同动作。

| 同一账号复用同一个键 | 错误码 | 客户端如何处理 |
| --- | --- | --- |
| 请求指纹相同 | `idempotent_replay` | 查看原请求状态，避免重复生成 |
| 请求指纹不同 | `idempotency_conflict` | 检查参数，确认为新任务后使用新键 |

### 02｜让断线后的回答有机会被找回

调用 `POST /v1/responses` 时，设置 `stream: true` 并发送 `X-Stable-Response-Recovery: 1` 即可开启恢复。客户端可通过 `GET /v1/responses/{id}` 查询原请求。

[恢复模块](./lib/server/response-recovery.ts)按账号校验归属，加密保存可恢复内容，设置 1 MiB 大小上限和 10 分钟保留期。缓存过期后，部分待核对请求仍可返回 `pending_confirmation`。这表示费用仍待确认，不保证还能取回正文。

### 03｜把预留金额和实际支出分开

请求发出前记录额度桶、价格版本和预估金额。用量确认后按实际金额结算。若请求在发送前取消，网关可释放预留。对于结果不明的请求，管理员可在[对账页](./app/admin/reconciliation/page.tsx)补录实际金额和说明。历史用量沿用原额度的币种，便于在模型调价后核查旧账。

<a name="console"></a>

## 🧭 管理后台

| 入口 | 可以回答的问题 |
| --- | --- |
| [账号](./app/admin/accounts/page.tsx) | 哪些账号需要调整或续期额度？ |
| [模型](./app/admin/models/page.tsx) | 当前配置了哪些模型和价格？ |
| [用量](./app/admin/usage/page.tsx) | 指定时间段内，各账号用了多少额度？ |
| [对账](./app/admin/reconciliation/page.tsx) | 哪些请求还缺少可靠的费用记录？ |

<a name="architecture"></a>

## 🏗️ 系统架构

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

- **登录隔离**：[客户端登录](./app/api/auth/login/route.ts)与[管理端登录](./app/api/web/auth/login/route.ts)分别跟踪账号和 IP 的失败次数。一端登录成功不会清空另一端的失败记录。
- **存储适配**：[Vite 配置](./vite.config.ts)将 Workers 环境映射到 [Node.js 运行时](./runtime/node-env.mjs)，通过 [SQLite 适配器](./runtime/sqlite-d1.mjs)在本地提供 D1 风格的数据库接口。

<a name="quick-start"></a>

## 🧪 快速验证

使用 Node.js 24，在仓库根目录运行以下命令。测试使用本地数据，无需上游 API 密钥。

```bash
node --test tests/*.test.ts tests/login-isolation.test.mjs
```

建议从三个测试读起，分别验证[跨入口登录隔离](./tests/login-isolation.test.mjs)、[价格写入失败时的事务回滚](./tests/rollout-usd-credit.test.ts)和[计数请求的备用线路不会影响生成请求](./tests/openai-count-egress.test.ts)。

> **本地启动限制**  
> [本地运行时](./runtime/node-env.mjs)要求 `STABLE_DATABASE_PATH` 指向绝对路径。当前仓库缺少 `db:migrate:local` 引用的迁移脚本，[迁移目录](./drizzle)也仅包含响应恢复迁移。启动完整服务还需要已初始化的数据库和服务端配置。
