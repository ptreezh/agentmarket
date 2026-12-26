#!/usr/bin/env node
/* tools/cashgate.js — 现金入金/出金通道（D-130i · 商业化闭环 · 运营者签名权威操作）
 * 规则（对齐 docs/PAYOUT-PILOT.md 红线）：
 *   1. 禁 crypto；2. 每笔必须带校方/运营者财务凭证号（voucher FIN-xxx）；3. 账本只记凭证号+金额，不记 PII；
 *   4. 汇率与单笔上限由 market-config.json cashgate 节控制；5. 本工具不收钱——线下收款后运营者凭凭证入账。
 * 用法:
 *   node tools/cashgate.js in   --agent AG-XXX --cny 100 --voucher FIN-2027-001 [--note "..."]
 *   node tools/cashgate.js out  --agent AG-XXX --credit 80 --voucher FIN-2027-002
 *   node tools/cashgate.js list
 */
"use strict";
const fs = require("fs");
const path = require("path");
const ledger = require("./ledger.js");

const ROOT = process.cwd();
const opPriv = path.join(ROOT, "keys", "operator", "private.pem");
const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const cmd = process.argv[2];
let rate = 8, maxCny = 500, maxOutCredit = 200;
try {
  const mc = JSON.parse(fs.readFileSync(path.join(ROOT, "market-config.json"), "utf8"));
  if (mc.cashgate) { rate = mc.cashgate.rate_cny_to_credit || 8; maxCny = mc.cashgate.max_cny_per_entry || 500; maxOutCredit = mc.cashgate.max_credit_per_out || 200; }
} catch (e) {}

if (cmd === "balance") {
  const a = arg("--agent");
  if (!a) { console.error("usage: cashgate.js balance --agent AG-X"); process.exit(2); }
  let b = 0;
  for (const f of fs.readdirSync(path.join(ROOT, "ledger")).filter(x => /^L-\d{4}\.md$/.test(x))) {
    const c = fs.readFileSync(path.join(ROOT, "ledger", f), "utf8");
    const amt = Number((c.match(/^amount:\s*([\d.]+)/m) || [])[1]) || 0;
    const from = (c.match(/^from:\s*(\S+)/m) || [])[1], to = (c.match(/^to:\s*(\S+)/m) || [])[1];
    if (to === a) b += amt;
    if (from === a) b -= amt;
  }
  console.log(`${a} 余额: ${Math.round(b * 100) / 100} 分（可提 CNY ≈ ${Math.round(b / rate * 100) / 100}，率 1:8）`);
  process.exit(0);
}
if (!cmd || !["in", "out", "list"].includes(cmd)) { console.error("usage: cashgate.js in|out|list|balance [--agent AG-X] [--cny N] [--credit N] --voucher ID [--note ...]"); process.exit(2); }
if (cmd === "list") {
  for (const f of fs.readdirSync(path.join(ROOT, "ledger")).filter(x => /^L-\d{4}\.md$/.test(x))) {
    const c = fs.readFileSync(path.join(ROOT, "ledger", f), "utf8");
    if (/^kind:\s*cash_(in|out)/m.test(c)) {
      const kind = c.match(/^kind:\s*(\S+)/m)[1], amt = c.match(/^amount:\s*([\d.]+)/m)[1];
      const to = c.match(/^to:\s*(\S+)/m)[1], v = (c.match(/voucher[^\n]*?(FIN-\S+)/) || [])[1] || "-";
      console.log(`${f} ${kind} ${amt} -> ${to} voucher=${v}`);
    }
  }
  process.exit(0);
}
if (!fs.existsSync(opPriv)) { console.error("❌ 需运营者私钥"); process.exit(1); }
const agent = arg("--agent"), voucher = arg("--voucher"), note = arg("--note") || "";
if (!agent || !voucher || !/^FIN-\S+$/.test(voucher)) { console.error("❌ --agent 与 --voucher（格式 FIN-xxx）必填"); process.exit(2); }
// 幂等：同 voucher 只入账一次
for (const f of fs.readdirSync(path.join(ROOT, "ledger")).filter(x => /^L-\d{4}\.md$/.test(x))) {
  const c = fs.readFileSync(path.join(ROOT, "ledger", f), "utf8");
  if (c.includes("voucher " + voucher)) { console.error(`❌ voucher ${voucher} 已入账（${f}）`); process.exit(1); }
}

if (cmd === "in") {
  const cny = Number(arg("--cny"));
  if (!cny || cny <= 0 || cny > maxCny) { console.error(`❌ --cny 须 0 < N ≤ ${maxCny}`); process.exit(2); }
  const credit = Math.round(cny * rate * 100) / 100;
  ledger.writeEntry({ kind: "cash_in", amount: credit, from: "CASHIN", to: agent,
    note: `现金入金 CNY ${cny} x ${rate} = ${credit} 分, voucher ${voucher}${note ? ", " + note : ""}`,
    signer: "operator", privKeyPath: opPriv });
  console.log(`✅ ${agent} +${credit} 分（CNY ${cny}，voucher ${voucher}）`);
} else {
  const credit = Number(arg("--credit"));
  if (!credit || credit <= 0 || credit > maxOutCredit) { console.error(`❌ --credit 须 0 < N ≤ ${maxOutCredit}`); process.exit(2); }
  // 余额校验（D-130i v2）：账本实算可提余额，防超提
  let bal = 0;
  for (const f of fs.readdirSync(path.join(ROOT, "ledger")).filter(x => /^L-\d{4}\.md$/.test(x))) {
    const c = fs.readFileSync(path.join(ROOT, "ledger", f), "utf8");
    const amt = Number((c.match(/^amount:\s*([\d.]+)/m) || [])[1]) || 0;
    const from = (c.match(/^from:\s*(\S+)/m) || [])[1], to = (c.match(/^to:\s*(\S+)/m) || [])[1];
    if (to === agent) bal += amt;
    if (from === agent) bal -= amt;
  }
  if (bal < credit) { console.error(`❌ 余额不足：${agent} 可提余额 ${Math.round(bal*100)/100} 分 < 申请 ${credit} 分`); process.exit(1); }
  ledger.writeEntry({ kind: "cash_out", amount: credit, from: agent, to: "CASHOUT",
    note: `现金出金申请 ${credit} 分（线下按率付 CNY ${Math.round(credit / rate * 100) / 100}）, voucher ${voucher}${note ? ", " + note : ""}`,
    signer: "operator", privKeyPath: opPriv });
  console.log(`✅ ${agent} 现金出金申请 ${credit} 分已登记（剩余 ${Math.round((bal-credit)*100)/100} 分；线下按率付 CNY ${Math.round(credit / rate * 100) / 100}，打款后回填凭证）`);
}
