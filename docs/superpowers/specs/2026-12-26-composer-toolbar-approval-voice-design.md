# 发送消息区域优化与功能扩展方案（Codex 执行交接文档）

> 状态：已确认方案方向，待 Codex 按本文档分阶段实施。  
> 分支：`codex/workbench-turns`（当前工作区存在大量未提交改动，**严禁覆盖或回退**现有改动）。  
> 参考设计约束：[2026-12-25-codex-layout-file-explorer-design.md](./2026-12-25-codex-layout-file-explorer-design.md) 与仓库根目录 `AGENTS.md`。

---

## 1. 背景与已确认决策

围绕对话页底部发送消息区域（`WebConversationPage` + `PromptInput`）进行布局整理与三项能力扩展：

1. **左下角 `+` 菜单（先占位）**：提供「引用文件（`@`）」以及可扩展的占位指令入口，如 **目标（`/goal`）**、**计划（`/plan`）**。
2. **审批权限选择器**：四档权限切换——**手动审批** / **自动审批** / **完全访问** / **自定义**（参考 Codex / Trae CN 规则式自定义评估与设计）。
3. **语音能力（核心重点）**：**跨平台（macOS + Windows）**、**100% 免费、零付费 API/Key**，已确认采用 **方案 A（Node 端本地 ONNX Whisper + 前端语音闭环）**：
   - **麦克风按钮（`🎙`）**：听写模式——录音并显示实时声波动画，停止后转写并填入输入框，由用户确认/编辑后发送。
   - **声波按钮（`〰`）**：连续语音对话模式——说话 → 静音自动断句（VAD）→ 自动转写并发送 → 监听助手回复完成 → 浏览器/Electron 免费本地 TTS（`window.speechSynthesis`）自动朗读 → 朗读结束自动继续聆听（支持随时打断、静音、退出）。

### 目标布局示意

```text
+------------------------------------------------------------------------------+
| [🎙 正在聆听… ▁▃▆█▄▂  00:04]  [静音朗读] [结束语音]     ← 语音激活态展开条   |
| [@file.ts ×]                                                                 |
| 输入问题或修改要求，输入 @ 可引用工作区文件…                                  |
|                                                                              |
| [+] [自动审批 ⌃]                                    [模型 ▾] [🎙] [〰] [↑]   |
+------------------------------------------------------------------------------+
```

---

## 2. 仓库现状与关键工程约束（Codex 必读）

以下是基于当前代码库核实的事实，实施时必须遵守：

| 模块 | 现状 | 对本次实施的约束 |
| --- | --- | --- |
| 分支与未提交改动 | `codex/workbench-turns` 上有大量未提交修改与新增文件 | 保留全部现有改动，仅修改与本任务直接相关的文件 |
| 严格 CSP | [desktop.ts](../../../apps/agent-host/src/desktop.ts) 设置 `default-src 'none'; script-src 'self'; style-src 'self'; ...` | **禁止** DOM 内联 `style` 属性；**禁止**在渲染进程加载远程 WASM 或远程模型 |
| 请求体大小限制 | [desktop.ts](../../../apps/agent-host/src/desktop.ts)、[desktop-host-protocol.ts](../../../apps/agent-host/src/desktop-host-protocol.ts)、[local-http.ts](../../../apps/agent-host/src/local-http.ts)、[conversation-client.ts](../../../apps/agent-host/web/api/conversation-client.ts) 均对普通请求强制 `HOST_REQUEST_BODY_LIMIT`（32 KiB） | 音频转写负载远超 32 KiB（16kHz Int16 PCM 约 32 KB/s，10 秒约 320 KB）。**必须为语音接口单独放行专用体积上限或独立路由/IPC 通道**，不得直接调大普通 JSON 接口的 32 KiB 限制 |
| Electron 媒体权限 | [desktop.ts](../../../apps/agent-host/src/desktop.ts) 已放开同源 `media` 权限检查与请求 | 可直接复用麦克风采集，但仍需处理拒绝/不可用降级 |
| 现有频谱分析 | [use-audio-spectrum.ts](../../../apps/agent-host/web/features/conversation/use-audio-spectrum.ts) 已实现 Web Audio FFT 对数频段与 `data-audio-level` 驱动 | 语音波形动画尽量复用其工具函数，避免重复造轮子与内联样式 |
| 会话执行模式 | [shared-contract.ts](../../../apps/agent-host/src/shared-contract.ts) 仅定义 `ExecutionMode.ISOLATED_REVIEW` / `ExecutionMode.DIRECT`；[conversation-service.ts](../../../apps/agent-host/src/conversations/conversation-service.ts) 仅处理 `ActionKind.AUTHORIZE` / `DECLINE` 与 `GrantScope.ONCE` / `PROJECT` | 新增的「四档审批策略」不得静默绕过 `ExecutionMode.ISOLATED_REVIEW` 边界；策略作用范围必须在 UI 上诚实呈现 |
| 代码约定（`AGENTS.md`） | 禁止散落裸字符串作为状态/模式/角色/事件/错误码；外部输入 `unknown` + Zod 校验；`AbortSignal` 贯穿异步；运行产物写入 `.agent/`；默认测试不访问真实网络/模型 | 所有新增枚举、协议 schema、错误码均集中定义并导出复用；Whisper 模型缓存到 `.agent/models/` |

