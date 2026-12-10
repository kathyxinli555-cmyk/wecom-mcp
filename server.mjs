#!/usr/bin/env node
// WeCom MCP: send messages + read/write smart sheets via wecom-cli, on this computer or on a server (restricted SSH key).
// Everything writable is limited to the allowlists in config.json.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const config = JSON.parse(readFileSync(new URL("./config.json", import.meta.url), "utf8"));
const recipients = config.recipients; // { name: userid or chat_id }
const sheets = config.sheets; // { name: { docid, sheet_id } }

// With "ssh" in config.json: run wecom-cli on the server (the gate reads the payload from stdin).
// Without it: run the wecom-cli installed on this computer, as whoever ran `wecom-cli init` here.
function command(words, payload) {
  if (config.ssh) {
    const key = config.ssh.key.replace(/^~/, homedir());
    return ["ssh", ["-i", key, "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "LogLevel=ERROR",
      "-o", "ConnectTimeout=15", config.ssh.target, words], JSON.stringify(payload)];
  }
  const args = [...words.split(" "), "--json", JSON.stringify(payload)];
  // npm's Windows shim is a .cmd that can't be spawned without a shell, so run its JS entry with node.
  const js = config.cli || (process.platform === "win32" && join(process.env.APPDATA, "npm/node_modules/@wecom/cli/bin/wecom.js"));
  return js ? [process.execPath, [js, ...args], ""] : ["wecom-cli", args, ""];
}

export function wecom(words, payload) {
  const [cmd, args, stdin] = command(words, payload);
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      let json;
      try { json = JSON.parse(out); } catch {
        return reject(new Error(`wecom-cli exit ${code}: ${(err || out).trim().slice(0, 1000)}`));
      }
      if (json.errcode && json.errcode !== 0) return reject(new Error(`WeCom error ${json.errcode}: ${json.errmsg}`));
      delete json.security_notice; // CLI boilerplate, noise for the model
      delete json.extra_identity_context;
      resolve(json);
    });
    p.stdin.end(stdin);
  });
}

function sheetOf(name, write = false) {
  const s = sheets[name];
  if (!s) throw new Error(`表格 "${name}" 不在白名单里。可用：${Object.keys(sheets).join(", ")}`);
  if (write && s.readonly) throw new Error(`表格 "${name}" 是只读的，不能写入`);
  return s;
}

const ok = (data) => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
const wrap = (fn) => async (args) => {
  try { return ok(await fn(args)); } catch (e) {
    return { isError: true, content: [{ type: "text", text: String(e.message || e) }] };
  }
};

const server = new McpServer({ name: "wecom", version: "1.0.0" });
const sheetName = z.enum(Object.keys(sheets)).describe("白名单里的表格名");
const writableNames = Object.keys(sheets).filter((k) => !sheets[k].readonly);
const writableSheet = z.enum(writableNames).describe("可写的表格名");
const recordValues = z.record(z.string(), z.any()).describe("key 是列标题，value 是单元格值（文本列直接传字符串）");

// wecom-cli `message send` returns 853006 for this corp, so messages go through group-bot webhooks.
async function webhook(url, text) {
  if (!url.startsWith("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=")) throw new Error("config.json 里的群机器人地址不对");
  const res = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msgtype: "text", text: { content: text } }),
  });
  const json = await res.json();
  if (json.errcode !== 0) throw new Error(`WeCom error ${json.errcode}: ${json.errmsg}`);
  return json;
}

server.registerTool("send_message", {
  description: `用企业微信群机器人往群里发文本消息。只能发到白名单里的群：${Object.keys(recipients).join(", ")}`,
  inputSchema: {
    to: z.enum(Object.keys(recipients)).describe("群（白名单名字）"),
    text: z.string().min(1).max(2048),
  },
}, wrap(({ to, text }) => webhook(recipients[to], text)));

server.registerTool("sheet_list", {
  description: "读取白名单智能表格。type=fields 看列定义，type=records 看行数据（分页）。",
  inputSchema: {
    sheet: sheetName,
    type: z.enum(["records", "fields"]).default("records"),
    start: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(200).default(50),
  },
}, wrap(async ({ sheet, type, start, limit }) => {
  const s = sheetOf(sheet);
  const res = await wecom("smartsheet records list", { docid: s.docid, sheet_id: s.sheet_id, type, start, limit, key_type: "field_title" });
  if (type !== "records") return res;
  return {
    total: res.total, has_more: res.has_more, next: res.next,
    records: (res.records || []).map((r) => ({ record_id: r.record_id, updated: r.update_time, ...flatValues(r.values) })),
  };
}));

// Cells come back as [{text,...}] / [{imageUrl,...}] / numbers; turn each into one plain string.
export function flatCell(v) {
  if (!Array.isArray(v)) return v;
  return v.map((x) => (typeof x !== "object" || x === null) ? String(x)
    : x.text != null ? (x.link ? `${x.text}(${x.link})` : x.text)
    : x.imageUrl ? "[图片]" : x.name ? `[文件:${x.name}]` : JSON.stringify(x)).join("");
}
const flatValues = (values = {}) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, flatCell(v)]));

server.registerTool("sheet_add", {
  description: "往白名单智能表格新增行。",
  inputSchema: { sheet: writableSheet, records: z.array(recordValues).min(1).max(100) },
}, wrap(({ sheet, records }) => {
  const s = sheetOf(sheet, true);
  return wecom("smartsheet records add", {
    docid: s.docid, sheet_id: s.sheet_id, key_type: "field_title", records: records.map((values) => ({ values })),
  });
}));

server.registerTool("sheet_update", {
  description: "修改白名单智能表格里已有的行（按 record_id）。不支持删除。",
  inputSchema: {
    sheet: writableSheet,
    records: z.array(z.object({ record_id: z.string().min(1), values: recordValues })).min(1).max(100),
  },
}, wrap(({ sheet, records }) => {
  const s = sheetOf(sheet, true);
  return wecom("smartsheet records update", {
    docid: s.docid, sheet_id: s.sheet_id, key_type: "field_title", type: "update", records,
  });
}));

await server.connect(new StdioServerTransport());
