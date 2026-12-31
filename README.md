# terminal-gateway

可选的本机持久终端服务。普通 `!` / `!!` 指令不依赖本服务。

## 本机连接

使用 Node 22.18+ 和 `npm ci --ignore-scripts` 安装锁定依赖。用服务账户创建权限为 0700 的专用目录，设置 `TERMINAL_GATEWAY_SOCKET` 为其中的绝对 Socket 路径，并用私密配置提供 `TERMINAL_GATEWAY_TOKEN`（至少 16 位随机 URL 安全字符）。不要在聊天中提交凭据。运行 `node src/node-agent.ts`，不监听网络端口。

安装 `aldera/` 中的接入包，用私有 Socket 和令牌连接。连接不等于授权：手机面板和七个 AI 动作单独授权，AI 新授权只进入新会话。停用或卸载前要先退出终端、确认命令结果；卸载接入包不会停止节点服务。不要通过停止节点来停用插件，节点退出会导致其子终端失去管家。

## 协议

- `src/node-agent.ts` 处理鉴权、会话发现、接回和按需启动。只有打开操作可启动管家，不重放命令。
- `src/terminal-host.ts` 每会话持有一个独立进程，复用 `@aldebaran638/pi-runtime` 的 `PersistentTerminals`。所有 shell 退出且完成回执确认后才清除活动标记。
- `src/terminal-protocol.ts` 定义私有协议和 socket 地址。Mobile 的客户端只校验会话归属、收发请求与回执，不启动 shell，也不需要本仓源码。

## 容器与更新

每个容器独立部署同一节点。仅将本机节点目录下的 `container-<容器名>` 私有子目录挂入对应容器（同一 UID，0700），不要挂载父目录。容器内设置 `TERMINAL_GATEWAY_NODE=container:<容器名>`，Socket 为挂载目录下的 `node.sock`。由部署端用本机令牌作为密钥、节点名（含 `container:`）作为 UTF-8 消息计算 HMAC-SHA256，仅将小写十六进制结果提供给该容器。容器需要 Bash、ps 和 `/workspace`。没有对应节点时拒绝执行。

受管更新只通过私有进程通道移交同一安装的连接与已有权限。冷启动或重装不自动授权。连接丢失先核实原命令，不要重发。

检查：`npm run typecheck`、`node --test test/terminal.test.ts`。Mobile 侧的 `test/terminal-nodes-test.mts` 使用本地 `pi-mobile-dev:1` 镜像验证两个断网临时容器。
