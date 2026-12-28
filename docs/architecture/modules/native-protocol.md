# 单一原生协议与核心所有权

Gateway 的业务端口是 src/codex/backend.ts。Gateway 通过 connectorOnlyBackend 把逻辑主机路由到 Connector；设备侧 CodexAppServerGateway 负责原生连接角色；AppServerCodexRunner 负责原生请求、通知与精确线程/轮次；daemon/remote-host/transport 只解决服务部署和连接。桌面和纯 CLI 的业务方法相同。自定义可执行文件名不决定是否创建私有核心。

## 安全事件与接续

AppServerCodexRunner 在执行连接接收 turn/moderationMetadata。只有当前活动轮次的结构化通知可进入临时缓存。同轮终态与通知的安全类别一致后，历史读取连接才可按原会话合并只读分类和临时选项。通知不会进入原始输出缓存。thread/fork 使用 beforeTurnId 排除失败轮，核对 forkedFromId、父子历史、项目与活动状态。turn/start 复用普通回执和撤权校验，标明 safety_recourse_follow_up。详见[原生接续](../safety-recourse.md)。

## 事实源和生命周期

### NATIVE-02.11 归档恢复及空闲卸载

群绑定保存主机与会话的对应关系，执行连接的订阅只在本次加载期间有效。收到归档、解归档、删除、关闭或未加载通知时，执行连接撤销对应会话的订阅标记。保留观察者、绑定、历史、权限来源和提交回执。重新加载后由当前观察者重新订阅，其他会话不受影响。

普通输入即使漏收通知，也要用原生读取校验订阅。仍在归档的会话不能提交。已解除归档但未加载时，先经原有冷恢复流程核对权限和来源，再向同一会话提交一次。已加载且订阅有效时沿用连接。最后写入前若订阅又失效，按未提交处理。原生调用发出后不靠错误码推断可重发，不复用旧消息试探服务。

原生核心保存线程、队列、目标、执行权限和运行事实。Connector 的主连接、元数据读连接、大历史读连接指向同一核心；读端口超时可以退休自身，但不停止执行核心。显式 stdio 是宿主拥有的私有连接，退出宿主会结束它，不具有独立 daemon 的重启保证。嵌入 Taskboard 借用 AccountManager 的原适配器，close 不拥有核心；独立 Taskboard 创建一个选定适配器，不启动 exec 回退。

普通续聊省略 nativeSettings 并继承已有 sandbox、审批策略和 reviewer。只有拥有设置的 UI 明确提交 nativeSettings 才主动选择新设置；冷恢复按下述边界恢复最新原生权限事实。onApproval 回调存在不构成改权限的理由。thread/start/resume 的返回身份、turn/start 的接收、运行终态与投递状态分开；有界 RPC 超时不能结束一个已接收的长任务。

## 冷恢复权限

仅挂载 App Server 控制 socket 的 Connector 可以恢复宿主机上的会话。若原生选中的 `sessions` 或 `archived_sessions` 目录在 Connector 中不存在，Connector 通过同一 App Server 的独立只读连接获取原生记录，核对 thread 身份并恢复最新权限，再检查原写入授权。此路径受整文件大小上限约束。目录可见时继续使用设备侧有界读取，文件缺失、权限拒绝或身份不匹配都会阻止提交。

NATIVE-02.8 区分 Connector/Gateway 客户端重连与原生核心进程重启。0.167.0 的裸 thread/resume 冷加载会丢失网络和额外写目录；原先保持同一 native PID 的 NATIVE-02.2 不覆盖此缺陷。

六个恢复调用统一经过 resumeThread。先 thread/read 核对精确身份和加载状态；已加载线程只附着，不回放权限。notLoaded 时，以该原生服务返回的记录定位最新 thread_settings_applied 或 turn_context。nativePermissionProjection 按同一套规则验证权限。不建缓存、不回滚到更早的宽授权、不读取同名本机文件。模型、effort、Plan、指令与项目归属不进入恢复投影。

具名权限使用原生 active_permission_profile.id，域名、deny 和后续配置变更继续由原服务解释。传统 workspace-write 恢复网络、额外可写目录及两个临时目录排除标志，并核对所有 runtime roots 都已具有相应写权限；只读与 full-access 保持已记录的模式。无法无损表示的匿名复杂权限、缺失状态/路径、半写或损坏记录明确失败，不猜测默认值或扩权。读取完成后重新校验来源/绑定或观察者；只发一个恢复请求，不补设置写入、占位任务或原始输入。

NATIVE-02.10：受管本机和 SSH 共享核心在原执行主机按原生返回的绝对路径读取。路径须位于该核心 Codex home 的 sessions 或 archived_sessions，文件头须精确匹配线程，排除内部线程、文件符号链接和读中变动。从末尾逆序按块扫描，只返回最新权限记录的必要字段；128 MiB 是扫描预算，单条完整记录上限 64 MiB，文件总大小不作为拒绝条件。超过预算或最新记录不完整时禁止使用较早权限。关闭 Runner 会取消并等待在途读取；SSH 复用该线程已选定的主机配置。此读取不通过控制连接，不启动执行器，也不暴露新的文件读取接口。