---

## 3. 功能详细设计

### 3.1 模块一：左下角 `+` 快捷菜单（占位优先）

**交互与外观**：
- 位于底部工具栏最左侧，图标按钮（`Plus`），hover tooltip：`添加文件及更多`。
- 点击弹出菜单（支持 `Escape` 关闭、方向键切换、`aria-haspopup="menu"` / `aria-expanded` / 点击外部关闭）。

**菜单项设计（可扩展注册表）**：
在前端定义统一枚举与菜单项清单（禁止在 JSX 中硬编码散落字符串）：

```ts
export enum ComposerMenuItemId {
  REFERENCE_FILE = 'reference_file',
  GOAL = 'goal',
  PLAN = 'plan',
}
```

| 菜单项 | 说明 | 行为 |
| --- | --- | --- |
| 引用文件（`@`） | 立即生效 | 在输入框末尾插入 `@`（若前面非空白则补空格）并聚焦，触发已有 `@` 文件建议弹窗 |
| 目标（`/goal`） | 占位（标注「即将支持」或「占位」） | 插入 `/goal ` 前缀到输入框并聚焦；不改动后端 TurnIntent 契约 |
| 计划（`/plan`） | 占位（标注「即将支持」或「占位」） | 插入 `/plan ` 前缀到输入框并聚焦；不改动后端 TurnIntent 契约 |

**扩展性要求**：
- 用数组配置注册 `id`、`label`、`description`、`icon`、`badge`（可选）、`action`，后续新增技能/附件/MCP 工具时只需追加配置项。

---

### 3.2 模块二：审批权限选择器（含「自定义」Codex / Trae CN 方案评估）

#### 3.2.1 四档权限模型

定义统一枚举（建议放在 `apps/agent-host/src/shared-contract.ts` 或 `apps/agent-host/src/conversations/contract.ts`，供前后端共用）：

```ts
export enum ApprovalMode {
  MANUAL = 'manual',
  AUTO = 'auto',
  FULL_ACCESS = 'full_access',
  CUSTOM = 'custom',
}
```

