<h1 align="center">Agent Bridge</h1>

<p align="center">
  <img src="src/web/favicon.svg" alt="Agent Bridge logo" width="128" height="128" />
</p>

<p align="center">
  <strong>中文</strong> | <a href="./README.en.md">English</a>
</p>

<p align="center">
  <strong>通过个人微信、企业微信、飞书和钉钉连接你的 Agent。</strong>
</p>

`@yanjijinxiao/agent-bridge` 把即时通信消息转发给选定设备上的 Codex 或 Herdr 托管终端，并将进展和结果送回原聊天。npm 发行包包含 Gateway、Codex 和 Herdr TUI / App Connector。Codex 桌面和纯 CLI 环境统一使用标准 App Server 接口；Gateway 统一通过主动拨号的 Connector 接入；Connector 复用已有本机和远程主机连接。

Herdr TUI / App 支持显式 Connector 配置、目录、终端新建/命名/关闭、输入/观察/只读恢复、文件共享和本机及 App 远端完整 IDE。IM/Web 共用资源与授权边界，Taskboard 按操作能力区分普通工作说明和结构化执行。终端画面不等于原生对话或任务成功回执；Herdr 未提供同等合同的模型设置、审批、原生消息队列不会被终端按键冒充。按 [Herdr 教程](docs/herdr-connector-guide.md) 安装及配置。源码中的 [四层检查记录](docs/audits/2026-11-07-herdr-adapters/production-checklist.md) 另行说明真实钉钉与 Mac/Linux 浏览器验收范围。

Herdr 接口提供状态和轮次相关计数，但正文读取没有按轮次提取输出的参数。终端卡会保留读取窗口内的旧问答，不保证只显示最后一轮；详情见教程的进度说明。发布功能与升级注意事项见 [CHANGELOG](CHANGELOG.md)，操作教程不固定安装版本。

被动跟随不会仅因空闲计数变化而重发未改变的画面；升级首次静默建立比较基线。实际运行状态及出现新画面的快速完成继续展示，Gateway 已接收输入的结果独立持有。

| 执行位置 | 接入方式 |
| --- | --- |
| Gateway 所在电脑 | 同机独立运行 Connector，由它连接该电脑已配置的原生 App Server |
| Connector 已登记的 SSH 主机 | 同一个 Connector 沿用目标主机标识及 SSH 配置访问，无需每台远端另装 Connector |
| 用户自己的电脑或服务器 | Connector 主动连接 Gateway，配对后在 IM 中选择会话；设备无需开放入站端口 |

Gateway 本机管理页监听 `127.0.0.1`，不作为多人登录门户。Connector 的 WSS 入口和项目 Web IDE 的 HTTPS 入口由管理员单独启用；不要公开整个管理端口。渠道配置和转发状态保存在 Gateway，原生会话、模型凭据和 Connector 配对回执保存在相应设备。

钉钉可按群成员自动创建独立 Codex 会话。账号设置决定默认 Connector。每台 Connector 的 `onUnbound` 决定解绑后下一条普通消息是否开启新会话，任务卡显示当前会话及机器。[配置与使用说明](docs/architecture/member-sessions.md)

## 从哪里开始

| 你的目标 | 阅读入口 |
| --- | --- |
| 使用别人提供的 Gateway，把自己的电脑接进去 | 下方「连接已有 Gateway」，以及 [Connector 连接指南](./docs/gateway-peers.md) |
| 配置 Herdr TUI / App Connector | [Herdr 连接与功能说明](./docs/herdr-connector-guide.md) |
| 在钉钉使用探探 | [探探 Connector 与使用教程](./docs/tantan-connector-guide.md)，包含配对、命令、群聊和管理员开通条件 |
| 自己部署机器人和 Gateway | 下方「部署自己的 Gateway」及 [渠道配置](./docs/channel-setup.md) |
| 开通浏览器编辑、Git 和终端 | [Web IDE 配置与访问模式](./docs/web-ide.md) |
| 查看架构、功能要求和验证范围 | [架构文档](./docs/architecture/README.md)、[历史需求与现行决定](./docs/architecture/session-requirements.md)、[需求及 case 核对表](./docs/architecture/gateway-case-coverage.md) |

### 运行中消息与原生队列

普通消息在已确认运行中的 session 默认使用 `steer`（介入当前轮次），空闲时仍作为新一轮消息发送。全局 `activeMessagePolicy` 默认值为 `steer`，管理页可修改；已有 `/policy ask|steer|queue` 会话级设置保持不变。`ask` 仅作为兼容选项，不再是默认值。

