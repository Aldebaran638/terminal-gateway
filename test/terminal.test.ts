import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { activeMarker, endpoint, owners, PROTOCOL, type Frame, type Owner } from "../src/terminal-protocol.ts";

interface ReplyFrame {
  kind: "reply";
  seq: number;
  value?: unknown;
  error?: string;
}

function isReply(frame: Frame): frame is ReplyFrame {
  return frame.kind === "reply";
}

test("终端宿主：启动、打开、执行、预览、关闭与退役", async () => {
  const directory = mkdtempSync(join(tmpdir(), "terminal-gateway-"));
  const file = join(directory, "session.jsonl");
  writeFileSync(file, "");
  const previousWorkspace = process.env.PI_MOBILE_WORKSPACE;
  const previousPort = process.env.PI_MOBILE_PORT;
  process.env.PI_MOBILE_WORKSPACE = directory;
  process.env.PI_MOBILE_PORT = "terminal-gateway-test";
  const owner: Owner = { file, sessionId: "session-test", cwd: directory, anchor: null };
  const child = fork(new URL("../src/terminal-host.ts", import.meta.url), [String(process.pid)], {
    env: {
      ...process.env,
      PI_MOBILE_SOCKET: join(directory, "worker.sock"),
      PI_MOBILE_WORKSPACE: directory,
      PI_MOBILE_PORT: "terminal-gateway-test",
    },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const socket = endpoint(directory, file);
  const frames: Frame[] = [];
  const waiters = new Map<number, { resolve: (frame: ReplyFrame) => void; reject: (error: Error) => void }>();
  let ws: WebSocket | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("host 启动超时")), 10_000);
      child.once("error", reject);
      child.once("message", (message) => {
        if (message !== "ready") return;
        clearTimeout(timer);
        resolve();
      });
      child.send(owner);
    });
    assert.equal(existsSync(`${socket}.json`), true);
    assert.deepEqual(owners(directory), [{ ...owner, protocol: PROTOCOL }]);
    assert.equal(existsSync(activeMarker(file, owner.sessionId)), false);

    ws = new WebSocket(`ws+unix://${socket}:/`, "pi-terminal-v1");
    await new Promise<void>((resolve, reject) => {
      ws!.once("open", () => resolve());
      ws!.once("error", reject);
    });
    ws.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as Frame;
      frames.push(frame);
      if (!isReply(frame)) return;
      const waiter = waiters.get(frame.seq);
      if (!waiter) return;
      waiters.delete(frame.seq);
      if (frame.error) waiter.reject(new Error(frame.error));
      else waiter.resolve(frame);
    });
    const request = (seq: number, op: Record<string, unknown>) =>
      new Promise<ReplyFrame>((resolve, reject) => {
        waiters.set(seq, { resolve, reject });
        ws!.send(JSON.stringify({ seq, op }));
        const timer = setTimeout(() => {
          if (!waiters.delete(seq)) return;
          reject(new Error(`请求 ${seq} 超时`));
        }, 10_000);
        timer.unref();
      });

    const opened = await request(1, { kind: "open", name: "smoke", description: "test", cwd: directory });
    const terminal = opened.value as { id: string; state: string };
    assert.equal(terminal.state, "open");
    assert.equal(existsSync(activeMarker(file, owner.sessionId)), true);

    const executed = await request(2, { kind: "execute", id: terminal.id, command: "printf 'term-ok-42\\n'" });
    assert.equal((executed.value as { state: string }).state, "running");

    let previewText = "";
    for (let i = 0; i < 50; i++) {
      const preview = await request(100 + i, { kind: "preview", id: terminal.id });
      previewText = String(preview.value ?? "");
      if (previewText.includes("term-ok-42")) break;
      await delay(100);
    }
    assert.match(previewText, /term-ok-42/);

    let resultIds: string[] = [];
    for (let i = 0; i < 50; i++) {
      resultIds = frames
        .filter((frame): frame is Extract<Frame, { kind: "state" }> => frame.kind === "state")
        .flatMap((frame) => frame.results.map((result) => result.id));
      if (resultIds.length) break;
      await delay(100);
    }
    assert.ok(resultIds.length >= 1);
    await assert.rejects(request(3, { kind: "retire" }), /存活终端/);
    assert.equal(frames.some((frame) => frame.kind === "state" && frame.list.some((item) => item.id === terminal.id)), true);

    await request(5, { kind: "close", id: terminal.id });
    await assert.rejects(request(6, { kind: "retire" }), /未确认/);
    assert.equal(existsSync(activeMarker(file, owner.sessionId)), true);
    await request(7, { kind: "reported", ids: resultIds });
    assert.equal(existsSync(activeMarker(file, owner.sessionId)), false);
    await request(8, { kind: "retire" });
    await assert.rejects(request(9, { kind: "open", name: "late", description: "late", cwd: directory }), /退役/);
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGTERM");
        resolve();
      }, 3_000);
    });
    assert.equal(existsSync(`${socket}.json`), false);
  } finally {
    ws?.close();
    if (child.exitCode === null) child.kill("SIGTERM");
    await delay(100);
    if (previousWorkspace === undefined) delete process.env.PI_MOBILE_WORKSPACE;
    else process.env.PI_MOBILE_WORKSPACE = previousWorkspace;
    if (previousPort === undefined) delete process.env.PI_MOBILE_PORT;
    else process.env.PI_MOBILE_PORT = previousPort;
    rmSync(directory, { recursive: true, force: true });
  }
});