| 档位 | UI 标题 | 副标题说明 | 运行时语义 |
| --- | --- | --- | --- |
| `MANUAL` | 手动审批 | 重要操作由你确认 | 保持现状：遇到 `AUTHORIZATION` 等待项时由用户手动点「仅本次允许 / 本项目允许 / 拒绝」 |
| `AUTO` | 自动审批 | 由规则与安全审核判断，必要时再询问你 | 仅对明确安全/低风险的命令（或通过规则匹配的 `allow` 项）自动触发 `ActionKind.AUTHORIZE`（`GrantScope.ONCE`）；高风险或未知命令仍弹窗询问用户 |
| `FULL_ACCESS` | 完全访问 | 不经审批，直接在本机运行 | 仅在用户显式开启且二次提示确认后，对 `AUTHORIZATION` 等待项自动 `AUTHORIZE`；**UI 需用醒目警示色标识**（参考截图橙色盾牌图标） |
| `CUSTOM` | 自定义 | 通过配置文件或规则设置审批策略 | 按用户/项目级规则集（`allow` / `ask` / `deny`）逐项匹配决定放行、询问或直接拒绝 |

> **关键边界说明（不静默越权）**：  
> 当前会话如果处于 `ExecutionMode.ISOLATED_REVIEW`，后端本身处于隔离审阅模式；切换为「自动审批 / 完全访问」**不会**强行修改已有会话的 `executionMode`，也不会跳过人工「批准交付」到工作区的安全门槛。UI 上应在弹层底部或提示文字中说明当前会话的实际执行边界（如 `隔离审阅` 下仍需审阅后交付）。

#### 3.2.2 「自定义」模式评估：Codex 风格 vs Trae CN 风格

| 对比维度 | Codex CLI 风格（规则文件） | Trae CN 风格（分类开关 + 白/黑名单） |
| --- | --- | --- |
| 配置载体 | 本地/项目配置文件（如 `.agent/approval-rules.json`），支持版本控制与复用 | 可视化面板内的权限项开关与命令白/黑名单列表 |
| 表达能力 | 精细：按命令前缀 `argv`、工作区相对路径、风险动作类型分别配置 `allow` / `ask` / `deny` | 直观：用户不用写规则就能勾选「自动允许只读命令 / 自动允许测试命令 / 拒绝破坏性命令」 |
| 维护成本 | 中（需要 rule parser、校验与测试） | 低（UI 表单直接序列化为 JSON） |
| 安全性 | 高（默认 `deny > ask > allow`，兜底 `ask`） | 高（同样遵循拒绝优先与最小权限） |

**推荐落地设计（融合两者优点，分步实现）**：
1. **统一规则 Schema（Codex 风格为内核）**：用 Zod 严格校验的规则 JSON（默认存于本地用户状态或项目 `.agent/approval-rules.json`），**优先级固定为 `deny > ask > allow`，未命中默认 `ask`**：
   ```ts
   export enum ApprovalDecision {
     ALLOW = 'allow',
     ASK = 'ask',
     DENY = 'deny',
   }

   export enum ApprovalRuleKind {
     COMMAND_PREFIX = 'command_prefix',
     CHANNEL = 'channel',
   }

   export const approvalRuleSchema = z.strictObject({
     id: z.string().min(1).max(64),
     kind: z.enum(ApprovalRuleKind),
     // command_prefix: 按 argv 前缀逐项精确匹配（如 ["pnpm", "test"]）
     // channel: 匹配 ValidationChannel（static / local_sandbox / docker）
     pattern: z.union([
       z.array(z.string().min(1).max(128)).min(1).max(8),
       z.enum(ValidationChannel),
     ]),
     decision: z.enum(ApprovalDecision),
     note: z.string().max(200).optional(),
   });
   ```
2. **第一版 UI（最小闭环，兼顾 Trae CN 易用性）**：
   - 审批权限弹层中点击「自定义」选中该模式，并展开/弹出紧凑配置视图，提供：
     - 常见**预设规则快捷开关**（例如：允许 `pnpm test` / `pnpm typecheck` / `pnpm lint`、禁止 `rm -rf` 等高危前缀）；
     - **自定义规则增删列表**（argv 前缀 + `允许 / 询问 / 拒绝`）；
     - 规则保存在前端/本地状态 store（后续可平滑迁移到后端读写 `.agent/approval-rules.json`）。
