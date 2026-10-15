# 04 数据、接口与迁移

状态：结构提案，不是已执行的数据库迁移。返回 [文档总览](README.md)。

## 1. 复用与新增

保留 `invites / sessions / projects / versions / usage`。现有版本内容和下载 ID 不改变，现有预算台账继续作为唯一 token 账本。

新增以下表；字段是首轮实现契约，具体 SQL 在实现阶段编写。

| 表                   | 关键字段                                                                                                                                                                                | 说明                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| workflow_branches    | id, project_id, name, source_node_id, source_checkpoint_id, source_turn_id, fork_basis, target_stage, seed_checkpoint_id, head_node_id, candidate_version_id, revision, archived_at     | 分支来历和自己的头节点                           |
| workflow_nodes       | id, project_id, branch_id, parent_id, edge_kind, stage, status, base_checkpoint_id, accepted_checkpoint_id, current_attempt_id, revision, created_at                                    | 树位置与已接受结果                               |
| workflow_checkpoints | id, project_id, payload_json, content_hash, schema_version, created_at                                                                                                                  | 不可变输入/输出上下文快照                        |
| workflow_artifacts   | id, project_id, node_id, attempt_id, kind, content_json_or_text, content_hash, dependency_json, schema_version                                                                          | 简报、设计、源码、检查报告、预览结果等不可变产物 |
| workflow_threads     | id, project_id, node_id, next_seq                                                                                                                                                       | 每个节点一个讨论线程                             |
| workflow_turns       | id, thread_id, seq, role, content, reply_to, status, proposal_json, context_checkpoint_id, operation_id                                                                                 | 按序消息和可执行提案；草稿不进入模型上下文       |
| workflow_operations  | id, project_id, branch_id, node_id, kind, status, stop_policy, pause_requested, repair_used, lease_epoch, request_key, request_hash, result_json, consumes_daily, quota_day, created_at | 推进、重试、聊天、分叉等幂等操作记录             |
| workflow_attempts    | id, operation_id, node_id, input_checkpoint_id, input_hash, protocol_version, model, run_id, ordinal, status, error_code, created_at, finished_at                                       | 每次执行尝试；本地步骤的 run_id 可为空           |
| workflow_approvals   | id, project_id, branch_id, node_id, artifact_id, kind, request_key, created_at                                                                                                          | 设计批准或用户预览确认，必须绑定产物             |
| workflow_events      | project_id, seq, type, branch_id, node_id, operation_id, data_json, created_at                                                                                                          | 项目级事件流，支持断线重放                       |
| workflow_adoptions   | id, project_id, from_version_id, to_version_id, baseline_revision, request_key, created_at                                                                                              | 项目当前作品切换记录                             |

projects 增加 `workflow_mode / workflow_schema_version / root_node_id / baseline_revision`。versions 增加可空的 `branch_id / source_node_id / source_artifact_id`，已有字段和旧记录保留。

已有 runs 增加可空的 `workflow_operation_id / node_id / attempt_id / kind`。v2 将一次模型调用记录为一个 run；节点内自动修复会新增 attempt/run，而非隐藏在同一个调用里。usage 继续通过 run_id 关联调用，旧账和新账统一求和，不能把两份账相加导致重复扣费。

根节点与历史导入节点使用只读的 `root / legacy` 类型，不冒充六个可执行阶段。所有新步骤的 targetStage 只允许固定的六阶段或服务端明确支持的修复入口。

本地检查、分叉和采用不制造零意义的模型 usage；需要计费的节点聊天也建立 run，并写入同一台账。

每日次数延续当前 UTC 口径：统计旧式 runs（workflow_operation_id 为空）加新流程中 consumes_daily=1 的 operations。不能再把新 operation 内的物理 runs 重复计数，项目迁移也不能重置当天已使用的旧额度。

v2 不能直接调用当前 Runner.execute 并仅在外面套节点：现有函数会自行写版本、覆盖 project.current_version、读取全项目聊天并在内部重试。应提取通用调用、预算和取消能力，交给阶段执行器提交节点产物；旧 Runner 仅供未升级项目使用。

## 2. 约束和一致性