- `/queue <内容>`：提交到 Codex 原生队列；`/queue list` 查看本聊天回执；`/queue cancel <队列ID>` 取消自己的待执行消息，controller 可取消本聊天其他用户的待执行消息。
- 队列内容、顺序和待执行项的持久化由 Codex 管理。Gateway 的 `runtime/native-submissions.json` 仅保存来源账号、用户、会话及提交/执行 ID，不保存第二份待执行 prompt。
- Gateway 重启后查询原生队列与分页历史，通过 `clientUserMessageId` / turn ID 核对。回执丢失或查不到项不会触发重发：队列项可能已经开始执行；无法确认时显示 `uncertain`。
- Codex 可能自动消费原生队列。Gateway 会保持执行连接、进展与审批订阅，并观察同一 turn，不再次启动。只有确认项仍在原生队首、会话不忙且没有 Desktop 持有者时才调用 `thread/queue/start`，不会跳过其他写入者的队列项。审批、回答和停止命令不等待队列任务。
- 重启后恢复的是原生待执行项及回执；关闭私有 stdio 执行器会中断它正在执行的任务，不能承诺该任务跨进程继续运行。恢复时会按原 turn 状态报告，不重跑已消费的输入。共享 daemon 的执行生命周期由 daemon 管理。
- 排队消息固定归属提交时的 host/backend/thread，切换绑定不迁移旧消息；旧任务完成后不会把回答送到新绑定。队列任务继承 Codex 原生会话的执行设置，不支持按队列项单独设置模型或 QA 动态工具。

原生队列是 App Server 的实验性接口；版本不支持时明确报告，不切换后端。普通运行中输入与显式 `/steer` 均使用带 `expectedTurnId` 的标准 `turn/steer`；原生回执必须确认实际接收轮次。首次创建 thread 和 QA 动态工具会话不支持原生排队。

## 核心能力

- **多渠道统一接入**：个人微信、企业微信、飞书和钉钉可以同时连接，同一套项目、会话、审批和通知能力按账号隔离运行。
- **一套 Codex 原生接口**：桌面 App、Gateway 与 CLI 客户端连接选定主机的同一个 App Server；覆盖新建、继续、跟随、交互和远端任务，断连不切换执行器。
- **Connector 设备接入**：每台设备使用独立凭据，设备端确认具体用户和聊天的访问申请；配对后可在 IM 中选择原生项目、会话及收发附件。同一个 Connector 可访问该 Codex profile 已登记的本机及远程主机，无需为每台远端再安装一个 Connector。
- **项目与 Session 管理**：Connector 发现已登记主机，再向各主机的原生服务查询项目与会话；支持绑定、切换、新建、继续、归档状态检查和任务排队。不同主机的同名项目保持独立。
- **长任务持续运行**：已接受的 Agent 任务没有固定总时长上限；渠道端会持续显示可读进度、工具状态和累计用时，最终答案保持完整。
- **媒体、审批与通知**：按渠道能力处理图片、语音、视频和文件；Codex 的命令、文件修改及额外权限审批会回到原账号和原会话。
- **异步问题恢复**：Codex 异步问题在连接断开后先挂起，重连核对同一原生问题与回答记录；已接收或回执未知的答案不会自动重发。
- **本机管理与扩展**：Web 页面集中管理渠道、项目、Session、模型和通知；内置 Taskboard，并允许已安装 Skill 通过声明式能力接入渠道工作台。
- **可选完整 Web IDE**：项目可使用 code-server 文件编辑、Git 和终端；支持本机、SSH 和显式启用的 Connector，访问条件和多用户限制见下文。

## 渠道支持

四种渠道共享相同的项目和 Session 生命周期；原生交互根据各平台能力实现。

| 渠道 | 接入方式 | 输入与交互 | 渠道特性 |
| --- | --- | --- | --- |
| 个人微信 | 扫码登录 / iLink | 文本、图片、语音、视频、文件 | 语音转写、原生媒体收发、输入状态 |
| 企业微信 | 官方智能机器人长连接 | 文本和机器人消息 | 无需公网回调、审批与任务通知 |
| 飞书 | 企业自建应用长连接 | 文本、菜单、消息卡片、按钮和表单 | 原生项目/任务工作台、卡片原位更新 |
| 钉钉 | 企业内部应用 Stream 模式 | 文本、图片、富文本和 AI Card | 思考状态、流式卡片原位更新、发送原生图片和文件 |

平台能力和配置步骤可能随官方接口变化，详见[消息渠道配置](./docs/channel-setup.md)。