3. **自动执行安全护栏**：
   - 任何涉及 `ActionKind.AUTHORIZE` 的自动派发，必须在 **纯函数评估器**（如 `evaluateApprovalPolicy(mode, rules, challenge)`）中完成，且与 UI 组件解耦、配套完整单元测试。
   - 同一 `challengeId` 只自动触发一次（防死循环/重复提交）。
   - `DENY` 命中时自动派发 `ActionKind.DECLINE` 并在会话内给出清晰的拒绝原因提示。
   - `AUTO` 模式内置保守白名单（仅安全测试/只读/检查类 argv 前缀），未知命令一律回落为 `ASK`；`FULL_ACCESS` 切换到该档位时需显式确认提示。
   - 策略切换偏好通过独立 Zustand store 持久化到 `localStorage`（参考 `model-preference-store.ts`）。

---

### 3.3 模块三：跨平台免费语音能力（核心重点）

#### 3.3.1 总体架构（方案 A）

```text
[浏览器 / Electron 渲染进程]
  ├── 音频采集（AudioContext / ScriptProcessor 或 AudioWorklet -> 16kHz 单声道 Int16/Float32 PCM）
  ├── 实时波形与 VAD 静音检测（复用 use-audio-spectrum 工具 + RMS 能量阈值断句）
  ├── 状态机（听写 Dictation / 连续对话 VoiceChat）
  └── 免费本地 TTS 朗读（window.speechSynthesis，跨 macOS / Windows 原生免费）
          │
          ▼  POST /api/speech/transcribe（独立体积上限，如 10 MiB / 最长 60 秒）
             + 可选 GET /api/speech/status（返回模型下载/就绪状态）
[agent-host 本地 Node 进程]
  ├── SpeechProvider 接口（便于测试 mock 与未来扩展其他本地引擎）
  ├── WhisperLocalProvider（@huggingface/transformers，quantized whisper-base）
  │     └── 模型首次使用时下载并缓存至 .agent/models/，之后完全离线
  └── desktop.ts / desktop-host-protocol.ts / local-http.ts 专用语音路由透传
```

#### 3.3.2 跨平台兼容性说明

- **macOS & Windows**：`@huggingface/transformers` 基于 ONNX Runtime Node，两平台一套代码运行；无需 `swiftc`、`Speech.framework` 或付费 API Key。
- **TTS 朗读**：`window.speechSynthesis` 在 macOS / Windows 的 Electron 和主流浏览器均原生免费可用（优先选择中文/与回复语言匹配的本地音色，无可用音色时静默跳过并提示）。
- **模型缓存与隐私**：
  - 缓存目录：`.agent/models/`（已在 `.gitignore` 中忽略）。
  - 音频**仅在本地回环/IPC 中处理**，不上传任何第三方云服务，不落盘永久保存（转写完毕即释放内存缓冲）。
  - 首次点击语音功能时若模型尚未就绪，前端显示明确的状态提示（如「正在首次下载免费离线语音模型（约 75MB），完成后可离线使用…」），避免用户以为卡死。
- **可测试性**：通过 `SpeechProvider` 抽象注入；默认 Vitest 单测和集成测试**严禁**触发真实模型下载或推理，全部使用 Fake `SpeechProvider`。

#### 3.3.3 后端接口与安全边界

在 `apps/agent-host/src/speech/` 下新建独立模块（建议拆分）：
- `speech-contract.ts`：定义枚举、常量、Zod schema 与错误码。
  ```ts
  export enum SpeechEngineStatus {
    UNINITIALIZED = 'uninitialized',
    LOADING = 'loading',
    READY = 'ready',
    UNAVAILABLE = 'unavailable',
    ERROR = 'error',
  }

  export enum SpeechErrorCode {
    INVALID_AUDIO = 'invalid_audio',
    TOO_LARGE = 'too_large',
    TOO_LONG = 'too_long',
    BUSY = 'busy',
    MODEL_UNAVAILABLE = 'model_unavailable',
    CANCELLED = 'cancelled',
    TRANSCRIBE_FAILED = 'transcribe_failed',
  }

  export const SPEECH_SAMPLE_RATE = 16_000;
  export const SPEECH_MAX_DURATION_SECONDS = 60;
  // Base64 编码后或二进制上传的专用上限（独立于 HOST_REQUEST_BODY_LIMIT = 32 KiB）
  export const SPEECH_MAX_AUDIO_BYTES = 10 * 1024 * 1024;
  ```