NATIVE-02.9：未提供执行主机读取器的自定义传输和私有 stdio 沿用 fs/readFile 兼容路径。该 RPC 没有分段参数，整文件预算仍为 128 MiB。共享核心的兼容路径使用临时 permissionReadOnly 客户端，只允许 initialize、initialized、fs/readFile，父关闭会回收。私有 stdio 不启动第二个核心，超大响应隔离仍不在本次验证范围。

内容只在设备侧解析，不进入日志或 Gateway。原生权限记录不可用时须在 Codex 核对，不能自动恢复已经丢失的更早授权。队列在提交前失败则释放本次来源；实际开始 queue/add 后的未知回执继续保留，不自动重发。真实 CLI、桌面内置核心和 Linux 隔离验证分别见[四层记录](../../audits/2026-11-11-native-cold-permissions.md)，不是重启用户线上核心的验收。

Bridge 的渠道规则与原生执行权限也分开。新线程通过 thread/start 的 developerInstructions 设置创建规则；续接已有线程时，用 turn/start.additionalContext 中稳定的 codex-im-gateway application 项传入本轮规则。不能假定 thread/resume.developerInstructions 会更新已加载线程，也不能因为已经订阅、改走 thread/read 就漏掉规则。每轮规则更新不替换原线程的 developer instructions 或权限，不混入用户输入/会话标题。Mac 0.166 与 Linux 0.163 均提供该原生实验字段；初始化须启用 experimentalApi。

## 调用边界

本机 daemon 连接先探测配置中同一个 codexHome 的原生控制 socket。已有服务可连接时直接完成原生握手，不要求 PATH 中另一个 CLI 先执行 daemon start；仅 socket 不存在或连接被拒绝时才启动同一服务。权限错误、无效路径及探测超时明确失败，不删除 socket/锁、不自动改走 stdio。连接准备失败与原生 RPC 拒绝用不同错误类型表示；Connector 只回传安全阶段、方法及数字错误码，原始 stderr/provider 报文不进入聊天。

NATIVE-01.6：本机和 SSH 共用的 APP_SERVER_SOCKET_RELAY 按分块队列消费 WebSocket 字节。未完成帧不反复 concat 全部前缀；跨块完整载荷只分配一次，分片完成后再整体解码 UTF-8。单帧及累计消息最大 256 MiB，握手头最大 64 KiB；从帧头拒绝超限，不截断为成功。该预算容纳 128 MiB 权限记录的 base64 信封，但不承诺处理任意大小的整段历史。stdout 背压暂停 socket，drain 后继续当前解析；close/EPIPE 仅关闭本连接，不控制原生执行器或重发 JSONL。隔离大帧复制量、边界及现场读检查见[检查记录](../../audits/2026-11-12-socket-relay-pressure.md)。

新输入在最终写前调用 assertCurrent；续聊身份必须与 thread/read/resume 相同。onTurnStarted 持久接收身份以后，公共 item 才可更新该运行。停止必须使用精确 thread/turn；本地 close 只退休观察。runQueuedSubmission 用已保存原生回执核对，不带 prompt 重放。metadataOnly/historyOnly 连接有方法白名单，不能借只读身份写入。

队列历史和已加载持有者是两个时刻的视图。summary 已标 completed/interrupted，但当前订阅仍持有同一 active turn 时，adoptQueuedTurn 继续等待该精确轮次的最终通知，不能转入只读恢复并误报 queue/observe 断连。只凭“有订阅”或其他活动轮次不适用；没有本地同轮次持有事实时仍走原恢复路径。CTRL-03.5 用两个确定性 JSONL 反例覆盖早到终态，再用真实原生重复运行验证；不因此重发输入、强制 queue/start 或 interrupt。

模型、Skill、MCP 和额度来自原服务。Skill 以 name 和具体文件 path 组成选择身份，不能把不同 scope 的同名项合并；公开 item 映射过滤私有推理、审核器和 hook 内容，命令敏感值检查覆盖完整原串，再做长度裁剪。

## 直接验证

shared-app-server-integration、native-settings-integration、taskboard-native-integration 使用安装的原生二进制、临时 Home 和本机假模型。interaction-fanout、native-public-item 和 native-shared-catalog 覆盖原始请求范围、晚订阅、多消费者退休、异常/秘密字段及目录分页。NATIVE 系列列明具体行为范围；这些测试不证明所有供应商状态或实际手机界面均已验证。

SSH连接配置中的目标参数必须仍是目的主机；argv隔离shell不等于消除SSH选项解析，目标不得以减号开头。NATIVE-03.6验证注册用户名与hostId派生主机两种路径和正常目标。

