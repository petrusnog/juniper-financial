"use strict";
/* juniper-financial — finanças pessoais. JS puro, sem build.
   Armazenamento: banco do artefato Claude (se existir) ou localStorage do navegador.
   Para migrar para outro backend (ex.: VPC), troque só o bloco "storage" por uma implementação
   da mesma interface (watch, add, put, update, remove, setBudget, addRec, removeRec, restore). */

const APP = "juniper-financial", SCHEMA = 1;
const EXP = ["Moradia", "Mercado", "Transporte", "Saúde", "Lazer", "Educação", "Assinaturas", "Outros"];
const INC = ["Salário", "Extra", "Investimentos", "Outros"];
const TABS = ["mes", "fixos", "dados"];

const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, "0");
const brl = c => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const uid = p => p + Date.now() + Math.random().toString(36).slice(2, 6);
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") e.className = v;
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

const today = new Date();
let cur = { y: today.getFullYear(), m: today.getMonth() };
let txs = [], budgets = {}, recs = [], fresh = false, loaded = false, store = null, pending = null;
const sent = new Set();
const key = () => cur.y + "-" + pad(cur.m + 1);

/* ====================== storage ====================== */
function localStore() {
  const K = "fin-v1";
  const load = () => { try { const d = JSON.parse(localStorage.getItem(K)) || {}; return { tx: d.tx || [], b: d.b || {}, r: d.r || [] }; } catch (e) { return { tx: [], b: {}, r: [] }; } };
  const save = d => { try { localStorage.setItem(K, JSON.stringify(d)); } catch (e) {} };
  let cb = null;
  const emit = () => { const d = load(); cb && cb(d.tx, d.b, d.r, true); };
  const mut = f => { const d = load(); f(d); save(d); emit(); };
  const merge = (arr, items) => items.forEach(x => { const i = arr.findIndex(y => y.id === x.id); if (i < 0) arr.push(x); else arr[i] = x; });
  return {
    kind: "local", label: "salvo só neste navegador",
    where: "Os dados estão no localStorage deste navegador e aparelho. Se você limpar os dados do site, eles se perdem: exporte um backup com frequência.",
    watch(f) { cb = f; emit(); },
    add(t) { mut(d => { d.tx.push({ ...t, id: uid("l") }); }); },
    put(id, t) { mut(d => { if (!d.tx.some(x => x.id === id)) d.tx.push({ ...t, id }); }); },
    update(id, p) { mut(d => { const x = d.tx.find(x => x.id === id); if (x) Object.assign(x, p); }); },
    remove(id) { mut(d => { d.tx = d.tx.filter(x => x.id !== id); }); },
    setBudget(c, v) { mut(d => { if (v > 0) d.b[c] = v; else delete d.b[c]; }); },
    addRec(r) { mut(d => { d.r.push({ ...r, id: uid("r") }); }); },
    removeRec(id) { mut(d => { d.r = d.r.filter(x => x.id !== id); }); },
    restore({ tx, b, r }) { mut(d => { merge(d.tx, tx); merge(d.r, r); Object.assign(d.b, b); }); }
  };
}