## Web 管理页

<p align="center">
  <img src="docs/images/screenshots/web-session-management.png" alt="Agent Bridge Web 会话管理" width="100%" />
</p>

上图为旧版界面示意，不代表当前组件布局或能力验收。

管理页可以添加和启停渠道、授权联系人、绑定项目、查看 Session 与运行任务、继续对话，并配置模型、推理强度、过程进度和任务结束通知。

可选的「Web IDE」在项目主机按需运行 code-server；进行中的 AI 卡和最终回复均可显示同一项目入口。默认关闭，无需额外 IDE 密码，但仍需启用主机并核对原生项目及访问权限。无项目会话不自动获得项目 IDE。

浏览器访问支持两种明确的策略：默认复用个人准入，首次确认本人浏览器后自动信任有权访问的项目；管理员也可显式启用「持链接直接进入」，新浏览器无需确认码或钉钉免登，持链接者可使用文件、Git 和终端。授权最长 90 天，不因访问或重启自动续期。

**链接直达目前每个渠道账号只配置一个授权来源。** 它仍须有目标 Connector 的有效设备授权，并不等于每个新用户配对后都自动获得自己设备的免确认 IDE。多人使用需分别核对并验收；不要把本机管理页当作用户门户，也不要把完整 IDE 当作目录级操作系统沙箱。详见 [Web IDE](./docs/web-ide.md) 和 [最新链接访问合同](./docs/architecture/modules/ide-access.md)。

## 连接已有 Gateway（只安装 Connector）

使用别人提供的机器人时，不需要重新部署 Gateway 或申请机器人应用凭据。先由管理员开通本人的 IM 准入及设备自助登记，再填写 Gateway 地址启动 Connector。设备身份自动保存，通过一次 /connect 和本机确认完成配对，不用领取或群发 device.token；已有旧凭据继续兼容。

1. 设备上先准备好能正常工作的 Codex、Node.js 和 Git。纯 CLI 服务器不需要桌面 GUI。
2. 从 npm 安装下方的软件包，内含 Gateway 和 Connector；连接别人的 Gateway 时只启动 Connector。
3. 参考 [Connector 配置模板](./examples/peer-client.json)，填写管理员提供的 Gateway 地址，把配置放在仓库外的私有目录。新设备省略 nodeId、tokenFile，程序会自动生成并保存设备身份。配置使用同一个明确的原生服务；推荐的 `daemon` 方式不在断连时自动换执行器。
4. 在交互式终端启动 Connector，复制终端显示的完整 `/connect 配对码` 到机器人私聊；群里需先真正 @机器人。
5. 在设备终端核对申请人、聊天和范围，确认后输入 `yes`。配对码有效期 5 分钟，一次使用后失效。
6. 配对后直接选择返回的会话，再用 `/status` 核对设备和目录。换聊天需要在新聊天完成自己的设备配对。

一个 Connector 在 `/connect` 中显示为一个设备，其 `/sessions`、`/project` 目录可以同时包含本机和已登记远端的项目。选择会话后，执行、附件和 IDE 都使用该会话的实际主机。远端主机登记与 SSH 配置来自 Connector 使用的 Codex 数据目录；新增主机登记后需重启 Connector 更新导出清单。只有 CLI 的服务器也可直接运行 Connector，使用同一套 App Server 接口。

安装（同时提供两个命令，无需本地编译）：

```bash
npm install -g @yanjijinxiao/agent-bridge
```

启动 Connector 的命令模板，需把配置路径替换为实际文件：

```bash
agent-bridge-connector --config /absolute/path/peer-client.json
```

设备凭据由 Connector 在本机生成并保存；配对码在受限连接建立后产生，首次配对通过后才正式登记设备，后续重连无需重复审批。`/connect` 只列当前用户在当前机器人、当前聊天有权使用的设备。完整配置、后台运行边界和故障排查见 [连接指南](./docs/gateway-peers.md)；首次接入探探可直接使用 [逐步教程](./docs/tantan-connector-guide.md)。

### Web IDE 的设置与扩展

开通设备 Web IDE 后，日常使用编辑器自己的设置和扩展面板：修改主题、字体，搜索并安装或卸载扩展。无需在 Gateway 勾选固定候选列表。GitLens 等扩展仍需兼容 code-server 注册表和项目运行环境。