- 所有被引用的 branch、node、checkpoint、artifact、thread、message 和 version 必须属于同一个 project，服务层和可实现的复合外键同时保证。
- 非根节点有一个不可变 parent_id；append 只引用已经存在的节点，不开放任意改父节点接口。
- `(project_id, request_key)` 对 workflow_operations 唯一。同一个键和相同参数返回原结果，不同参数返回 409，不复用旧结果。
- `(thread_id, seq)` 唯一，消息截断使用 seq，不能使用不稳定的客户端数组下标。
- 同项目最多一个处于 running/pausing 的模型 operation；此锁覆盖阶段之间的间隙。
- 现有 `one_active_run` 继续限制物理模型调用。统一获取锁的入口同时覆盖 v1 与 v2，不能由旧端点绕过。
- 保存版本的事务同时写入节点结果、branch.candidate_version_id、事件；采用事务单独更新项目当前作品和 baseline_revision。
- artifact 与 checkpoint 一旦被 attempt 或分支引用即只读。归档分支只是隐藏它，不级联删除共享祖先或产物。
- 只有运行状态和游标使用乐观修订号；日志、消息、已接受产物以追加为主。

代码中的裸 `INSERT INTO ... VALUES(...)` 应在添加新列前改为显式字段列表。现有 `runs`、`versions` 等依赖列顺序，直接 ALTER 后继续使用旧语句会造成插入失败。

## 3. 前端读取契约

建议新增 `/api/workflow/...` 命名空间，逐步替换前端的全项目单一聊天快照。

```json
{
  "project": { "id": "p1", "currentVersionId": "v1", "baselineRevision": 4 },
  "branches": [
    { "id": "b2", "name": "杂志风格", "headNodeId": "n8", "revision": 3 }
  ],
  "nodes": [
    {
      "id": "n8",
      "parentId": "n3",
      "branchId": "b2",
      "stage": "design",
      "edgeKind": "revision",
      "status": "succeeded",
      "acceptedCheckpointId": "cp8",
      "gate": "needs_design_approval"
    }
  ],
  "activeOperation": null,
  "lastEventSeq": 28,
  "hasMore": false
}
```

树快照只返回元信息。HTML、完整产物、节点讨论和尝试详情按需读取；不要把所有分支 HTML 塞进每次轮询响应。服务端提供项目根和关键路径，其余可按子树分页。

空项目第一次启用工作流时，创建只读根节点和空检查点。首次输入需求可通过分支创建接口从该根检查点建立默认分支，targetStage=brief，instruction 为用户需求，再由 advance 启动；不需要伪造任何历史产物。

## 4. 最小接口列表

所有接口沿用现有会话、Origin 校验和归属鉴权。下述参数不代表已存在端点。

| 方法与路径                              | 用途                       | 关键参数 / 约束                                                    |
| --------------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| GET /api/workflow/tree                  | 读取当前用户项目树         | 游标、parentId；返回 lastEventSeq                                  |
| GET /api/workflow/nodes/:id             | 节点、产物索引及尝试详情   | 必须同项目                                                         |
| GET /api/workflow/nodes/:id/messages    | 节点讨论及被冻结的祖先引用 | 分页；区分继承消息与本地消息                                       |
| POST /api/workflow/nodes/:id/messages   | 保存用户消息               | clientMessageId、文本；不默认调用模型                              |
| POST /api/workflow/nodes/:id/replies    | 针对截止消息请求 AI 回答   | throughTurnId、expectedThreadSeq、requestKey；获取模型执行位       |
| POST /api/workflow/branches             | 从节点/消息分叉            | 见下方分叉请求；只创建草稿                                         |
| POST /api/workflow/branches/:id/advance | 从头节点推进               | stopPolicy、expectedHeadNodeId、expectedBranchRevision、requestKey |
| POST /api/workflow/nodes/:id/retry      | 相同输入再次尝试           | failedAttemptId、expectedNodeRevision、requestKey                  |
| POST /api/workflow/operations/:id/pause | 当前步骤后暂停             | 幂等；不等于中断                                                   |
| POST /api/workflow/operations/:id/stop  | 中断当前调用               | 撤销提交资格后 abort；幂等                                         |
| POST /api/workflow/nodes/:id/approve    | 确认设计或预览             | artifactId、kind、expectedNodeRevision、requestKey                 |
| POST /api/workflow/versions/:id/adopt   | 采用已保存的方案           | expectedBaselineRevision、requestKey；项目必须空闲                 |
| GET /api/workflow/events                | 项目级事件                 | after 或 Last-Event-ID；持续校验会话                               |

保存用户消息和请求 AI 回答在 UI 上可以是一键操作，但服务端明确拆分，以便运行期间只保存消息而不排队扣费。“创建并运行”同样可由前端串联两个幂等请求；创建成功而启动失败时保留草稿，不重复创建。

review 的“确认并保存方案”可作为一个幂等复合操作：确认绑定确切产物后，创建并执行本地 deliver 节点，返回候选版本。它不自动采用该版本，也不再调用模型。设计确认只记录批准，是否推进由按钮明确表达并提交 advance 请求。

分叉请求例子：