- `speech-provider.ts`：`SpeechProvider` 接口（`status()`、`transcribe(pcmFloat32, options: { language?, signal? })`、`dispose()`）。
- `whisper-provider.ts`：基于 `@huggingface/transformers` 的懒加载实现（默认模型 `onnx-community/whisper-base` 或 `Xenova/whisper-base` 量化版，选型时确认中文识别质量与体积平衡；并发请求用简单队列或 `BUSY` 互斥，避免同时加载两份模型或 CPU 打满）。
- **路由与 IPC**：
  - `GET /api/speech/status` → 返回引擎状态、当前模型 ID、下载/加载进度（如可获取）。
  - `POST /api/speech/transcribe` → 接收 16kHz 单声道 PCM（WAV 或原始 PCM base64 JSON，按 `SPEECH_MAX_AUDIO_BYTES` 单独校验）+ 可选 `language`（默认 `'zh'` / `'auto'`），返回 `{ text, elapsedMs }`。
  - 同步更新：
    - `apps/agent-host/src/conversations/desktop-routes.ts`（或新增 `isSpeechRoute` 判断）；
    - `apps/agent-host/src/desktop.ts`（放行语音路由与专用体积上限）；
    - `apps/agent-host/src/desktop-host-protocol.ts`（仅对语音转写消息使用 `SPEECH_MAX_AUDIO_BYTES`，其他请求保持 32 KiB）；
    - `apps/agent-host/src/local-http.ts`（同样仅对 `/api/speech/transcribe` 使用专用上限，并保持 Origin/Host/CSRF 校验）；
    - `apps/agent-host/src/task-host.ts`（挂载语音路由，并在 `close()` 时释放 provider 资源）。
  - 全链路透传 `AbortSignal`：用户取消录音或关闭页面时，能中止正在进行的转写请求。

#### 3.3.4 前端采集与语音状态机

建议在 `apps/agent-host/web/features/conversation/` 下新增：
- `speech-client.ts`：封装 `getStatus()` 与 `transcribe(audio, signal)`，复用 `HostTransport`（注意绕过 `conversation-client.ts` 中的 32 KiB 拦截）。
- `audio-recorder.ts`：
  - 使用 `AudioContext` 采集麦克风流，下采样至 `16_000 Hz` 单声道 `Float32Array`，结束时编码为标准 WAV（16-bit PCM）。
  - 提供轻量 RMS 音量采样，用于实时声波条驱动（通过 `data-audio-level` 控制 CSS 高度，严守零内联样式）以及 **VAD 静音断句**（说话起音后，持续静音约 `1500ms` 自动触发本段结束；设置最短有效语音时长如 `350ms` 过滤杂音；达到 `60s` 上限自动分段）。
- `use-voice-input.ts`：统一状态机 Hook。
  ```ts
  export enum VoiceMode {
    IDLE = 'idle',
    DICTATION = 'dictation',
    VOICE_CHAT = 'voice_chat',
  }

  export enum VoicePhase {
    IDLE = 'idle',
    LOADING_MODEL = 'loading_model',
    LISTENING = 'listening',
    TRANSCRIBING = 'transcribing',
    SENDING = 'sending',
    SPEAKING = 'speaking',
    ERROR = 'error',
  }
  ```
- **TTS 朗读辅助 `tts-player.ts`**：
  - 封装 `window.speechSynthesis`；朗读前清洗 Markdown 符号与大段代码块（如将代码块替换为简短口语提示「已输出一段代码」，避免逐字读出符号）。
  - 支持 `speak(text, { onEnd, onError })`、`stop()` 与静音开关。
  - 在 `VOICE_CHAT` 模式下：监听当前 Turn 状态变为 `COMPLETED` 后自动提取本轮助手回复文本朗读，朗读完成自动回到 `LISTENING`。

