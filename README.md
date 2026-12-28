# terminal-gateway

Pi Mobile 的每会话 PTY 宿主与私有重连协议。一个会话一个管家进程，通过 supervisor 私有目录中的 Unix Socket 通信，不监听网络端口。

## 职责

- `src/terminal-protocol.ts`：版本化私有协议、Owner、终端操作和 Socket 路径。
- `src/terminal-host.ts`：持有 PTY 的独立进程；支持 open / execute / read / write / cancel / preview / close / retire。
- `src/terminal-link.ts`：Pi Mobile worker 侧客户端；负责启动、校验、重连、旧宿主退役和待办请求。
- `plugin.json`：插件清单草案（`node-agent`，提供 `terminal` 工具）。

宿主进程在 Pi Mobile worker 更新时继续存活，新 worker 通过 Socket 接回原终端。没有存活终端时，协议 `retire` 允许旧代码宿主退场并由新 worker 重建。

## 运行

```bash
npm install --ignore-scripts
npm run typecheck
npm test
```

当前第一版继续复用 `@aldebaran638/pi-runtime` 的 `PersistentTerminals` 作为 PTY 后端。

后续多容器阶段会在此仓库增加容器级 node agent：每个容器一个管家，管理该容器内多个会话终端，并主动通过认证通道连接平台控制面；终端始终与工作目录和进程位于同一容器。