管理员可在 Gateway 的 Web IDE 页导入 settings.json / JSONC、.vscode/extensions.json 或导出的 .code-profile，作为全部已启用主机共用的初始基线。导入先填入表单，保存才生效；Profile 仅导入设置和启用的扩展，其他内容会明确提示。初始安装完成后，后续打开不会重新安装用户主动卸载的扩展。详见 [设置、扩展与初始配置](./docs/web-ide.md#profile)。

升级 Connector 时保留配置及 stateDir，沿用设备身份、授权和回执。已有旧配置保留原 nodeId 和 tokenFile，不要直接删除来迁移。自助登记需要管理员显式启用，普通用户无需接触设备凭据正文。

## 部署自己的 Gateway

### 环境要求

- Node.js `^22.13.0 || >=23.4.0`
- Git
- 执行设备安装并登录 Codex CLI，运行独立的 Connector；仅运行 Gateway 的服务器不需要 Codex

```bash
npm install -g @openai/codex
```

```bash
codex --version
```

### 安装与启动

推荐使用 npm 安装已编译的发行包：

```bash
npm install -g @yanjijinxiao/agent-bridge
```

```bash
agent-bridge
```

如需参与开发，可从源码构建：

```bash
git clone https://github.com/yanjijinxiao/agent-bridge.git
```

```bash
cd agent-bridge
```

```bash
npm ci
```

```bash
npm run build
```

```bash
node dist/server/index.js
```

启动前通过 `CODEX_IM_GATEWAY_PEER_CONFIG` 指向 Connector 监听配置，并在执行设备（同机也一样）启动 Connector。未配置设备时管理面仍可运行，执行明确提示未连接，不自动启动本机 Codex。已有本机/SSH 绑定使用[保留身份的迁移方式](./docs/architecture/connector-only-execution.md)。

服务默认打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)。npm 安装包含完整网页和内嵌 Taskboard，不会自动启动 Gateway、Connector 或 Codex。源码开发者仍可运行下列安装器。

需要同时准备内置 Taskboard、`taskctl` 和内置 Skill 时，可以运行：

```bash
npm run install:local
```

```bash
node dist/server/index.js
```

完整的后台运行、更新和停止方法见[本地运行指南](./docs/local-run.md)。

## 添加渠道并开始对话

1. 打开管理页，点击“添加渠道”。
2. 选择个人微信、企业微信、飞书或钉钉，并按页面说明完成扫码或填写应用凭据。
3. 从对应聊天端给机器人发送一条消息；如渠道需要授权，在管理页允许该联系人或会话。
4. 发送 `/sessions` 分页查看当前来源中有权访问的未归档会话，再发送 `/session R1`（或点击卡片）直接绑定，无需先选项目。Connector 用户先完成设备配对，多设备时从 `/connect` 选择来源。
5. 发送普通消息继续对话。新建会话可用 `/new`（当前项目）、`/new P2` 或 `/new C1`（指定项目），也可用 `/new --standalone`（当前设备的独立会话；先核对设备来源）。下一条消息才会启动 Codex；旧 `/project add` 保留为兼容别名。

### 多人群聊与权限

默认采用「全群共用」。有参与权限的成员换绑后，群内后续普通消息会发往新会话，原任务继续运行。钉钉账号也可以启用「群内每人独立」，此时换绑和解绑只影响本人在该群的后续消息。选择设备需要相应设备授权，共享访客只能进入或退出已获准访问的资源。

个人准入用户默认是 controller，显式个人角色优先。`/role` 查询当前聊天角色，`/access` 查询本人及当前聊天准入。准入管理员可在机器人私聊中使用 `/access all` 查看本渠道全部申请。两种会话模式下，发到群里的消息都对群成员可见。私人任务请使用私聊。

### 消息合并

`/prompt start` 开启文字与附件合并，`/prompt done` 一次性提交，`/prompt cancel` 取消尚未提交的内容。取消合并不停止已经运行的任务；`/prompt` 不是查看系统提示词的命令。

长期无人使用的 IM 绑定默认在 **15 天无人工消息**后核验自动解绑。网页“设置”可调整全局天数（0 为关闭），会话列表的计时器按钮可单独关闭/覆盖，并展示最后人工消息和预计到期时间。任务运行、排队、等待答题/审批或状态无法确认时保留绑定；心跳与机器人回复不续期。只解绑当前 IM 对话，不删除 session 或停止任务。旧绑定升级后享有完整宽限期，重启不重置计时。

常用命令：

已注册的 Gateway 命令及扩展优先处理；未注册的 /xxx 给简短文字提示后按普通消息转发。路径、引文和正文中的斜杠直接作为普通内容；权限、绑定和运行中输入规则照常生效。已注册命令即使参数错误或后端不支持，也不会降级为 agent 输入。