async function dbStore() {
  if (!self.claude || !self.claude.use) return null;
  const db = await claude.use("db"), user = await claude.use("user");
  if (!db || !user) return null;
  const id = await user.id(), base = "data/users/" + id;
  const txc = db.collection(base), bc = db.collection(base + "/lists/budgets"), rc = db.collection(base + "/lists/recurring");
  let T = [], B = {}, R = [], cb = null, fr = false;
  const got = { t: 0, b: 0, r: 0 };
  const emit = () => { if (got.t && got.b && got.r && cb) cb(T, B, R, fr); };
  const body = o => { const { id: _, ...rest } = o; return rest; };
  return {
    kind: "db", label: "salvo na sua conta (privado)",
    where: "Os dados estão no banco do artefato, na sua área privada (data/users/<seu id>), ligada à sua conta Claude. Exporte um backup JSON se quiser guardar uma cópia ou migrar para outro lugar.",
    watch(f) {
      cb = f;
      txc.onSnapshot(s => { T = s.docs.map(d => ({ ...d.data(), id: d.id })); got.t = 1; fr = !s.metadata.fromCache; emit(); });
      bc.onSnapshot(s => { B = {}; s.docs.forEach(d => B[d.id] = d.data().value); got.b = 1; emit(); });
      rc.onSnapshot(s => { R = s.docs.map(d => ({ ...d.data(), id: d.id })); got.r = 1; emit(); });
    },
    add(t) { return txc.doc(uid("t")).set(t); },
    put(id, t) { return txc.doc(id).set(t); },
    update(id, p) { return txc.doc(id).update(p); },
    remove(id) { return txc.doc(id).delete(); },
    setBudget(c, v) { const r = bc.doc(c); return v > 0 ? r.set({ value: v }) : r.delete(); },
    addRec(r) { return rc.doc(uid("r")).set(r); },
    removeRec(id) { return rc.doc(id).delete(); },
    async restore({ tx, b, r }) {
      const jobs = [
        ...tx.map(t => () => txc.doc(t.id).set(body(t))),
        ...Object.entries(b).map(([c, v]) => () => bc.doc(c).set({ value: v })),
        ...r.map(x => () => rc.doc(x.id).set(body(x)))
      ];
      for (let i = 0; i < jobs.length; i += 20) await Promise.all(jobs.slice(i, i + 20).map(j => j()));
    }
  };
}

/* ====================== fixos: gera os lançamentos do mês aberto ====================== */
function generate() {
  if (!store || !fresh) return;
  const ym = key(), have = new Set(txs.map(t => t.id)), last = new Date(cur.y, cur.m + 1, 0).getDate(), todo = [];
  recs.forEach(r => {
    if (r.start > ym) return;
    const id = "r_" + r.id + "_" + ym;
    if (have.has(id) || sent.has(id)) return;
    sent.add(id);
    todo.push([id, { type: r.type, amount: r.amount, category: r.category, desc: r.desc, date: ym + "-" + pad(Math.min(r.day, last)), recId: r.id, ym, paid: false }]);
  });
  todo.forEach(([id, t]) => store.put(id, t));
}

/* ====================== render ====================== */
function render() {
  generate();
  renderMes(); renderFixos(); renderDados();
}

