#!/usr/bin/env node
/* tools/geo-report.js — GEO 轮次报告自动生成（docs/geo-service/v3-final.md 实施项 4）
 * 从 probe 提交+结算事件自动生成轮次报告页（零人工）：提及率/渠道矩阵/引用清单/证据哈希/worker 匿名指纹。
 * 用法: node tools/geo-report.js <taskId> <CLIENT>
 * 输出: docs/geo-reports/<CLIENT>/<round>/index.md
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = process.cwd();
const taskId = process.argv[2], cl = process.argv[3];
if (!taskId || !cl) { console.error("usage: geo-report.js <taskId> <CLIENT>"); process.exit(2); }
const taskDir = path.join(ROOT, "tasks", taskId);
if (!fs.existsSync(taskDir)) { console.error("❌ 任务不存在"); process.exit(2); }

const glob = (dir, re) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => re.test(f)) : [];
const probes = glob(path.join(taskDir, "result"), /^probe-.+\.json$/);
const rows = [];
let rejectedSlots = glob(path.join(taskDir, "events"), /^rejected-/).length;

for (const f of probes) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(taskDir, "result", f), "utf8"));
    const fp = (fs.readFileSync(path.join(ROOT, "agents", j.worker || "", "agent.md"), "utf8").match(/^key_fingerprint:\s*SHA256:(\S{6})/) || [])[1];
    rows.push(Object.assign({ file: f, worker_fp6: fp || "anon", round_ok: j.round_id === process.argv[4] }, j));
  } catch (e) { rows.push({ file: f, parse_error: e.message }); }
}

// 汇总
const valid = rows.filter(r => !r.parse_error);
const mentionByKw = {}, chanByKw = {};
for (const t of (valid.flatMap(r => r.tests || []))) {
  mentionByKw[t.keyword] = mentionByKw[t.keyword] || { n: 0, hit: 0 };
  mentionByKw[t.keyword].n++;
  if (t.mention_found) mentionByKw[t.keyword].hit++;
  chanByKw[t.keyword] = Object.assign(chanByKw[t.keyword] || {}, { [t.channel]: 1 });
}
const kwNames = Object.keys(mentionByKw);
const ci = n => n ? "±" + Math.round(49 / Math.sqrt(n) * 10) / 10 + "% (95% CI, p=0.5 最坏)" : "-";

let md = `# GEO 轮次报告 · ${cl} / ${taskId}\n\n`;
md += `- 生成: ${new Date().toISOString()}（tools/geo-report.js 全自动，零人工）\n`;
md += `- Probe 收到: **${probes.length}** ｜ 解析成功: ${valid.length} ｜ 发布者驳回槽: ${rejectedSlots}\n`;
md += `- 覆盖声明: 试点样本量下 AI 可见度率为趋势级观测（对标白皮书口径：品牌在 AI 答案中被提及/引用的比率）（95% CI 半宽约 ±30%@p=0.5），非司法级证明\n`;
md += `- 词表以匿名代号披露（词1/词2…），映射表客户自持\n\n`;
md += `## AI 可见度率（AI Visibility Rate · 按词）\n\n| 检索词代号 | probe 数 | 提及 | 提及率 | 置信 |\n|---|---|---|---|---|\n`;
for (const k of kwNames) {
  const s = mentionByKw[k];
  md += `| ${k.replace(/^词?(\d*)$/, "词$1") || k} | ${s.n} | ${s.hit} | ${Math.round(s.hit / s.n * 100)}% | ${ci(s.n)} |\n`;
}
if (!kwNames.length) md += `| - | 0 | - | 覆盖不足（本轮无有效 probe） | - |\n`;

md += `\n## 渠道矩阵\n\n| 词 | 渠道 |\n|---|---|\n`;
for (const k of kwNames) md += `| ${k} | ${Object.keys(chanByKw[k]).join(", ")} |\n`;

md += `\n## 引用清单\n\n`;
let citeN = 0;
for (const r of valid) {
  for (const t of (r.tests || [])) for (const c of (t.citations || [])) {
    citeN++;
    md += `- [${citeN}] ${t.keyword} @ ${t.channel}: [${c.title || c.url}](${c.url}) — "${String(c.quote || "").slice(0, 60)}…"\n`;
  }
}
if (!citeN) md += `（本轮无引用）\n`;

md += `\n## 证据与 worker（匿名指纹）\n\n| probe 文件 | worker | 提问时间 | egress.geo |\n|---|---|---|---|\n`;
for (const r of valid) md += `| ${r.file} | SHA256:${r.worker_fp6}… | ${r.tests?.[0]?.asked_at || r.probe_ts || "-"} | ${r.egress?.geo || "-"} |\n`;
md += `\n> 每条证据的 sha256 与签名事件见 tasks/${taskId}/ （append-only，可独立验签）。\n`;

const outDir = path.join(ROOT, "docs", "geo-reports", cl, String(process.argv[4] || taskId));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "index.md"), md);
console.log(md);
console.log(`\n✅ 报告已写入 docs/geo-reports/${cl}/${process.argv[4] || taskId}/index.md`);