Codex、Herdr 共用三层帮助：/help 只列当前可用的常用入口；/help all 提供完整语法、别名和能力条件；/help session、input、access、workflow、capabilities 查看分项，/help 命令名 查看单个命令。同名分项可用 /help /session 或 /help /access 区分。默认页隐藏兼容写法及未启用功能，旧问题、审批和队列记录仍可从对应分项处理。以下表格中 Codex 的新建、历史、模型等语义不直接套用于 Herdr，以当前入口的帮助为准。

| 命令 | 用途 |
| --- | --- |
| `/help` | 简洁常用入口；`/help all` 查看完整参考 |
| `/help input` | 合并消息、排队、进度及恢复；其他分项为 session、access、workflow、capabilities |
| `/help ide` | 查看单个命令；`/help /session` 区分同名分项 |
| `/status` | 查看当前项目、Session、后端、模型和任务状态 |
| `/sessions` | 置顶→项目及其会话→其他会话；保留空项目，默认每页 50 项 |
| `/sessions size 50` | 每页项数设为 50（支持 5-50，按聊天和用户保存） |
| `/sessions detail R1` | 查看标题、主机、目录和 ID，不切换会话 |
| `/sessions more` | 下一页（prev 上一页，page 3 跳页） |
| `/sessions search 关键词` | 按标题、内容、目录或 ID 搜索 |
| `/sessions unbound` | 只看无项目 Session |
| `/sessions project` | 只看当前项目 Session |
| `/session R1` | 绑定并继续指定 Session |
| `/session safety` | 控制者查询最近一轮的 Codex 安全说明。只有主动选择仍有效的官方建议，才会在原目录创建并绑定新分支。原会话和旧任务保留 |
| `/session 会话ID` | 不经过列表直接绑定（远程附加 --host 主机ID） |
| `/project` | 可选：查看项目，选择时自动绑定并切换 |
| `/project C1` | 选择未绑定项目（也兼容 /project add C1） |
| `/project P1` | 切换已绑定项目 |
| `/new` | 在当前项目新建 Session |
| `/new P2` | 在指定项目新建并切换；也支持 C编号或完整项目名 |
| `/new --standalone` | 在当前设备新建独立会话；先核对设备来源 |
| `/model` | 查看或切换模型 |
| `/effort` | 查看或切换推理强度 |
| `/stream` | 设置过程进度 |
| `/follow` | 查看跟随开关、同步健康、最后同步时间及失败原因 |
| `/follow on` | 开启并立即同步；已经开启时也会重新同步 |
| `/follow sync` | 只同步当前绑定，不新建、介入或停止任务 |
| `/stop` | 中断当前任务 |
| `/connect` | 查看自己在当前聊天已授权的设备、当前选择与在线状态 |
| `/connect use C2` | 保存当前 Connector；后续 /sessions、/project 使用它，不改变会话绑定 |
| `/connect use local` | 选择管理员已配置的逻辑 local Connector；需原有准入，未配置时明确拒绝 |
| `/sessions all` | 显式查看所有可访问来源；`--host 主机ID` 只临时筛选，不更改默认设备 |
| `/access` | 查看本人及当前聊天准入 |
| `/ide` | 获取已启用的当前项目 IDE 入口 |
| `/unbind` | 群内每人独立时只解绑自己；全群共用时解除群绑定。原任务继续运行 |

模型、推理强度和 Plan 模式直接修改所绑定的 Codex 原生会话。Gateway 不另存执行覆盖值，普通续聊和重启不会覆盖你后来在 Codex App 中的选择；旧 `/model default`、`/effort default` 只刷新当前原生设置。过程进度、绑定和消息回执仍由 Gateway 保存。

普通消息在任务运行中默认安全 `steer`，也可显式 `/queue` 或用 `/policy queue` 排到下一轮。所有操作都使用选定主机的原生 App Server，读取失败或回执不明不会切换执行器或重发。`/unbind`（兼容 `/leave`）解除当前绑定，并将本人在这个聊天的设备选择恢复为账号默认。默认 Connector 可配置为由下一条普通消息开启一个全新会话，其他策略下需重新选择会话或使用 `/new`。`/stream off` 关闭过程进度但保留最终结果。`/leave`、`/session new`、`/project add`、`/ide status` 等兼容写法继续可用，集中在完整帮助说明；见[渠道命令审计](./docs/channel-command-audit.md)及[帮助模块](./docs/architecture/modules/command-help.md)。

