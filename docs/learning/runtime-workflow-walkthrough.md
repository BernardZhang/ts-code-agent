# 运行预算、工作流与代码修改走读

按下面三节完成推演、运行和复述。工程证据及缺口见[架构与验收记录](runtime-to-code-workflow.md)。学习掌握以学习者的推演和实际运行结果为准。

## 1. #29 一次模型请求的三道检查

从 [AgentRunner](../../packages/core/src/agent/runner.ts) 找到 buildContext、admit、settle 和 exceeded。画出模型请求与工具执行之间的顺序。ContextManager 先挑选本次可见消息，预算账本检查累计消耗，Provider 返回后再结算实耗。证据 ID 随原始工具消息进入模型请求，旧轮次摘录只提供重查线索。

```sh
pnpm exec vitest run packages/core/src/agent/runner-budget.test.ts
```

在测试的超额场景中，预算为 2，预计输入和输出各为 1，实际用量为输入 1、输出 2。先预测模型调用、工具调用和终态，再运行。把实际输出从 2 改成 1，并把工具替身改为返回确定结果。观察工具是否开始执行，以及下一次模型请求的预算判断。复述时还要说明估算缓存的生命周期，以及裁剪后为什么不能用旧证据推进计划。

## 2. 阶段 B 工作流、检查点与审批

沿 [WorkflowEngine](../../packages/core/src/workflow/engine.ts) 找到依赖检查、审批、记录进行中、执行、保存结果五个边界。

```sh
pnpm exec tsc -b apps/cli
pnpm exec tsx apps/cli/src/main.ts workflow-demo --ask-approval
pnpm exec vitest run packages/adapters/src/workflow/side-effect.test.ts
```

分别确认和拒绝分支，解释 denied 如何传播为 blocked。然后推演文件已经写入但检查点结算失败的情况。指出恢复时读取什么证据，为什么不能凭稳定键直接宣称操作成功，以及何时仍需人工对账。

## 3. 阶段 C 权限与候选交付

从临时 Git 仓库运行 `code-task` 并检查 Diff，再沿 [候选封存](../../packages/code-agent/src/candidate/seal-candidate.ts) 和 [交付门槛](../../packages/code-agent/src/candidate/delivery-gate.ts) 追踪生效条件。

可亲手改一条候选测试，把正确的 expectedBlob 换为另一个文件的 blob。预测候选引用、原始索引和工作区会是什么状态。复述一次完整链路，涵盖路径权限、Diff 测试、容器验证和批准写回，并解释为什么临时工作区通过独立断言仍不能证明真实容器隔离。
