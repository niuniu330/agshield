/**
 * MCP 客户端（票 01 约束 1：stdio + streamable-HTTP 两种传输；认证只到静态 header，留 McpAuth 缝）。
 * 自写实现（JSON-RPC 2.0），协议零扩展（ADR-0014）；由 main 进程持有（票 03 §3）。
 */
import { spawn, type ChildProcess } from "node:child_process";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpStdioConfig {
  transport: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpHttpConfig {
  transport: "http";
  url: string;
  /** 静态 header（支持 ${ENV} 展开，由调用方负责）。 */
  headers?: Record<string, string>;
}

export type McpServerConfig = McpStdioConfig | McpHttpConfig;

export type McpExposure = "direct" | "hidden";

export interface McpToolDeclaration {
  name: string;
  description: string;
  inputSchema: object;
}

export interface McpContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface McpCallResult {
  content: McpContentPart[];
  isError: boolean;
  /** MCP 2025-06-18 的结构化工具结果（协议原样透传）。 */
  structuredContent?: unknown;
}

/** 认证缝（票 01：形状对齐 pi 的 AuthProvider；v1 只塞"返回常量"的实现）。 */
export interface McpAuth {
  token(): Promise<string | undefined> | string | undefined;
  onUnauthorized?(ctx: { serverId: string }): void;
}

export type McpStatus = "connecting" | "ready" | "error" | "closed";

export interface McpClient {
  readonly serverId: string;
  status(): McpStatus;
  lastError(): string | undefined;
  /** 就绪握手 + 工具清单。连接失败会进入 error 态并抛错。 */
  connect(): Promise<McpToolDeclaration[]>;
  tools(): McpToolDeclaration[];
  call(toolName: string, args: Record<string, unknown>, timeoutMs?: number): Promise<McpCallResult>;
  /** 关闭（stdio 会回收整个子进程树）。 */
  close(): Promise<void>;
}

let nextRequestId = 1;

interface JsonRpcResponse {
  jsonrpc: string;
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

export function createMcpClient(
  serverId: string,
  config: McpServerConfig,
  opts: { auth?: McpAuth; requestTimeoutMs?: number } = {},
): McpClient {
  const requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;
  let status: McpStatus = "connecting";
  let error: string | undefined;
  let tools: McpToolDeclaration[] = [];
  let sessionKind: "stdio" | "http" | null = null;

  // stdio 状态
  let child: ChildProcess | null = null;
  let stdioBuffer = "";
  const pendingStdio = new Map<number, (r: JsonRpcResponse) => void>();

  // http 状态
  let httpSessionId: string | undefined;

  function setStatus(s: McpStatus, err?: string): void {
    status = s;
    error = err;
  }

  function handleResponse(resp: JsonRpcResponse): void {
    const waiter = pendingStdio.get(resp.id);
    if (waiter) {
      pendingStdio.delete(resp.id);
      waiter(resp);
    }
  }

  function handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcResponse & { method?: string };
      if (typeof parsed.id === "number") handleResponse(parsed);
    } catch {
      // 非 JSON 行忽略
    }
  }

  async function startStdio(): Promise<void> {
    if (config.transport !== "stdio") throw new Error("not stdio config");
    const expandedEnv: Record<string, string> = { ...(process.env as Record<string, string>), ...(config.env ?? {}) };
    // env 值支持 ${ENV} 展开
    for (const [k, v] of Object.entries(expandedEnv)) {
      expandedEnv[k] = v.replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name: string) => process.env[name] ?? "");
    }
    child = spawn(config.command, config.args ?? [], {
      env: expandedEnv,
      cwd: config.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    sessionKind = "stdio";
    // EPIPE 防崩：子进程退出/管道关闭时 stdin.write 会异步发 error 事件，没有监听器就是 uncaughtException
    child.stdin?.on("error", (err) => {
      setStatus("error", `MCP stdin 写入失败（${err.message}）`);
      for (const [, waiter] of pendingStdio) {
        waiter({ jsonrpc: "2.0", id: -1, error: { code: -1, message: `MCP 进程管道已关闭：${err.message}` } });
      }
      pendingStdio.clear();
    });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdioBuffer += chunk;
      let idx: number;
      while ((idx = stdioBuffer.indexOf("\n")) >= 0) {
        const line = stdioBuffer.slice(0, idx);
        stdioBuffer = stdioBuffer.slice(idx + 1);
        handleLine(line);
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      // stderr 仅记入 lastError 备查
      error = chunk.slice(0, 2000);
    });
    child.on("error", (err) => {
      // spawn 失败（命令不存在等）：立即置错并放行所有等待者
      setStatus("error", err.message);
      for (const [, waiter] of pendingStdio) {
        waiter({ jsonrpc: "2.0", id: -1, error: { code: -1, message: err.message } });
      }
      pendingStdio.clear();
    });
    child.on("exit", (code) => {
      if (status !== "closed") setStatus("error", `MCP 进程退出 code=${code}${error ? ` stderr:${error.slice(0, 300)}` : ""}`);
      for (const [, waiter] of pendingStdio) {
        waiter({ jsonrpc: "2.0", id: -1, error: { code: -1, message: "MCP 进程已退出" } });
      }
      pendingStdio.clear();
    });
  }

  async function rpcStdio(method: string, params: Record<string, unknown> | undefined, timeoutMs: number, isNotification = false): Promise<Record<string, unknown> | undefined> {
    if (!child?.stdin?.writable) throw new Error("MCP stdio 不可写");
    const id = isNotification ? undefined : nextRequestId++;
    // notification 不带 id 字段
    const wire = id !== undefined ? { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) } : { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    try {
      child.stdin.write(JSON.stringify(wire) + "\n");
    } catch (err) {
      throw new Error(`MCP stdio 写入失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (id === undefined) return undefined;
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingStdio.delete(id);
        reject(new Error(`MCP 请求超时（${method}）`));
      }, timeoutMs);
      pendingStdio.set(id, (resp) => {
        clearTimeout(timer);
        if (resp.error) reject(new Error(resp.error.message));
        else resolve(resp.result ?? {});
      });
    });
  }

  async function rpcHttp(method: string, params: Record<string, unknown> | undefined, timeoutMs: number, isNotification = false): Promise<Record<string, unknown> | undefined> {
    if (config.transport !== "http") throw new Error("not http config");
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(config.headers ?? {}),
    };
    if (opts.auth) {
      const token = await opts.auth.token();
      if (token) headers.authorization = `Bearer ${token}`;
    }
    if (httpSessionId) headers["mcp-session-id"] = httpSessionId;
    const id = isNotification ? undefined : nextRequestId++;
    const wire = id !== undefined ? { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) } : { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`MCP 请求超时（${method}）`)), timeoutMs);
    try {
      const res = await fetch(config.url, { method: "POST", headers, body: JSON.stringify(wire), signal: controller.signal });
      if (res.status === 401) {
        opts.auth?.onUnauthorized?.({ serverId });
        throw new Error(`MCP 认证失败（401，${serverId}）`);
      }
      if (!res.ok) throw new Error(`MCP HTTP ${res.status}（${method}）`);
      const sid = res.headers.get("mcp-session-id");
      if (sid) httpSessionId = sid;
      if (id === undefined) return undefined;
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream")) {
        // SSE 响应：读到包含本 id 的 data 行为止
        const text = await res.text();
        for (const line of text.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          try {
            const parsed = JSON.parse(trimmed.slice(5).trim()) as JsonRpcResponse;
            if (parsed.id === id) {
              if (parsed.error) throw new Error(parsed.error.message);
              return parsed.result ?? {};
            }
          } catch (e) {
            if (e instanceof Error && e.message && !/JSON/i.test(e.message)) throw e;
          }
        }
        throw new Error("MCP SSE 响应缺少结果");
      }
      const parsed = (await res.json()) as JsonRpcResponse;
      if (parsed.error) throw new Error(parsed.error.message);
      return parsed.result ?? {};
    } finally {
      clearTimeout(timer);
    }
  }

  async function rpc(method: string, params: Record<string, unknown> | undefined, timeoutMs = requestTimeoutMs, isNotification = false): Promise<Record<string, unknown> | undefined> {
    if (sessionKind === "stdio") return rpcStdio(method, params, timeoutMs, isNotification);
    if (sessionKind === "http") return rpcHttp(method, params, timeoutMs, isNotification);
    throw new Error("MCP 客户端未连接");
  }

  async function connect(): Promise<McpToolDeclaration[]> {
    try {
      if (config.transport === "stdio") await startStdio();
      else sessionKind = "http";
      await rpc("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "agshield", version: "0.1.0" },
      });
      await rpc("notifications/initialized", undefined, requestTimeoutMs, true);
      const result = await rpc("tools/list", {});
      const list = (result?.tools as Array<Record<string, unknown>> | undefined) ?? [];
      tools = list.map((t) => ({
        name: String(t.name ?? ""),
        description: String(t.description ?? ""),
        inputSchema: (t.inputSchema as object) ?? { type: "object", properties: {} },
      })).filter((t) => t.name.length > 0);
      setStatus("ready");
      return tools;
    } catch (err) {
      setStatus("error", err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function call(toolName: string, args: Record<string, unknown>, timeoutMs = requestTimeoutMs): Promise<McpCallResult> {
    const result = await rpc("tools/call", { name: toolName, arguments: args }, timeoutMs);
    const content = (result?.content as McpContentPart[] | undefined) ?? [];
    return { content, isError: result?.isError === true, structuredContent: result?.structuredContent };
  }

  async function close(): Promise<void> {
    setStatus("closed");
    if (child) {
      const c = child;
      child = null;
      // Windows 无优雅信号：回收整个进程树（票 03 §7）
      if (process.platform === "win32" && c.pid) {
        await new Promise<void>((resolve) => {
          const tk = spawn("taskkill", ["/pid", String(c.pid), "/T", "/F"], { windowsHide: true });
          tk.on("exit", () => resolve());
          tk.on("error", () => resolve());
          setTimeout(resolve, 3000);
        });
      } else {
        c.kill();
      }
    }
  }

  return {
    serverId,
    status: () => status,
    lastError: () => error,
    connect,
    tools: () => tools,
    call,
    close,
  };
}