function renderMes() {
  const ym = key();
  const ml = new Date(cur.y, cur.m, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  $("mlabel").textContent = ml.charAt(0).toUpperCase() + ml.slice(1);
  const list = txs.filter(t => !t.skipped && t.date && t.date.startsWith(ym)).sort((a, b) => b.date.localeCompare(a.date));
  const sum = f => list.filter(f).reduce((s, t) => s + t.amount, 0);
  const inc = sum(t => t.type === "income"), exp = sum(t => t.type === "expense");
  const pI = sum(t => t.type === "income" && t.recId && !t.paid), pE = sum(t => t.type === "expense" && t.recId && !t.paid);
  $("inc").textContent = brl(inc); $("exp").textContent = brl(exp);
  $("pendI").textContent = pI ? "a receber: " + brl(pI) : "\u00a0";
  $("pendE").textContent = pE ? "a pagar: " + brl(pE) : "\u00a0";
  const bal = inc - exp; $("bal").textContent = brl(bal); $("bal").className = "v " + (bal >= 0 ? "ok" : "bad");

  const L = $("list"); L.textContent = "";
  $("empty").hidden = list.length > 0;
  list.forEach(t => {
    const isInc = t.type === "income", tr = el("tr");
    tr.append(el("td", {}, t.date.slice(8, 10) + "/" + t.date.slice(5, 7)));
    const d = el("td", { class: "ellip", title: t.desc || t.category }, t.desc || t.category);
    if (t.recId) d.prepend(el("span", { class: "pill info" }, "fixo"), " ");
    tr.append(d, el("td", {}, t.category));
    const vtd = el("td", { class: "num" });
    const stat = el("td");
    if (t.recId) {
      const amt = el("input", { class: "lim", type: "number", step: "0.01", min: "0.01", value: t.amount / 100, title: "Ajustar o valor só deste mês" });
      amt.setAttribute("aria-label", "Valor deste mês");
      amt.onchange = () => { const c = Math.round(parseFloat(amt.value) * 100); if (c > 0) store.update(t.id, { amount: c }); else amt.value = t.amount / 100; };
      vtd.append(amt);
      const p = el("button", { class: "pay" + (t.paid ? " on" : "") }, t.paid ? (isInc ? "✓ Recebido" : "✓ Pago") : (isInc ? "A receber" : "A pagar"));
      p.onclick = () => store.update(t.id, { paid: !t.paid });
      stat.append(p);
    } else {
      vtd.append(el("b", { class: isInc ? "ok" : "bad" }, (isInc ? "+" : "−") + brl(t.amount)));
    }
    const x = el("button", { class: "x", title: "Excluir", "aria-label": "Excluir" }, "✕");
    x.onclick = () => t.recId ? store.update(t.id, { skipped: true }) : store.remove(t.id);
    tr.append(vtd, stat, el("td", {}, x));
    L.append(tr);
  });

  const C = $("cats"); C.textContent = "";
  EXP.forEach(c => {
    const spent = list.filter(t => t.type === "expense" && t.category === c).reduce((s, t) => s + t.amount, 0);
    const lim = budgets[c] || 0;
    const pct = lim ? Math.min(100, spent / lim * 100) : (exp ? spent / exp * 100 : 0);
    const inp = el("input", { class: "lim", type: "number", min: "0", step: "1", placeholder: "meta", value: lim ? lim / 100 : "" });
    inp.setAttribute("aria-label", "Meta de " + c);
    inp.onchange = () => store.setBudget(c, Math.round((parseFloat(inp.value) || 0) * 100));
    const i = el("i");
    i.style.width = pct + "%";
    if (lim && spent > lim) i.style.background = "var(--bad)";
    else if (lim && spent > lim * .8) i.style.background = "var(--warn)";
    C.append(el("div", {}, el("div", { class: "row" }, el("span", {}, c), el("span", {}, brl(spent) + " / ", inp)), el("div", { class: "bar" }, i)));
  });
}

function renderFixos() {
  const RC = $("recs"); RC.textContent = "";
  $("recs-empty").hidden = recs.length > 0;
  recs.slice().sort((a, b) => a.day - b.day).forEach(r => {
    const x = el("button", { class: "x", title: "Parar de lançar nos próximos meses", "aria-label": "Excluir fixo" }, "✕");
    x.onclick = () => store.removeRec(r.id);
    RC.append(el("tr", {},
      el("td", {}, String(r.day)),
      el("td", { class: "ellip" }, r.desc, r.type === "income" ? el("span", { class: "pill ok" }, "receita") : ""),
      el("td", {}, r.category),
      el("td", { class: "num" }, el("b", { class: r.type === "income" ? "ok" : "bad" }, brl(r.amount))),
      el("td", {}, x)));
  });
}

function renderDados() {
  const n = txs.filter(t => !t.skipped).length;
  $("counts").textContent = loaded ? `${n} lançamentos · ${Object.keys(budgets).length} metas · ${recs.length} fixos` + (fresh ? "" : " (ainda sincronizando…)") : "carregando…";
  ["ex-json", "ex-csv", "ex-copy"].forEach(id => $(id).disabled = !loaded);
  $("where").textContent = store ? store.where : "";
}

/* ====================== exportar ====================== */
function snapshot() {
  return {
    app: APP, schema: SCHEMA, exportedAt: new Date().toISOString(),
    transactions: txs.map(t => ({ ...t })).sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id.localeCompare(b.id)),
    budgets: Object.entries(budgets).map(([category, value]) => ({ category, value })),
    recurring: recs.map(r => ({ ...r })).sort((a, b) => a.id.localeCompare(b.id))
  };
}
const csvCell = v => {
  let s = String(v == null ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;           // evita injeção de fórmula em planilhas
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
function toCsv() {
  const rows = [["data", "tipo", "categoria", "descricao", "valor", "status", "fixo_id"]];
  txs.filter(t => !t.skipped && t.date).sort((a, b) => a.date.localeCompare(b.date)).forEach(t =>
    rows.push([t.date, t.type === "income" ? "receita" : "despesa", t.category, t.desc || "", (t.amount / 100).toFixed(2), t.recId ? (t.paid ? "pago" : "pendente") : "", t.recId || ""]));
  return "\ufeff" + rows.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
function note(id, text, cls) { const n = $(id); n.textContent = text; n.className = "note " + (cls || ""); n.hidden = !text; }

async function saveFile(filename, data, mime) {
  try {
    const dl = self.claude && self.claude.use ? await claude.use("downloads") : null;
    if (dl) { await dl.save({ filename, data }); return "ok"; }
  } catch (e) {
    if (e && e.code === "declined") return "declined";
    if (self.claude && self.claude.use) return "unavailable";      // dentro do artefato não há download direto
  }
  if (self.claude && self.claude.use) return "unavailable";
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = el("a", { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "ok";
}
const stamp = () => today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());
async function doExport(kind) {
  const json = kind === "json";
  const data = json ? JSON.stringify(snapshot(), null, 2) : toCsv();
  const r = await saveFile(`${APP}-${stamp()}.${kind}`, data, json ? "application/json" : "text/csv");
  if (r === "ok") note("ex-msg", "Arquivo gerado.", "okk");
  else if (r === "declined") note("ex-msg", "Download cancelado.", "warn");
  else note("ex-msg", "Este ambiente não permite baixar arquivos. Use “Copiar JSON” e cole em um arquivo .json.", "warn");
}
$("ex-json").onclick = () => doExport("json");
$("ex-csv").onclick = () => doExport("csv");
$("ex-copy").onclick = async () => {
  try { await navigator.clipboard.writeText(JSON.stringify(snapshot(), null, 2)); note("ex-msg", "JSON copiado para a área de transferência.", "okk"); }
  catch (e) { note("ex-msg", "O navegador bloqueou a cópia. Tente o botão de exportar.", "warn"); }
};

/* ====================== importar ====================== */
const ID = /^[A-Za-z0-9_.-]{1,100}$/, DATE = /^\d{4}-\d{2}-\d{2}$/, YM = /^\d{4}-\d{2}$/;
const str = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
function cleanTx(x) {
  if (!x || !ID.test(x.id)) return null;
  if (!["income", "expense"].includes(x.type) || !Number.isInteger(x.amount) || x.amount <= 0 || !DATE.test(x.date || "")) return null;
  const o = { id: x.id, type: x.type, amount: x.amount, category: str(x.category, 40) || "Outros", desc: str(x.desc, 80), date: x.date };
  if (x.recId && ID.test(x.recId)) { o.recId = x.recId; o.ym = YM.test(x.ym || "") ? x.ym : x.date.slice(0, 7); o.paid = x.paid === true; }
  if (x.skipped === true) o.skipped = true;
  return o;
}
function cleanRec(x) {
  if (!x || !ID.test(x.id) || !["income", "expense"].includes(x.type) || !Number.isInteger(x.amount) || x.amount <= 0) return null;
  if (!Number.isInteger(x.day) || x.day < 1 || x.day > 31 || !YM.test(x.start || "")) return null;
  return { id: x.id, type: x.type, amount: x.amount, day: x.day, category: str(x.category, 40) || "Outros", desc: str(x.desc, 80), start: x.start };
}
function parseBackup(text) {
  let d; try { d = JSON.parse(text); } catch (e) { throw new Error("O arquivo não é um JSON válido."); }
  if (!d || d.app !== APP) throw new Error("Este arquivo não é um backup do juniper-financial.");
  if (d.schema !== SCHEMA) throw new Error("Versão de schema não suportada: " + d.schema);
  let bad = 0;
  const pick = (arr, f) => (Array.isArray(arr) ? arr : []).map(f).filter(x => { if (!x) bad++; return x; });
  const tx = pick(d.transactions, cleanTx), r = pick(d.recurring, cleanRec), b = {};
  (Array.isArray(d.budgets) ? d.budgets : []).forEach(x => {
    if (x && EXP.includes(x.category) && Number.isInteger(x.value) && x.value > 0) b[x.category] = x.value; else bad++;
  });
  return { tx, b, r, bad };
}
$("imp-file").onchange = async e => {
  const f = e.target.files[0]; pending = null; $("imp-panel").hidden = true; note("imp-msg", "");
  if (!f) return;
  if (f.size > 20 * 1024 * 1024) return note("imp-msg", "Arquivo grande demais (limite 20 MB).", "err");
  try {
    pending = parseBackup(await f.text());
    $("imp-sum").textContent = `Encontrados: ${pending.tx.length} lançamentos, ${Object.keys(pending.b).length} metas, ${pending.r.length} fixos` + (pending.bad ? ` (${pending.bad} registros inválidos serão ignorados)` : "") + ". Registros com o mesmo id serão sobrescritos.";
    $("imp-panel").hidden = false;
  } catch (err) { note("imp-msg", err.message, "err"); }
};
$("imp-cancel").onclick = () => { pending = null; $("imp-panel").hidden = true; $("imp-file").value = ""; };
$("imp-ok").onclick = async () => {
  if (!pending || !store) return;
  const p = pending; pending = null; $("imp-panel").hidden = true; $("imp-file").value = "";
  note("imp-msg", "Importando…");
  try { await store.restore(p); note("imp-msg", `Importação concluída: ${p.tx.length} lançamentos, ${Object.keys(p.b).length} metas, ${p.r.length} fixos.`, "okk"); }
  catch (err) { note("imp-msg", "Falha ao importar: " + (err && err.message || err), "err"); }
};

/* ====================== formulários e navegação ====================== */
function fillCats(sel, type) {
  sel.textContent = "";
  (type === "income" ? INC : EXP).forEach(c => sel.append(el("option", {}, c)));
}
const typeNow = () => document.querySelector("input[name=type]:checked").value;
document.querySelectorAll("input[name=type]").forEach(r => r.onchange = () => fillCats($("cat"), typeNow()));
$("r-type").onchange = () => fillCats($("r-cat"), $("r-type").value);

$("f").onsubmit = async e => {
  e.preventDefault();
  const amount = Math.round(parseFloat($("amount").value) * 100);
  if (!(amount > 0) || !$("date").value || !store) return;
  const t = { type: typeNow(), amount, category: $("cat").value, desc: $("desc").value.trim(), date: $("date").value };
  const d = t.date.slice(0, 7).split("-"); cur = { y: +d[0], m: +d[1] - 1 };
  await store.add(t);
  $("amount").value = ""; $("desc").value = "";
};
$("rf").onsubmit = async e => {
  e.preventDefault();
  const amount = Math.round(parseFloat($("r-amount").value) * 100), day = parseInt($("r-day").value, 10);
  if (!(amount > 0) || !(day >= 1 && day <= 31) || !$("r-desc").value.trim() || !store) return;
  await store.addRec({ type: $("r-type").value, amount, day, category: $("r-cat").value, desc: $("r-desc").value.trim(), start: key() });
  $("r-amount").value = ""; $("r-desc").value = ""; $("r-day").value = "";
};
$("prev").onclick = () => { cur = cur.m ? { y: cur.y, m: cur.m - 1 } : { y: cur.y - 1, m: 11 }; render(); };
$("next").onclick = () => { cur = cur.m < 11 ? { y: cur.y, m: cur.m + 1 } : { y: cur.y + 1, m: 0 }; render(); };
$("now").onclick = () => { cur = { y: today.getFullYear(), m: today.getMonth() }; render(); };

function route() {
  const h = location.hash.slice(1), t = TABS.includes(h) ? h : "mes";
  document.querySelectorAll("[data-view]").forEach(s => s.hidden = s.id !== "v-" + t);
  document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t));
}
addEventListener("hashchange", route);

/* ====================== boot ====================== */
$("date").value = stamp();
fillCats($("cat"), "expense"); fillCats($("r-cat"), "expense");
route(); render();
(async () => {
  let s = null;
  try { s = await Promise.race([dbStore(), new Promise(r => setTimeout(() => r(null), 10000))]); } catch (e) {}
  store = s || localStore();
  $("status").textContent = store.label;
  store.watch((t, b, r, f) => { txs = t; budgets = b; recs = r; fresh = f; loaded = true; render(); });
})();