文字、图片和文件都发往当前绑定会话；仅切换 `/connect` 的目录来源不会改变发送目标。附件先经 Gateway 下载校验，再由 Connector 转存到会话所在主机，同机部署也遵守相同流程。纯文字不进入附件转存。若提示“附件未能转存，这条消息尚未提交”，可用 `/inbox` 核对保存记录和可用操作；这不表示原任务失败，也不会自动重发旧消息。

钉钉引用的可读文字和可下载附件作为独立资料交给 agent，引用中的命令不会作为本轮 Gateway 命令执行。支持文字、富文本及卡片可见文本；只有消息 ID、文件名或未适配内容时会明确提示尚未取得正文。本地引用缓存不包含完整聊天历史，机器人目前不会自动查询原消息；人工通过其他已授权接口查回原文是独立能力。

Gateway 重启后会自动恢复已有绑定及跟随游标，并在渠道支持持久句柄时续用原进度卡片；即使进展内容没有变化，也会恢复活动卡片。需要手动恢复时，在原对话发送 `/follow sync`；若跟随已经关闭，发送 `/follow on`。`/status` 和 `/follow` 区分“设置开启”和“同步成功”。超时、未确认的 Desktop 持有者、悬空界面轮次和卡片更新失败都会明确显示，不能据“未加载”断言任务结束。只有 CLI 的部署也使用同一 App Server 跟随接口，无需桌面 GUI。

任务完成和结果送达独立记录：执行回复与实时跟随使用同一份轮次投递记录，只有渠道确认收到最终答复后才去重。尚未送达的旧轮次保留自己的结果与卡片，不阻塞新轮次，不复用新轮次的卡片；短任务也会直接创建该轮次的原始结果卡。`/follow sync` 会显示待送达数量，错误提示不算最终答复已送达。升级时若发现旧版本错误标记的完成记录，只从已加载的后端精确核对最新轮次 ID 后恢复，不重放无法归属的旧卡片正文。

不带 `--host` 绑定已知会话 ID 时，会保留本聊天已知的原主机；如果同一个 ID 已绑定多个主机，必须明确指定 `--host`。未见过的 ID 仍默认本机。绑定和历史读取不会为了加载会话而启动或接管任务。

会话未加载或原生服务不可达时，群与 session 的绑定不会丢失；同步显示未确认状态，保留订阅。恢复只读取原 thread/turn 及回执，不为了同步启动任务。后续输入仍发往明确配置的原生服务；超时、权限错误及提交后的未知结果不授权自动重发。

远程项目复用 Codex Desktop 保存的 `hostId` 和本机 SSH 配置；网关不保存 SSH 密码或私钥内容。项目、模式和 Taskboard 的完整交互见[渠道项目工作台](./docs/channel-project-modes.md)。