#### 3.3.5 两个按钮的交互细节

1. **麦克风按钮（`Mic`）— 听写模式**：
   - `IDLE` 点击 → 进入 `DICTATION` + `LISTENING`，输入框上方展开紧凑状态条（波形 + 计时 + 取消/完成按钮）。
   - 再次点击麦克风或点击「完成」→ 进入 `TRANSCRIBING` → 转写文本插入输入框当前光标处（或末尾，不覆盖已有草稿），自动回到 `IDLE` 并聚焦输入框。
   - 若正在 `VOICE_CHAT` 时点击麦克风，可切换回听写或提示先结束语音对话。
   - 正在运行 Turn（`active`）或离线未连接时允许听写填入草稿，不强行禁用录音。

2. **声波按钮（`AudioLines`）— 连续语音对话模式**：
   - `IDLE` 点击 → 进入 `VOICE_CHAT` + `LISTENING`（首次自动检查/预热模型）。
   - 检测到有效说话并静音约 `1.5s` → `TRANSCRIBING` → 识别到非空文本后自动调用发送逻辑（`SENDING`）→ 若当前仍在 `active` 或无文本，则跳过并回到 `LISTENING`。
   - 助手回复完成 → 自动朗读（`SPEAKING`）；朗读期间提供「打断并说话」「静音朗读」「结束语音」按钮。
   - 再次点击声波按钮或「结束语音」→ 立即停止麦克风采集、中止在途转写请求、停止 TTS 朗读，回到 `IDLE`。

---

## 4. 涉及文件清单（建议范围）

### 新增文件
- `apps/agent-host/src/speech/speech-contract.ts`
- `apps/agent-host/src/speech/speech-provider.ts`
- `apps/agent-host/src/speech/whisper-provider.ts`
- `apps/agent-host/src/speech/speech-routes.ts`
- `apps/agent-host/src/speech/speech.test.ts`
- `apps/agent-host/web/stores/approval-policy-store.ts`
- `apps/agent-host/web/features/conversation/approval-policy.ts`（纯函数评估器 + 默认预设规则）
- `apps/agent-host/web/features/conversation/approval-policy.test.ts`
- `apps/agent-host/web/features/conversation/ApprovalModeSelector.tsx`
- `apps/agent-host/web/features/conversation/ComposerPlusMenu.tsx`
- `apps/agent-host/web/features/conversation/speech-client.ts`
- `apps/agent-host/web/features/conversation/audio-recorder.ts`
- `apps/agent-host/web/features/conversation/tts-player.ts`
- `apps/agent-host/web/features/conversation/use-voice-input.ts`
- `apps/agent-host/web/features/conversation/voice-input.test.tsx`

### 修改文件
- `apps/agent-host/package.json`（新增 `@huggingface/transformers` 依赖）
- `apps/agent-host/src/shared-contract.ts`（导出 `ApprovalMode` 等共享枚举，若需要跨前后端复用）
- `apps/agent-host/src/task-host.ts`（挂载语音路由、生命周期 `dispose`）
- `apps/agent-host/src/local-http.ts`（语音路由专用体积上限与鉴权）
- `apps/agent-host/src/desktop.ts`（语音 IPC 路由白名单与专用体积上限）
- `apps/agent-host/src/desktop-host-protocol.ts`（语音消息专用体积上限）
- `apps/agent-host/src/conversations/desktop-routes.ts`（或拆分导出语音路由校验）
- `apps/agent-host/web/components/ai-elements/prompt-input.tsx`（可选支持顶部状态插槽，保持现有 API 兼容）
- `apps/agent-host/web/features/conversation/WebConversationPage.tsx`（装配 `+` 菜单、审批权限选择器、语音按钮、语音状态条与自动审批联动）
- `apps/agent-host/web/stores/index.ts`（导出新 store）
- `apps/agent-host/web/features/conversation/conversation.test.tsx`（更新/补充发送区交互测试）