原生 turn/completed 必须携带明确的 completed/failed/interrupted。缺失、非字符串或未知状态只显示“结束状态尚未确认”，不撤回待答交互、不清除接收身份、不合成成功或失败；后续有效终态继续处理。NATIVE-05.6 用真实 JSONL 子进程验证，长时间无有效终态仍依赖现有状态观察，不重发或中断任务。

NATIVE-05.7：原生轻读返回的当前状态优先于旧接收缓存；等待中收到新 start 的精确轮次优先于旧读结果。只在同一仍加载的所有者已 idle/systemError、接受的 thread/turn 未变化且 summary 含 items 和明确终态时，沿原完成通知处理器结算本地等待和交互。metadata 的 notLoaded 项目仅供状态观察，不能据此提前结算丢掉最终正文。notLoaded 核心、其他轮次、缺 items、仍 active 均不合成终态；没有重发或停止调用。

NATIVE-03.7：关闭退休整个 Gateway 分派器；晚到的只读查询不能重新创建远端适配器，远端文件传输也不能重新解析已退休连接。读和写共用连接获取边界的关闭检查。

native-bridge-instructions 使用真实安装的原生核心和隔离假模型，检查模型请求而非仅检查 RPC 参数：覆盖新建、同客户端空线程、另一客户端空线程及另一客户端已有历史四种路径，并再次续聊验证规则更新与旧原生规则保留。2026-11-03 的探探实测曾两次生成错误文件动作；旧 JSONL 夹具把 resume 参数当成已经生效，不能作为此契约的验收。实机记录见 audits/2026-11-03-tantan-regression。

NATIVE-02.7历史缺陷已修复：原生queue/add/start没有独立application context字段；新入队项在首次持久提交前携带渠道规则前缀，Gateway展示时按明确标记隐藏前缀。queued-bridge-context逐渠道检查真实模型请求、单输入和权限不变；peer-real-native检查Connector断连后的同一回执。旧已接收项不改写或重发，原生历史仍可能显示该前缀。探探审计中的pending-queue-context保留修复前失败证据，不能继续列作当前未修复。

显式UI设置在已加载线程上必须同时由 turn/start 应用 sandboxPolicy、approvalPolicy、approvalsReviewer、cwd 和 runtimeWorkspaceRoots；仅 thread/resume 携带这些设置可能只是重新订阅，不能证明已生效。workspace-write 的显式可写根来自完整选定runtime roots；原生返回会把隐式可写cwd从额外writableRoots中去重，核对时须结合cwd与runtimeWorkspaceRoots。普通续接和容量恢复省略这些覆盖，不因有审批回调而写入。真实Mac 0.166/Linux 0.163矩阵均验证了变更及下一轮继承。

## 原生执行设置

`thread/settings/update` 修改会话后续轮次的模型、推理强度或 Plan 模式。RPC 的空成功响应只表示接收；Runner 先订阅同一 thread，再等待匹配的 `thread/settings/updated` 确认应用。Plan 切换从 `thread/resume` 的完整 collaborationMode 计算，不用本地标志猜测。首次创建空线程的 rollout 索引可能稍晚可用，仅对明确的 no-rollout 读/附着拒绝做有界重读；不重试设置写入，不创建占位轮次。

`thread/read` 用于当前模型/effort 查询，普通 `turn/start` 省略执行设置以继承原生值。设置期间正在执行的轮次自然完成；更新影响下一轮。未知设置回执保留为 unconfirmed，不降成可重试的 preflight。旧版本缺接口明确报错，不能用 Gateway 数据或新任务模拟成功。能力验证和部署版本见 [CTRL-06 检查记录](../../audits/2026-11-05-native-execution-settings.md)。

## 适配版本和原生握手诊断

本项目 nativeAdapter 契约在 runtime/versions.ts 登记。initialize.clientInfo.version 来自当前制品产品版本；原生返回的 userAgent 单独写入 native.connected，不能当作 Connector 构建号。request 日志只写方法、请求/连接 ID、hostId、耗时和安全错误类别，继承上层 Peer 请求上下文；不序列化原始参数、结果、审批内容或 provider 文本。

日志不改变发送、超时、接收和异常传播。重新建立原生连接使用新 nativeConnectionId；旧原生任务仍由其原生执行器持有。VER-01.8 验证并发上下文不混用，VER-01.12 验证日志输出失败不改变返回结果。

### 执行连接漏收完成通知

同一 App Server 的历史读取和执行可以使用不同连接。历史连接核对原生运行状态和轮次列表后，`CodexAppServerGateway.readThreadSnapshot` 把快照交还同主机已有的执行连接。执行连接按会话、轮次和正在等待的请求核对答复，沿正常完成流程释放等待。共享同一连接的部署也使用 `confirmedIdleAnswer` 核对成功答复。这个步骤只消费已有快照，重读、创建轮次和中断均不在该接口内。