会话列表也会隐藏本地用途配置中已确认的探活记录，并显示隐藏数量；不会仅凭 `READY` 标题或 CLI 来源过滤正常对话，也不会删除或归档记录。配置及恢复方式见[会话用途筛选](./docs/codex-backends.md#probe-records-versus-user-conversations)。

## Codex 后端

网关的全部执行统一经过 Connector，包括和 Gateway 同机的任务：渠道 / Web → Connector facade → 设备侧 `CodexAppServerGateway` → 同一个原生 App Server。Gateway 不创建 Codex 客户端或执行进程。只有 CLI 的服务器同样运行 `codex app-server`，不需要 GUI，也不缩减项目、Session、执行、历史、审批、队列、目标、动态工具等能力。

连接方式与业务实现分离。共享 daemon 的控制、元数据和历史连接指向同一原生服务；断连不切换执行器，已接收或回执不明的输入不重发。Gateway 重启后按原 thread/turn ID 重连核对。旧的 `codexExecutionOwner` 桌面/headless 选择已移除，`auto`/`exec` 旧配置在读取时迁移为 `app-server`；不更改原生会话的权限或审核设置。

桌面 App 如果仍连接私有 stdio 服务，需要先在任务空闲时重新接入共享服务；仅重启 Gateway 不能合并两个已有的执行进程。明确选择私有 stdio 的环境使用同一协议，但其进程生命周期归 Connector 所有，不能保证重启该 Connector 时任务继续；单独重启 Gateway 不关闭 Connector。部署与接口验收见[Codex 后端架构](./docs/codex-backends.md)。

内置 Taskboard 的 AI 面板与事件自动处理也使用同一套原生适配器：嵌入服务借用 Gateway 实例，独立服务加载根构建并使用明确配置的原生连接，不再自行启动 CLI `exec`。关闭观察不会中断独立核心已经接收的任务；显式私有 stdio 的宿主生命周期限制仍然存在。执行、交互和恢复边界见 [Taskboard 原生执行说明](./docs/architecture/modules/taskboard-native-execution.md)，未验证组合见 [当前剩余清单](./docs/architecture/remaining-work.md)。

列表先按原生置顶顺序，再按项目目录顺序分组，最后列出其他会话；组内保留原生手工或最近活动顺序。翻页期间编号不变；15 分钟后或重新搜索/刷新时需重新选择。App 后端同时列出已知远程主机的可用会话，部分主机离线会给出提示。已归档、内部子任务及不可用会话不混入普通列表。

App 中旧会话尚未同步原生项目归属时，列表可按当前 App 已登记并发布的显式分组显示；详情会注明“展示分组，非原生项目绑定”。这不会授予项目 IDE 权限或改变会话归属，也不会把主动移出项目的会话补回。仅目录分组与磁盘目录相同不足以确认原生归属。

Codex 原生服务冷重启后，Connector 依据该会话最新的完整原生记录恢复权限，包括联网、额外写目录、临时目录限制及具名权限配置；已加载会话保持当前原生设置。无法完整核对时在提交输入前明确失败，不回放更早的宽权限。升级这类设备端修复需要重启 Connector，单独重启 Gateway 不会更新设备程序。

## 长任务、进度与 Session 生命周期

- 独立原生核心已接受的 Agent 任务继续执行，Gateway 观察断连不等于任务中断，也不重发输入；总时长不靠活动续期。私有 stdio 的执行器生命周期属于宿主，不能套用独立核心的重启保证。
- 网关只展示 Codex 提供的可读 reasoning summary、commentary、工具/命令/文件状态和最近结果，不发送隐藏的原始推理。
- 阶段记录保留圆点、工具/思考图标及多行缩进。原生任务已结束但结果暂待同步时，卡片明确显示“任务已结束，结果待同步”，移除停止入口并保留 IDE；精确当前结果不被无关旧输入回执阻塞。
- Codex 进行中的 AI 卡在状态行下方按顺序保留阶段成果，其后显示正在生成的回复预览。最近的文件检查、命令执行和公开思考摘要在预览下方滚动更新，阶段结束后留下活动小结。重连后仍按这个顺序显示。卡片达到长度上限时，新卡继续同一任务，并保留复制框与项目 IDE 入口。会话恢复为空闲不会显示为原任务“已完成”。
- Herdr 使用单张终端窗口卡，尽量展示最新原文，超出容量时滚动覆盖最早内容；不再解析阶段、收起命令或因长度续卡。状态、有效停止控件和 IDE 入口保持独立。
- 同一 thread 运行中，普通 IM 消息按已保存策略处理，默认 steer；显式 queue 只用后端原生队列。Web 提交仍校验单写入者，不承诺所有入口都自动排队。不支持的能力明确拒绝。
- Session 的活跃、运行中、已归档、不存在和系统错误状态都会经过后端生命周期接口处理；已归档 Session 不出现在可恢复列表中，继续发送时会返回明确提示。
- 渠道原生进度卡原位更新；失败保留原句柄和投递事实，不自动另发文字或替代卡。没有原生进度卡能力的渠道使用合并文字；卡片或文字在发送前按渠道能力选定，卡片被拒绝也不会触发另一条投递路线。

## Codex Desktop 集成

构建并启动网关后，可从仓库根目录运行：

```bash
npm run taskboard:codex
```

该命令会以本机调试参数启动 Codex，并在原生侧边栏增加“渠道配置”和“任务面板”入口。它不会修改 Codex 应用文件；使用期间需要保持启动器终端运行。Taskboard 的安装、数据和回滚说明见[内置 Taskboard 模块](./docs/taskboard-module.md)。

## 本地数据与旧版本迁移

新安装默认使用：

`~/.codex-im-gateway/` 下的数据：

| 路径 | 内容 |
| --- | --- |
| `accounts/` | 渠道账号凭据 |
| `runtime/<account-id>/` | 授权、项目、Session 与交接状态 |
| `inbound/<account-id>/` | 入站附件 |
| `config.json` | Codex、后端和工作区配置 |
| `logs/` | 本机运行日志 |
| `taskboard/` | 内置 Taskboard 数据 |

长期记忆由 Codex 自身管理。Gateway 不另存或注入个人记忆；`/memory` 及其别名已移除。附件收发与显式配置的 llm-wiki 知识库仍保留。

如果新目录尚不存在，网关会依次复用已有的 `~/.codex-channel-bridge/` 或 `~/.codex-weixin/`，无需重新配置渠道。旧的 `CODEX_CHANNEL_BRIDGE_*`、`CODEX_WEIXIN_*`、请求头和 action block 也继续作为兼容接口读取。

不要提交或分享状态目录。管理 API 会隐藏渠道 Secret、Token 和 Webhook 地址。

可使用以下环境变量覆盖启动设置：

| 环境变量 | 示例值 |
| --- | --- |
| `CODEX_IM_GATEWAY_PORT` | 8787 |
| `CODEX_IM_GATEWAY_STATE_DIR` | /absolute/private/path |
| `CODEX_IM_GATEWAY_OPEN` | 0 |

## 安全边界

- Gateway 管理服务只监听本机回环地址，并校验 Host、Origin 和运行时请求令牌；单独启用的 Connector / IDE 入口不能转发整个管理面。
- Connector 设备认证、IM 准入、聊天角色和浏览器 IDE 授权分别校验。设备配对不授予 Gateway 管理权限，群绑定不代表机器权限共享。
- 渠道凭据不会返回管理页面；未知联系人或会话默认拒绝。
- 项目来自 Codex 后端发现结果，不接受聊天端任意路径注入。
- 审批编号按渠道账号、会话和原生请求隔离。已接管的本地审批通知在超时或投递失败时按既有策略选择拒绝，是否生效仍等待原生回执；缺失本地交互路由时不代答其他客户端的请求。
- 原生审批按主机、线程和原始发起关系路由。无法确定接收关系时保留原生请求并显示诊断，不猜测目的地。
- 在收到审批通知的同一聊天中发送 `/approve A1` 批准一次，或 `/reject A1` 拒绝（群内需 @机器人）。只有 controller 可以确认；不带编号仅在该聊天恰有一个待审批请求时生效。`A1` 是 Gateway 审批编号，重启后编号继续递增，旧通知不能批准新请求。
- “已提交”不等于已生效。决策等待原生 `serverRequest/resolved` 才确认请求结束；该事件不证明永久授权已保存。未知回执不自动重发，原生已处理或撤回的请求使旧通知失效。
- `danger-full-access` 会绕过 Codex 文件系统沙箱，只应在理解整机访问风险后启用。
- 多账号任务共享本机计算资源和 Codex 配额。

## 文档

- [Gateway 双向连接、远程 Codex 与钉钉配对](./docs/gateway-peers.md)
- [探探 Connector 与使用教程（可转发给新用户）](./docs/tantan-connector-guide.md)
- [Web IDE 配置、链接访问与多用户限制](./docs/web-ide.md)
- [架构与模块文档](./docs/architecture/README.md)
- [功能要求与 case 映射](./docs/architecture/gateway-case-coverage.md)
- [消息渠道与任务通知配置](./docs/channel-setup.md)
- [Codex 后端架构](./docs/codex-backends.md)
- [统一 IM 渠道接口与能力矩阵](./docs/im-channel-architecture.md)
- [渠道项目、模式与 Taskboard 工作台](./docs/channel-project-modes.md)
- [内置 Taskboard 安装、迁移与回滚](./docs/taskboard-module.md)
- [本地运行与更新](./docs/local-run.md)
- [版本、接口兼容与日志架构](./docs/architecture/version-contracts.md)
- [版本变更](./CHANGELOG.md)

## 开发与验证

```bash
npm ci
```

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run build
```

## 来源与许可

项目沿革：

XavierJiezou/codex-weixin → lsiten/codex-channel-bridge → yanjijinxiao/codex-im-gateway

原作者版权声明与 [MIT License](./LICENSE) 均完整保留，更多说明见 [NOTICE](./NOTICE)。微信 iLink 接入形态参考 MIT 许可的 `Tencent/openclaw-weixin`；项目未复制 AGPL 项目源码。

本项目是非官方社区项目，与 OpenAI、腾讯、企业微信、字节跳动、飞书、阿里巴巴、钉钉及上述上游维护者不存在隶属或背书关系。

## 产品版本与发布

同一发行包内 Gateway、Connector、`--version`、管理页和日志的 productVersion 均来自根 package.json 的版本；Git 标签使用对应 v 版本。各设备可以独立升级，在线不等于已更新。接口和日志的兼容版本按契约独立演进，不跟着 npm 发布号机械递增。发布步骤与干净安装验证见 [npm 发布说明](./docs/npm-release.md)。

改名保留已有 CODEX_IM_GATEWAY_* 环境变量、状态目录和设备身份；无需重新配对。包名变更不代表已新增其他 Agent 的适配。
