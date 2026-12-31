// One private control socket per execution node. Shells and their output stay in session hosts.
import { fork } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Value } from "typebox/value";
import { activeMarker, endpoint, Owner, owners } from "./terminal-protocol.ts";

const socket = process.env.TERMINAL_GATEWAY_SOCKET;
const token = process.env.TERMINAL_GATEWAY_TOKEN;
delete process.env.TERMINAL_GATEWAY_TOKEN;
if (!socket || !path.isAbsolute(socket) || !token || !/^[a-zA-Z0-9._~-]{16,512}$/.test(token)) throw new Error("Missing private socket or token");
const target = process.env.TERMINAL_GATEWAY_NODE ?? "host";
if (target !== "host" && (!/^container:[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(target) || !fs.existsSync("/.dockerenv"))) throw new Error("Invalid execution node");
const directory = path.dirname(socket);
const stat = fs.lstatSync(directory);
if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error("Expected private socket directory");
const starting = new Set<string>();

const server = http.createServer(async (req, res) => {
	if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
	if (req.method === "GET" && req.url === "/healthz") return res.end('{}');
	if (req.method !== "POST" || req.url !== "/invoke") return res.writeHead(404).end();
	let body: unknown;
	try {
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > 16384) return res.writeHead(413).end();
			chunks.push(chunk);
		}
		body = JSON.parse(Buffer.concat(chunks).toString());
	} catch { return res.writeHead(400).end(); }
	if (!body || typeof body !== "object" || !("op" in body)) return res.writeHead(400).end();
	if (body.op === "owners") return res.end(JSON.stringify(owners(directory)));
	if (body.op === "busy") {
		const registered = owners(directory);
		const busy = registered.length !== starting.size || registered.some(item => fs.existsSync(activeMarker(item.file, item.sessionId)));
		// Only inspect marker names in dedicated mounts, never read a container's files.
		try {
			const active = target === "host" && fs.readdirSync(directory, { withFileTypes: true }).some(entry =>
				entry.isDirectory() && entry.name.startsWith("container-") &&
				fs.readdirSync(path.join(directory, entry.name)).some(name => name.endsWith(".active")));
			return res.end(JSON.stringify(busy || active));
		} catch { return res.writeHead(503).end(); }
	}
	if ((body.op !== "attach" && body.op !== "open") || !("owner" in body)) return res.writeHead(400).end();
	if (!("target" in body) || body.target !== target) return res.writeHead(403).end();
	const owner = body.owner;
	if (!Value.Check(Owner, owner) || !path.isAbsolute(owner.file) || !path.isAbsolute(owner.cwd) || !owner.sessionId) return res.writeHead(400).end();
	if (target !== "host" && (owner.cwd !== "/workspace" || owner.anchor !== null)) return res.writeHead(403).end();
	const address = endpoint(directory, owner.file);
	if (fs.existsSync(`${address}.json`)) return res.end(path.basename(address));
	if (body.op === "attach") return res.end(fs.existsSync(activeMarker(owner.file, owner.sessionId)) ? "lost" : "absent");
	if (starting.has(address) || fs.existsSync(address)) return res.writeHead(409).end();
	starting.add(address);
	try {
		const child = fork(new URL("./terminal-host.ts", import.meta.url), [String(process.pid)], {
			env: { ...process.env, PI_MOBILE_SOCKET: socket }, stdio: ["ignore", "ignore", "inherit", "ipc"], detached: true,
		});
		child.once("exit", () => {
			starting.delete(address);
			if (!res.writableEnded) res.writeHead(503).end();
		});
		child.on("error", () => {
			if (!child.pid) starting.delete(address);
			if (!res.writableEnded) res.writeHead(503).end();
		});
		child.once("message", message => {
			if (message === "ready" && !res.writableEnded) res.end(path.basename(address));
		});
		child.send(owner);
	} catch {
		starting.delete(address);
		res.writeHead(503).end();
	}
});
server.listen(socket, () => process.send?.("ready"));
