// Smoke check: node check.mjs  (reads the test sheet through the MCP over stdio; sends nothing)
import assert from "node:assert";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "check", version: "1" });
await client.connect(new StdioClientTransport({ command: "node", args: ["server.mjs"], cwd: import.meta.dirname }));
const names = (await client.listTools()).tools.map((t) => t.name).sort();
assert.deepStrictEqual(names, ["send_message", "sheet_add", "sheet_list", "sheet_update"]);

const bad = await client.callTool({ name: "sheet_list", arguments: { sheet: "正式表" } });
assert.ok(bad.isError, "non-allowlisted sheet must be rejected");

const ro = await client.callTool({ name: "sheet_add", arguments: { sheet: "售后登记表", records: [{ x: "y" }] } });
assert.ok(ro.isError, "read-only sheet must reject writes");
const rr = await client.callTool({ name: "sheet_list", arguments: { sheet: "售后登记表", limit: 1 } });
assert.ok(!rr.isError, rr.content[0].text);

const r = await client.callTool({ name: "sheet_list", arguments: { sheet: "测试表", type: "fields" } });
assert.ok(!r.isError, r.content[0].text);
console.log(r.content[0].text.slice(0, 600));
console.log("CHECK OK");
await client.close();