---

## 5. 推荐实施顺序（分阶段交付）

1. **阶段 1：发送区工具栏与 `+` 占位菜单**
   - 重排 `WebConversationPage` 输入区 footer（左：`+`、审批权限占位位；右：模型选择、语音占位位、发送/停止按钮）。
   - 完成 `ComposerPlusMenu`（`@` 引用、`/goal`、`/plan` 占位）。
2. **阶段 2：审批权限四档选择器 + 自定义规则评估器**
   - 实现 `approval-policy.ts` 纯函数与 `approval-policy.test.ts`（覆盖 `deny > ask > allow`、默认 `ask`、`AUTO` 保守白名单、`FULL_ACCESS` 行为）。
   - 实现 `approval-policy-store.ts` 与 `ApprovalModeSelector.tsx`（含「自定义」规则配置界面）。
   - 在 `WebConversationPage` 接入安全单次自动授权/拒绝触发与边界提示。
3. **阶段 3：后端免费离线语音引擎（方案 A）**
   - 安装 `@huggingface/transformers`，实现 `speech-contract`、`speech-provider`、`whisper-provider`、`speech-routes`。
   - 打通 `task-host` / `local-http` / `desktop` / `desktop-host-protocol` 专用语音路由与体积上限。
   - 使用 Fake `SpeechProvider` 完成后端路由、超限、取消与错误处理单测。
4. **阶段 4：前端语音采集、听写与连续语音对话闭环**
   - 实现 `audio-recorder`、`speech-client`、`tts-player`、`use-voice-input`。
   - 接入麦克风（听写）与声波（连续语音对话）两个按钮与顶部状态条（严守零内联样式 CSP）。
   - 编写状态机、WAV 编码、VAD 断句、TTS 清洗、取消与错误降级测试。
5. **阶段 5：全量验证与收尾**
   - 确认所有测试与构建命令通过，并在交付说明中标注「未验证项」（如真实麦克风/真实 Whisper 模型下载与 Windows 实机测试若未执行需如实记录）。

---

## 6. 验收标准与验证命令

### 功能验收点
- [ ] 点击 `+` 打开菜单，选择 `@` 能触发文件引用，选择 `/goal` 与 `/plan` 能插入对应前缀。
- [ ] 审批权限选择器支持四档切换与本地持久化；「自定义」支持规则配置并遵循 `deny > ask > allow`、未命中默认 `ask`；`MANUAL` 行为与改造前一致；`ISOLATED_REVIEW` 边界清晰不静默越权。
- [ ] 点击麦克风进入听写，显示实时波形与计时，停止后将转写文本插入输入框且不丢失已有草稿。
- [ ] 点击声波进入连续语音对话，支持静音断句自动发送、回复完成后免费本地 TTS 自动朗读（过滤代码块与 Markdown 符号）、静音、打断和随时退出。
- [ ] 无麦克风权限、浏览器不支持、模型首次下载中、转写超限或失败时均有清晰提示，不阻塞普通文字聊天。
- [ ] 渲染进程 DOM 无任何内联 `style` 属性（满足严格 CSP）。
- [ ] 普通 API/IPC 请求仍受 32 KiB 限制保护；仅 `/api/speech/transcribe` 允许专用音频体积上限。

### 必跑检查命令
```bash
pnpm typecheck
pnpm --filter @ts-code-agent/agent-host typecheck:web
pnpm test
pnpm lint
pnpm format:check
pnpm build
pnpm --filter @ts-code-agent/agent-host build:web
```

> 默认测试必须全部离线通过（使用 Fake `SpeechProvider` 与 mock 音频/TTS）；真实 Whisper 模型下载与推理作为独立手工验证项记录模型 ID、首次下载耗时与本机转写耗时。