```json
{
  "sourceNodeId": "n3",
  "basis": "output",
  "sourceCheckpointId": "cp3",
  "throughTurnId": "m12",
  "targetStage": "design",
  "name": "杂志风格",
  "instruction": "保留品牌信息，改为杂志式排版",
  "expectedSourceRevision": 2,
  "requestKey": "客户端生成的 UUID"
}
```

throughTurnId 为空时只继承检查点已经记录的线程边界，不自动包含源节点后来新增的消息。传入 proposalId 的扩展也必须验证提案来源和修改范围，不由模型输出任意文件、查询或执行命令。

## 5. 错误契约

返回稳定的机器错误码和中文说明。建议：

| 状态码 / code            | 含义                       | 前端处理                       |
| ------------------------ | -------------------------- | ------------------------------ |
| 409 HEAD_CHANGED         | 分支头已变化               | 刷新树，保留输入草稿           |
| 409 BASELINE_CHANGED     | 当前作品已被另一操作切换   | 显示新当前作品，让用户重新决定 |
| 409 PROJECT_BUSY         | 同项目有模型操作           | 可保存讨论或分支草稿，暂不执行 |
| 409 IDEMPOTENCY_CONFLICT | 相同请求键携带不同参数     | 不自动换键重试，提示刷新操作   |
| 422 INVALID_FORK_BASIS   | 选择了不存在或未完成的输出 | 引导使用输入快照               |
| 422 STALE_ARTIFACT       | 缺少匹配的新检查或确认     | 定位到需要重跑的步骤           |
| 429 QUOTA_EXCEEDED       | 次数或 token 额度不足      | 保留已完成节点，停止自动推进   |
| 503 MODEL_UNAVAILABLE    | 配置缺失或供应商不可用     | 展示真实原因，不伪造完成       |

跨项目资源一律返回不泄露存在性的 404。不要把 SQL 错误、原始供应商响应或密钥回传给用户。

## 6. 事件协议

事件类型包括 `branch.created / node.created / node.status_changed / attempt.started / attempt.finished / message.saved / reply.completed / approval.recorded / version.created / baseline.changed / operation.paused / operation.finished`。

事件 ID 使用项目内单调 seq。提交业务变化与事件在同一事务中完成；浏览器先获取一致快照和 lastEventSeq，再订阅大于该序号的事件，避免加载快照期间漏消息。

客户端按 seq 去重；发现无法补齐的事件范围就重新加载快照，不依靠模型文本猜状态。用户正在查看 B 时，A 的事件可以更新树上状态，不能自动抢走选中节点或输入草稿。

现有按 run 的 SSE 可继续服务旧流程。切到 v2 后使用项目流，不能只订阅“最新 run”，否则会丢失暂停、分叉和采用这些非模型事件。

## 7. 现有数据迁移

按项目开启功能，使用显式 schema 版本，不在每次服务启动时无条件重建历史。

1. 停止接收该项目新运行；等待完成或明确标记中断，先用现有在线备份命令备份。
2. 添加新表、索引与可空关联字段；先将现有插入语句改为显式列名，再启用新写入。
3. 创建项目根及“历史版本”只读分支。旧版本按已有 parent_id 关联导入节点，保持原 version ID、HTML、标题和需求不变。
4. 对无 parent 或父版本缺失的记录挂到项目根，标注缺失来源；不凭时间顺序伪造依赖。
5. `restored_from` 保留为来源引用，不作为第二个结构父节点。旧恢复版本只生成 restore/import 记录，不伪造模型阶段。
6. 原聊天保留在“历史对话”中。首个 v2 分支显式选取基线版本及有限历史说明，不自动把整段旧聊天当作需求事实。
7. 旧历史版本可查看、下载、按原规则恢复；不改源码而重新保存时，可使用明确标注的“历史网页复验”路径 check → review → deliver，不伪造 brief/design。如果要修改旧网页，先以旧需求摘要重新建立 brief/design，旧源码仅作为参考。
8. 迁移前后核对版本数量、HTML 内容哈希、原当前版本、邀请码归属和累计 usage 总额；事务成功才开启 workflow_mode。

已升级项目的旧生成入口返回明确的迁移提示，或由兼容适配器显式创建 v2 分支；不能让旧 Runner 继续悄悄覆盖项目当前作品。旧下载地址保持可用。

## 8. 回退与兼容

新流程开关关闭后，新表和产物仍保留只读访问，不能删除分支记录。若允许临时回到旧生成模式，必须明确选定一个版本作为线性基线；重新开启树后，新增线性版本按同样导入规则追加，不改写已有节点。

代码回退不等于数据库文件回滚。启用新写入后，不能通过直接替换旧备份抹掉用户之后产生的数据。首期优先采用应用功能开关回退，并保留下载和只读树访问。
