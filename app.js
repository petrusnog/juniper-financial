"use strict";
/* juniper-financial — finanças pessoais. JS puro, sem build.
   Armazenamento: banco do artefato Claude (se existir) ou localStorage do navegador.
   Para migrar para outro backend (ex.: VPC), troque só o bloco "storage" por uma implementação
   da mesma interface (watch, add, put, update, remove, setBudget, addRec, removeRec, restore, addCat, updateCat, removeCat, updateRec, putPlan, updatePlan, removePlan). */

const APP = "juniper-financial", SCHEMA = 1;
const EXP = ["Moradia", "Mercado", "Transporte", "Saúde", "Lazer", "Educação", "Assinaturas", "Outros"];
const INC = ["Salário", "Extra", "Investimentos", "Outros"];
const NAME = /^[\p{L}\p{N} _-]{1,30}$/u;          // nomes de categoria (também usados como id de meta)
let customCats = [];                                // categorias cadastradas pelo usuário: { id, type, name }
const catList = type => {
  const base = type === "income" ? INC : EXP;
  return base.concat(customCats.filter(c => c.type === type && !base.includes(c.name)).map(c => c.name).sort((a, b) => a.localeCompare(b, "pt-BR")));
};
const TABS = ["mes", "fixos", "parcelas", "categorias", "dados"];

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
let txs = [], budgets = {}, recs = [], plans = [], fresh = false, loaded = false, store = null, pending = null;
const sent = new Set();
const key = () => cur.y + "-" + pad(cur.m + 1);

/* ====================== storage ====================== */
function localStore() {
  const K = "fin-v1";
  const load = () => { try { const d = JSON.parse(localStorage.getItem(K)) || {}; return { tx: d.tx || [], b: d.b || {}, r: d.r || [], c: d.c || [], p: d.p || [] }; } catch (e) { return { tx: [], b: {}, r: [], c: [], p: [] }; } };
  const save = d => { try { localStorage.setItem(K, JSON.stringify(d)); } catch (e) {} };
  let cb = null;
  const emit = () => { const d = load(); cb && cb(d.tx, d.b, d.r, d.c, d.p, true); };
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
    addCat(c) { mut(d => { d.c.push({ ...c, id: uid("c") }); }); },
    updateCat(id, p) { mut(d => { const x = d.c.find(x => x.id === id); if (x) Object.assign(x, p); }); },
    removeCat(id) { mut(d => { d.c = d.c.filter(x => x.id !== id); }); },
    updateRec(id, p) { mut(d => { const x = d.r.find(x => x.id === id); if (x) Object.assign(x, p); }); },
    putPlan(id, p) { mut(d => { d.p.push({ ...p, id }); }); },
    updatePlan(id, p) { mut(d => { const x = d.p.find(x => x.id === id); if (x) Object.assign(x, p); }); },
    removePlan(id) { mut(d => { d.p = d.p.filter(x => x.id !== id); }); },
    restore({ tx, b, r, c, p }) { mut(d => { merge(d.tx, tx); merge(d.r, r); merge(d.c, c || []); merge(d.p, p || []); Object.assign(d.b, b); }); }
  };
}

async function dbStore() {
  if (!self.claude || !self.claude.use) return null;
  const db = await claude.use("db"), user = await claude.use("user");
  if (!db || !user) return null;
  const id = await user.id(), base = "data/users/" + id;
  const txc = db.collection(base), bc = db.collection(base + "/lists/budgets"), rc = db.collection(base + "/lists/recurring"), cc = db.collection(base + "/lists/categories"), pc = db.collection(base + "/lists/installments");
  let T = [], B = {}, R = [], C = [], P = [], cb = null, fr = false;
  const got = { t: 0, b: 0, r: 0, c: 0, p: 0 };
  const emit = () => { if (got.t && got.b && got.r && got.c && got.p && cb) cb(T, B, R, C, P, fr); };
  const body = o => { const { id: _, ...rest } = o; return rest; };
  return {
    kind: "db", label: "salvo na sua conta (privado)",
    where: "Os dados estão no banco do artefato, na sua área privada (data/users/<seu id>), ligada à sua conta Claude. Exporte um backup JSON se quiser guardar uma cópia ou migrar para outro lugar.",
    watch(f) {
      cb = f;
      txc.onSnapshot(s => { T = s.docs.map(d => ({ ...d.data(), id: d.id })); got.t = 1; fr = !s.metadata.fromCache; emit(); });
      bc.onSnapshot(s => { B = {}; s.docs.forEach(d => B[d.id] = d.data().value); got.b = 1; emit(); });
      rc.onSnapshot(s => { R = s.docs.map(d => ({ ...d.data(), id: d.id })); got.r = 1; emit(); });
      cc.onSnapshot(s => { C = s.docs.map(d => ({ ...d.data(), id: d.id })); got.c = 1; emit(); });
      pc.onSnapshot(s => { P = s.docs.map(d => ({ ...d.data(), id: d.id })); got.p = 1; emit(); });
    },
    add(t) { return txc.doc(uid("t")).set(t); },
    put(id, t) { return txc.doc(id).set(t); },
    update(id, p) { return txc.doc(id).update(p); },
    remove(id) { return txc.doc(id).delete(); },
    setBudget(c, v) { const r = bc.doc(c); return v > 0 ? r.set({ value: v }) : r.delete(); },
    addRec(r) { return rc.doc(uid("r")).set(r); },
    removeRec(id) { return rc.doc(id).delete(); },
    addCat(c) { return cc.doc(uid("c")).set(c); },
    updateCat(id, p) { return cc.doc(id).update(p); },
    removeCat(id) { return cc.doc(id).delete(); },
    updateRec(id, p) { return rc.doc(id).update(p); },
    putPlan(id, p) { return pc.doc(id).set(p); },
    updatePlan(id, p) { return pc.doc(id).update(p); },
    removePlan(id) { return pc.doc(id).delete(); },
    async restore({ tx, b, r, c, p }) {
      const jobs = [
        ...tx.map(t => () => txc.doc(t.id).set(body(t))),
        ...Object.entries(b).map(([c, v]) => () => bc.doc(c).set({ value: v })),
        ...r.map(x => () => rc.doc(x.id).set(body(x))),
        ...(c || []).map(x => () => cc.doc(x.id).set(body(x))),
        ...(p || []).map(x => () => pc.doc(x.id).set(body(x)))
      ];
      for (let i = 0; i < jobs.length; i += 20) await Promise.all(jobs.slice(i, i + 20).map(j => j()));
    }
  };
}

/* Backend próprio (pasta finserver/): usado quando é ele que serve a página. */
function apiStore() {
  let cb = null, last = "", queue = Promise.resolve();
  const emit = d => {
    const text = JSON.stringify(d);
    if (text === last) return;                  // nada mudou: não redesenha por cima de quem digita
    last = text;
    cb && cb(d.tx, d.b, d.r, d.c, d.p, true);
  };
  const call = async (url, options) => {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error((data && data.error) || "erro " + res.status);
    return data;
  };
  const failed = err => { $("status").textContent = "falha no servidor: " + err.message; };
  const ok = () => { $("status").textContent = api.label; };
  // Uma chamada de cada vez, na ordem em que foram pedidas.
  const chain = job => { const run = queue.then(job); queue = run.catch(() => {}); return run.then(v => { ok(); return v; }, err => { failed(err); throw err; }); };
  const op = (name, ...args) => chain(async () => emit(await call("api/op", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: name, args }) })));
  const refresh = () => chain(async () => emit(await call("api/state"))).catch(() => {});
  const api = {
    kind: "api", label: "salvo no seu servidor",
    where: "Os dados estão no banco do seu servidor. A Juniper lê e altera a mesma base. Exporte um backup JSON se quiser guardar uma cópia.",
    watch(f) {
      cb = f; refresh();
      setInterval(refresh, 15000);
      addEventListener("focus", refresh);        // mudanças feitas pela Juniper aparecem ao voltar
    }
  };
  ["add", "put", "update", "remove", "setBudget", "addRec", "removeRec", "addCat", "updateCat", "removeCat", "updateRec", "putPlan", "updatePlan", "removePlan"]
    .forEach(name => { api[name] = (...args) => op(name, ...args); });
  api.restore = payload => op("restore", { tx: payload.tx, b: payload.b, r: payload.r, c: payload.c || [], p: payload.p || [] });
  return api;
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
  refreshCatSelects();
  renderMes(); renderFixos(); renderParcelas(); renderCategorias(); renderDados();
  if (typeof bankRender === "function" && typeof bank !== "undefined" && bank) bankRender();
}

function renderMes() {
  const ym = key();
  const ml = new Date(cur.y, cur.m, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  $("mlabel").textContent = ml.charAt(0).toUpperCase() + ml.slice(1);
  const list = txs.filter(t => !t.skipped && t.date && t.date.startsWith(ym)).sort((a, b) => b.date.localeCompare(a.date));
  const sum = f => list.filter(f).reduce((s, t) => s + t.amount, 0);
  const inc = sum(t => t.type === "income"), exp = sum(t => t.type === "expense");
  const auto = t => !!(t.recId || t.planId);
  const pI = sum(t => t.type === "income" && auto(t) && !t.paid), pE = sum(t => t.type === "expense" && auto(t) && !t.paid);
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
    else if (t.planId) d.prepend(el("span", { class: "pill info" }, t.parcel + "/" + t.parcels), " ");
    const cs = el("select", { class: "catsel", title: "Alterar a categoria deste lançamento" });
    cs.setAttribute("aria-label", "Categoria");
    const opts = catList(t.type); if (!opts.includes(t.category)) opts.push(t.category);
    opts.forEach(c => cs.append(el("option", {}, c)));
    cs.value = t.category;
    cs.onchange = () => store.update(t.id, { category: cs.value });
    tr.append(d, el("td", {}, cs));
    const vtd = el("td", { class: "num" });
    const stat = el("td");
    if (auto(t)) {
      const amt = el("input", { class: "lim", type: "number", step: "0.01", min: "0.01", value: t.amount / 100, title: t.planId ? "Ajustar o valor só desta parcela" : "Ajustar o valor só deste mês" });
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
  const orphans = [...new Set(list.filter(t => t.type === "expense").map(t => t.category))].filter(c => !catList("expense").includes(c));
  catList("expense").concat(orphans).forEach(c => {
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

let editingRec = null;
function renderFixos() {
  if (editingRec && document.activeElement && document.activeElement.closest && document.activeElement.closest(".editrow")) return;   // não recria o formulário em edição
  const RC = $("recs"); RC.textContent = "";
  $("recs-empty").hidden = recs.length > 0;
  recs.slice().sort((a, b) => a.day - b.day).forEach(r => {
    if (editingRec === r.id) return RC.append(recEditRow(r));
    const ed = el("button", { class: "x", title: "Editar", "aria-label": "Editar " + r.desc }, "✎");
    ed.onclick = () => { editingRec = r.id; note("r-msg", ""); renderFixos(); };
    const x = el("button", { class: "x", title: "Parar de lançar nos próximos meses", "aria-label": "Excluir fixo" }, "✕");
    x.onclick = () => store.removeRec(r.id);
    RC.append(el("tr", {},
      el("td", {}, String(r.day)),
      el("td", { class: "ellip" }, r.desc, r.type === "income" ? el("span", { class: "pill ok" }, "receita") : ""),
      el("td", {}, r.category),
      el("td", { class: "num" }, el("b", { class: r.type === "income" ? "ok" : "bad" }, brl(r.amount))),
      el("td", { class: "num" }, ed, x)));
  });
}
function recEditRow(r) {
  const desc = el("input", { value: r.desc, maxlength: "80", placeholder: "Título" });
  desc.setAttribute("aria-label", "Título");
  const amount = el("input", { type: "number", step: "0.01", min: "0.01", value: r.amount / 100, placeholder: "Valor (R$)" });
  amount.setAttribute("aria-label", "Valor");
  const cat = el("select", { "aria-label": "Categoria" });
  const l = catList(r.type); if (!l.includes(r.category)) l.push(r.category);
  l.forEach(c => cat.append(el("option", {}, c)));
  cat.value = r.category;
  const apply = el("input", { type: "checkbox", checked: true });
  const save = el("button", {}, "Salvar"), cancel = el("button", { class: "ghost" }, "Cancelar");
  cancel.onclick = () => { editingRec = null; note("r-msg", ""); renderFixos(); };
  save.onclick = () => saveRec(r, { desc: desc.value.trim(), amount: Math.round(parseFloat(amount.value) * 100), category: cat.value }, apply.checked);
  const onkey = e => { if (e.key === "Enter") { e.preventDefault(); save.click(); } else if (e.key === "Escape") cancel.click(); };
  [desc, amount].forEach(i => i.onkeydown = onkey);
  setTimeout(() => desc.focus(), 0);
  return el("tr", {}, el("td", { colSpan: 5 }, el("div", { class: "editrow" },
    desc, amount, cat,
    el("label", { class: "chk" }, apply, " Aplicar também aos lançamentos já gerados (não pagos, do mês atual em diante)"),
    el("div", { class: "actions" }, save, cancel))));
}
async function saveRec(r, p, apply) {
  if (!p.desc) return note("r-msg", "Informe o título.", "err");
  if (!(p.amount > 0)) return note("r-msg", "Informe um valor maior que zero.", "err");
  note("r-msg", "Salvando…");
  const nowYm = stamp().slice(0, 7);
  const list = apply ? txs.filter(t => t.recId === r.id && !t.skipped && !t.paid && t.ym >= nowYm) : [];
  const jobs = list.map(t => () => store.update(t.id, { amount: p.amount, category: p.category, desc: p.desc }));
  try {
    await store.updateRec(r.id, p);                  // meses ainda não gerados já usam os novos valores
    for (let i = 0; i < jobs.length; i += 20) await Promise.all(jobs.slice(i, i + 20).map(j => j()));
    editingRec = null;
    note("r-msg", apply ? `Fixo atualizado, com ${list.length} lançamento(s) já gerado(s) ajustado(s).` : "Fixo atualizado. Lançamentos já gerados não foram alterados.", "okk");
    renderFixos();
  } catch (err) { note("r-msg", "Falha ao salvar: " + (err && err.message || err), "err"); }
}
function renderDados() {
  const n = txs.filter(t => !t.skipped).length;
  $("counts").textContent = loaded ? `${n} lançamentos · ${Object.keys(budgets).length} metas · ${recs.length} fixos · ${customCats.length} categorias · ${plans.length} parcelamentos` + (fresh ? "" : " (ainda sincronizando…)") : "carregando…";
  ["ex-json", "ex-csv", "ex-copy"].forEach(id => $(id).disabled = !loaded);
  $("where").textContent = store ? store.where : "";
}

/* ====================== exportar ====================== */
function snapshot() {
  return {
    app: APP, schema: SCHEMA, exportedAt: new Date().toISOString(),
    transactions: txs.map(t => ({ ...t })).sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id.localeCompare(b.id)),
    budgets: Object.entries(budgets).map(([category, value]) => ({ category, value })),
    recurring: recs.map(r => ({ ...r })).sort((a, b) => a.id.localeCompare(b.id)),
    categories: customCats.map(c => ({ ...c })).sort((a, b) => a.id.localeCompare(b.id)),
    installments: plans.map(p => ({ ...p })).sort((a, b) => a.id.localeCompare(b.id))
  };
}
const csvCell = v => {
  let s = String(v == null ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;           // evita injeção de fórmula em planilhas
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
function toCsv() {
  const rows = [["data", "tipo", "categoria", "descricao", "valor", "status", "fixo_id", "parcela"]];
  txs.filter(t => !t.skipped && t.date).sort((a, b) => a.date.localeCompare(b.date)).forEach(t =>
    rows.push([t.date, t.type === "income" ? "receita" : "despesa", t.category, t.desc || "", (t.amount / 100).toFixed(2), (t.recId || t.planId) ? (t.paid ? "pago" : "pendente") : "", t.recId || "", t.planId ? t.parcel + "/" + t.parcels : ""]));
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
  if (x.planId && ID.test(x.planId) && Number.isInteger(x.parcel) && Number.isInteger(x.parcels) && x.parcel >= 1 && x.parcel <= x.parcels && x.parcels <= 60) {
    o.planId = x.planId; o.parcel = x.parcel; o.parcels = x.parcels; o.ym = YM.test(x.ym || "") ? x.ym : x.date.slice(0, 7); o.paid = x.paid === true;
  }
  if (x.skipped === true) o.skipped = true;
  return o;
}
function cleanRec(x) {
  if (!x || !ID.test(x.id) || !["income", "expense"].includes(x.type) || !Number.isInteger(x.amount) || x.amount <= 0) return null;
  if (!Number.isInteger(x.day) || x.day < 1 || x.day > 31 || !YM.test(x.start || "")) return null;
  return { id: x.id, type: x.type, amount: x.amount, day: x.day, category: str(x.category, 40) || "Outros", desc: str(x.desc, 80), start: x.start };
}
function cleanCat(x) {
  if (!x || !ID.test(x.id) || !["income", "expense"].includes(x.type) || typeof x.name !== "string" || !NAME.test(x.name)) return null;
  return { id: x.id, type: x.type, name: x.name };
}
function cleanPlan(x) {
  if (!x || !ID.test(x.id) || !Number.isInteger(x.n) || x.n < 2 || x.n > 60 || !Number.isInteger(x.start) || x.start < 1 || x.start > x.n) return null;
  if (!Number.isInteger(x.amount) || x.amount <= 0 || !Number.isInteger(x.extra || 0) || (x.extra || 0) < 0 || !DATE.test(x.first || "")) return null;
  return { id: x.id, desc: str(x.desc, 60), card: str(x.card, 30), category: str(x.category, 40) || "Outros", n: x.n, start: x.start, amount: x.amount, extra: x.extra || 0, first: x.first };
}
function parseBackup(text) {
  let d; try { d = JSON.parse(text); } catch (e) { throw new Error("O arquivo não é um JSON válido."); }
  if (!d || d.app !== APP) throw new Error("Este arquivo não é um backup do juniper-financial.");
  if (d.schema !== SCHEMA) throw new Error("Versão de schema não suportada: " + d.schema);
  let bad = 0;
  const pick = (arr, f) => (Array.isArray(arr) ? arr : []).map(f).filter(x => { if (!x) bad++; return x; });
  const tx = pick(d.transactions, cleanTx), r = pick(d.recurring, cleanRec), c = pick(d.categories, cleanCat), p = pick(d.installments, cleanPlan), b = {};
  (Array.isArray(d.budgets) ? d.budgets : []).forEach(x => {
    if (x && typeof x.category === "string" && NAME.test(x.category) && Number.isInteger(x.value) && x.value > 0) b[x.category] = x.value; else bad++;
  });
  return { tx, b, r, c, p, bad };
}
$("imp-file").onchange = async e => {
  const f = e.target.files[0]; pending = null; $("imp-panel").hidden = true; note("imp-msg", "");
  if (!f) return;
  if (f.size > 20 * 1024 * 1024) return note("imp-msg", "Arquivo grande demais (limite 20 MB).", "err");
  try {
    pending = parseBackup(await f.text());
    $("imp-sum").textContent = `Encontrados: ${pending.tx.length} lançamentos, ${Object.keys(pending.b).length} metas, ${pending.r.length} fixos, ${pending.c.length} categorias, ${pending.p.length} parcelamentos` + (pending.bad ? ` (${pending.bad} registros inválidos serão ignorados)` : "") + ". Registros com o mesmo id serão sobrescritos.";
    $("imp-panel").hidden = false;
  } catch (err) { note("imp-msg", err.message, "err"); }
};
$("imp-cancel").onclick = () => { pending = null; $("imp-panel").hidden = true; $("imp-file").value = ""; };
$("imp-ok").onclick = async () => {
  if (!pending || !store) return;
  const p = pending; pending = null; $("imp-panel").hidden = true; $("imp-file").value = "";
  note("imp-msg", "Importando…");
  try { await store.restore(p); note("imp-msg", `Importação concluída: ${p.tx.length} lançamentos, ${Object.keys(p.b).length} metas, ${p.r.length} fixos, ${p.c.length} categorias, ${p.p.length} parcelamentos.`, "okk"); }
  catch (err) { note("imp-msg", "Falha ao importar: " + (err && err.message || err), "err"); }
};


/* ====================== importar extrato bancário (CSV / OFX) ====================== */
let bank = null;
const norm = s => String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
function decode(buf) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch (e) { return new TextDecoder("windows-1252").decode(buf); }   // extratos antigos costumam vir em latin1
}
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, "0"); }
function mkDate(y, m, d) {
  y = +y; m = +m; d = +d;
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d && y >= 1990 && y <= 2100 ? y + "-" + pad(m) + "-" + pad(d) : null;
}
function parseDate(s) {
  s = String(s == null ? "" : s).trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return mkDate(m[1], m[2], m[3]);
  if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})(?!\d)/))) return mkDate(m[3].length === 2 ? "20" + m[3] : m[3], m[2], m[1]);
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})/))) return mkDate(m[1], m[2], m[3]);   // OFX: 20261223120000
  return null;
}
function parseAmount(s) {                                  // devolve centavos (com sinal) ou NaN
  s = String(s == null ? "" : s).trim().replace(/R\$|\s|\u00a0/g, "");
  if (!s) return NaN;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith("-")) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith("-")) { neg = true; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  const lc = s.lastIndexOf(","), ld = s.lastIndexOf(".");
  if (lc > ld) s = s.replace(/\./g, "").replace(",", ".");
  else if (ld > lc) { if (lc >= 0) s = s.replace(/,/g, ""); else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, ""); }
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  const v = Math.round(parseFloat(s) * 100);
  return neg ? -v : v;
}
function csvRows(text, d) {
  const rows = []; let row = [], cell = "", q = false;
  const endRow = () => { row.push(cell); cell = ""; if (row.some(x => x.trim() !== "")) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; endRow(); }
    else cell += c;
  }
  endRow();
  return rows;
}
function detectDelim(text) {
  const line = text.split(/\r?\n/).find(l => l.trim()) || "";
  return [";", "\t", ","].map(d => [d, line.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
}
function parseOfx(text) {
  const out = []; let skipped = 0;
  for (const m of text.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi)) {
    const g = t => { const r = new RegExp("<" + t + ">([^<\\r\\n]*)", "i").exec(m[1]); return r ? r[1].trim() : ""; };
    const date = parseDate(g("DTPOSTED")), amt = parseAmount(g("TRNAMT"));
    if (!date || !Number.isFinite(amt) || amt === 0) { skipped++; continue; }
    out.push({ date, type: amt < 0 ? "expense" : "income", amount: Math.abs(amt), desc: (g("MEMO") || g("NAME")).slice(0, 80), cat: "", fid: g("FITID") });
  }
  return { entries: out, skipped };
}
function guessColumns(head, data) {
  const nh = head.map(norm), find = (re, not) => nh.findIndex((h, i) => re.test(h) && !(not || []).includes(i));
  const date = find(/^(data|date|dt)|data/);
  const amount = find(/valor|amount|value|quantia/, [date]);
  const type = find(/^(tipo|type|natureza|d\/c|dc|credito\/debito)/, [date, amount]);
  const cat = find(/categor/, [date, amount, type]);
  const desc = find(/descr|histor|lancamento|memo|estabelec|detalhe|title|name/, [date, amount, type, cat]);
  const sample = i => data.slice(0, 8).map(r => r[i] || "").filter(x => x.trim());
  const ok = (i, f) => { const s = sample(i); return s.length > 0 && s.filter(f).length >= s.length * .6; };
  const gd = date >= 0 ? date : head.findIndex((_, i) => ok(i, x => !!parseDate(x)));
  const ga = amount >= 0 ? amount : head.findIndex((_, i) => i !== gd && ok(i, x => Number.isFinite(parseAmount(x)) && !parseDate(x)));
  const gx = desc >= 0 ? desc : head.findIndex((_, i) => i !== gd && i !== ga && i !== type && i !== cat);
  return { date: gd, desc: gx, amount: ga, type, cat };
}
function fillSelect(sel, head, idx, optional) {
  sel.textContent = "";
  if (optional) sel.append(el("option", { value: "-1" }, "— nenhuma —"));
  head.forEach((h, i) => sel.append(el("option", { value: String(i) }, (h || "").trim() || "Coluna " + (i + 1))));
  sel.value = String(idx);
  if (sel.value !== String(idx)) sel.value = optional ? "-1" : "0";
}
function bankEntries() {
  const defExp = $("bk-defexp").value, defInc = $("bk-definc").value;
  let entries = [], skipped = 0;
  if (bank.kind === "ofx") { entries = bank.entries.map(e => ({ ...e })); skipped = bank.skipped; }
  else {
    const map = { date: +$("bk-date").value, desc: +$("bk-desc").value, amount: +$("bk-amount").value, type: +$("bk-type").value, cat: +$("bk-cat").value };
    const invert = $("bk-invert").checked;
    for (const r of bank.rows) {
      const date = parseDate(r[map.date]), raw = parseAmount(r[map.amount]);
      if (!date || !Number.isFinite(raw) || raw === 0) { skipped++; continue; }
      let type = null;
      if (map.type >= 0) { const t = norm(r[map.type]); type = /cred|receita|entrada|income|deposito|^c$/.test(t) ? "income" : /deb|despesa|saida|expense|saque|^d$/.test(t) ? "expense" : null; }
      if (!type) type = ((raw < 0) !== invert) ? "expense" : "income";
      entries.push({ date, type, amount: Math.abs(raw), desc: map.desc >= 0 ? String(r[map.desc] || "").trim().slice(0, 80) : "", cat: map.cat >= 0 ? String(r[map.cat] || "") : "", fid: "" });
    }
  }
  if (entries.length > 5000) { skipped += entries.length - 5000; entries = entries.slice(0, 5000); }
  const seen = {};
  entries.forEach(e => {
    const list = catList(e.type);
    e.category = list.find(c => norm(c) === norm(e.cat)) || (e.type === "income" ? defInc : defExp);
    const k = e.fid ? "f|" + e.fid : [e.date, e.type, e.amount, norm(e.desc)].join("|");
    const n = seen[k] = (seen[k] || 0) + 1;
    e.id = "i_" + fnv(k) + (n > 1 ? "-" + n : "");
  });
  return { entries, skipped };
}
function bankRender() {
  if (!bank) return;
  const { entries, skipped } = bankEntries(), have = new Set(txs.map(t => t.id));
  bank.items = entries.filter(e => !have.has(e.id));
  const dup = entries.length - bank.items.length;
  const inc = bank.items.filter(e => e.type === "income").reduce((s, e) => s + e.amount, 0), exp = bank.items.filter(e => e.type === "expense").reduce((s, e) => s + e.amount, 0);
  $("bk-sum").textContent = `${bank.items.length} novos (receitas ${brl(inc)} · despesas ${brl(exp)}), ${dup} já importados, ${skipped} linhas ignoradas (data ou valor inválido).`;
  const P = $("bk-prev"); P.textContent = "";
  entries.slice(0, 10).forEach(e => P.append(el("tr", {},
    el("td", {}, e.date.split("-").reverse().join("/")), el("td", { class: "ellip" }, e.desc || e.category),
    el("td", {}, e.type === "income" ? "receita" : "despesa"),
    el("td", { class: "num" }, el("b", { class: e.type === "income" ? "ok" : "bad" }, brl(e.amount))),
    el("td", {}, have.has(e.id) ? el("span", { class: "pill" }, "já importado") : el("span", { class: "pill ok" }, "novo")))));
  $("bk-ok").disabled = !(loaded && fresh) || bank.items.length === 0;
}
function bankReset() { bank = null; $("bk-panel").hidden = true; $("bk-file").value = ""; }
$("bk-file").onchange = async e => {
  const f = e.target.files[0]; bank = null; $("bk-panel").hidden = true; note("bk-msg", "");
  if (!f) return;
  if (f.size > 5 * 1024 * 1024) return note("bk-msg", "Arquivo grande demais (limite 5 MB).", "err");
  try {
    const text = decode(await f.arrayBuffer());
    if (/<STMTTRN>/i.test(text)) {
      const o = parseOfx(text);
      if (!o.entries.length) return note("bk-msg", "Nenhuma transação válida encontrada no OFX.", "err");
      bank = { kind: "ofx", entries: o.entries, skipped: o.skipped };
      $("bk-cols").hidden = true;
    } else {
      const rows = csvRows(text, detectDelim(text));
      const len = {}; rows.forEach(r => len[r.length] = (len[r.length] || 0) + 1);
      const mode = +Object.entries(len).sort((a, b) => b[1] - a[1])[0][0];
      const hi = rows.findIndex(r => r.length === mode);
      if (!rows.length || mode < 2) return note("bk-msg", "Não consegui reconhecer colunas neste CSV.", "err");
      const head = rows[hi], data = rows.slice(hi + 1);
      if (!data.length) return note("bk-msg", "O CSV não tem linhas de dados.", "err");
      const g = guessColumns(head, data);
      bank = { kind: "csv", rows: data };
      fillSelect($("bk-date"), head, g.date, false); fillSelect($("bk-desc"), head, g.desc, true); fillSelect($("bk-amount"), head, g.amount, false);
      fillSelect($("bk-type"), head, g.type, true); fillSelect($("bk-cat"), head, g.cat, true);
      $("bk-invert").checked = false; $("bk-cols").hidden = false;
    }
    fillCats($("bk-defexp"), "expense"); fillCats($("bk-definc"), "income");
    $("bk-defexp").value = "Outros"; $("bk-definc").value = "Outros";
    $("bk-panel").hidden = false; bankRender();
  } catch (err) { note("bk-msg", "Não foi possível ler o arquivo.", "err"); }
};
["bk-date", "bk-desc", "bk-amount", "bk-type", "bk-cat", "bk-invert", "bk-defexp", "bk-definc"].forEach(id => $(id).onchange = bankRender);
$("bk-cancel").onclick = bankReset;
$("bk-ok").onclick = async () => {
  if (!bank || !store || !bank.items.length) return;
  const tx = bank.items.map(({ id, type, amount, category, desc, date }) => cleanTx({ id, type, amount, category, desc, date })).filter(Boolean);
  bankReset(); note("bk-msg", "Importando…");
  try {
    await store.restore({ tx, b: {}, r: [], c: [], p: [] });
    const last = tx.map(t => t.date).sort().pop();
    if (last) cur = { y: +last.slice(0, 4), m: +last.slice(5, 7) - 1 };
    note("bk-msg", `${tx.length} lançamentos importados. O mês ${last.slice(5, 7)}/${last.slice(0, 4)} está aberto na aba Mês.`, "okk");
    render();
  } catch (err) { note("bk-msg", "Falha ao importar: " + (err && err.message || err), "err"); }
};

/* ====================== parcelas de cartão ====================== */
const MON = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const monthLabel = ym => MON[+ym.slice(5, 7) - 1] + "/" + ym.slice(0, 4);
function planForm() {
  const n = parseInt($("p-n").value, 10), start = parseInt($("p-start").value, 10) || 1, v = Math.round(parseFloat($("p-value").value) * 100);
  return { desc: $("p-desc").value.trim(), card: $("p-card").value.trim(), category: $("p-cat").value, n, start, mode: $("p-mode").value, v, date: $("p-date").value };
}
function planItems(f, id) {                         // gera uma parcela por mês, de "start" até "n"
  let base = f.v, extra = 0;
  if (f.mode === "total") { base = Math.floor(f.v / f.n); extra = f.v - base * f.n; }   // centavos que sobram vão para a 1ª parcela
  const [y, m, d] = f.date.split("-").map(Number), items = [];
  for (let j = f.start; j <= f.n; j++) {
    const t0 = new Date(y, m - 1 + (j - f.start), 1), yy = t0.getFullYear(), mm = t0.getMonth() + 1, last = new Date(yy, mm, 0).getDate(), ym = yy + "-" + pad(mm);
    items.push(["p_" + id + "_" + j, { type: "expense", amount: base + (j === 1 ? extra : 0), category: f.category, desc: `${f.desc} (${j}/${f.n})`, date: ym + "-" + pad(Math.min(d, last)), planId: id, parcel: j, parcels: f.n, ym, paid: false }]);
  }
  return { base, extra, items };
}
function planError(f) {
  if (!f.desc) return "Informe a descrição da compra.";
  if (!(f.v > 0)) return "Informe um valor maior que zero.";
  if (!(f.n >= 2 && f.n <= 60)) return "O número de parcelas deve estar entre 2 e 60.";
  if (!(f.start >= 1 && f.start <= f.n)) return "A parcela inicial deve estar entre 1 e o total de parcelas.";
  if (!f.date) return "Informe a data da primeira parcela a lançar.";
  if (f.mode === "total" && Math.floor(f.v / f.n) < 1) return "O valor total é pequeno demais para esse número de parcelas.";
  return "";
}
function planPreview() {
  const f = planForm(), err = planError(f), P = $("p-prev");
  if (err) { P.textContent = err.startsWith("Informe") ? "Preencha os campos para ver o resumo." : err; return; }
  const { base, extra, items } = planItems(f, "x"), lastYm = items[items.length - 1][1].ym;
  P.textContent = `${items.length} lançamentos, de ${monthLabel(items[0][1].ym)} a ${monthLabel(lastYm)}: parcelas de ${brl(base)}` + (extra ? ` (a 1ª parcela inclui +${brl(extra)})` : "") + ` · total do parcelamento ${brl(base * f.n + extra)}.`;
}
$("pf").oninput = planPreview; $("pf").onchange = planPreview;
$("pf").onsubmit = async e => {
  e.preventDefault();
  const f = planForm(), err = planError(f);
  if (err) return note("p-msg", err, "err");
  if (!store) return;
  if (editingPlan) return savePlanEdit(f);
  const id = uid("p"), { base, extra, items } = planItems(f, id);
  note("p-msg", "Gerando lançamentos…");
  try {
    await store.putPlan(id, { desc: f.desc, card: f.card, category: f.category, n: f.n, start: f.start, amount: base, extra, first: f.date });
    for (let i = 0; i < items.length; i += 20) await Promise.all(items.slice(i, i + 20).map(([tid, t]) => store.put(tid, t)));
    cur = { y: +items[0][1].ym.slice(0, 4), m: +items[0][1].ym.slice(5, 7) - 1 };
    render();
    resetPlanForm();
    note("p-msg", `${items.length} lançamentos criados, de ${monthLabel(items[0][1].ym)} a ${monthLabel(items[items.length - 1][1].ym)}. Marque cada parcela como paga na aba Mês.`, "okk");
  } catch (err2) { note("p-msg", "Falha ao criar o parcelamento: " + (err2 && err2.message || err2), "err"); }
};
let delPlan = null, editingPlan = null;
function resetPlanForm() {
  editingPlan = null;
  ["p-desc", "p-value", "p-card", "p-n"].forEach(i => $(i).value = "");
  $("p-start").value = "1"; $("p-start").readOnly = false; $("p-date").value = stamp(); $("p-mode").value = "total";
  $("p-head").textContent = "Nova compra parcelada"; $("p-submit").textContent = "Gerar parcelas";
  $("p-cancel").hidden = true; $("p-editnote").hidden = true;
  planPreview(); renderParcelas();
}
function startPlanEdit(p) {
  editingPlan = p.id; delPlan = null; note("p-msg", "");
  const cat = $("p-cat");
  if (![...cat.options].some(o => o.value === p.category)) cat.append(el("option", {}, p.category));
  $("p-desc").value = p.desc; $("p-card").value = p.card || ""; cat.value = p.category;
  $("p-mode").value = p.extra ? "total" : "parcela";
  $("p-value").value = (p.extra ? p.amount * p.n + p.extra : p.amount) / 100;
  $("p-n").value = p.n; $("p-start").value = p.start; $("p-start").readOnly = true; $("p-date").value = p.first;
  $("p-head").textContent = "Editar compra parcelada"; $("p-submit").textContent = "Salvar alterações";
  $("p-cancel").hidden = false; $("p-editnote").hidden = false;
  planPreview(); renderParcelas();
  $("pf").scrollIntoView({ block: "center" });
}
async function savePlanEdit(f) {
  const p = plans.find(x => x.id === editingPlan);
  if (!p) return resetPlanForm();
  f.start = p.start;
  const have = new Map(txs.filter(t => t.planId === p.id).map(t => [t.parcel, t]));
  const maxPaid = Math.max(0, ...[...have.values()].filter(t => t.paid).map(t => t.parcel));
  if (f.n < maxPaid) return note("p-msg", `Já existem parcelas pagas até a ${maxPaid}ª: o total de parcelas não pode ser menor que isso.`, "err");
  const { base, extra, items } = planItems(f, p.id), jobs = [];
  let created = 0, changed = 0, removed = 0;
  for (const [tid, t] of items) {
    const old = have.get(t.parcel);
    if (!old) {
      if (t.parcel >= p.start && t.parcel <= p.n) continue;      // parcela que você excluiu antes: não volta
      jobs.push(() => store.put(tid, t)); created++;
    } else if (old.paid) jobs.push(() => store.update(old.id, { desc: t.desc, category: t.category, parcels: f.n }));          // paga: só rótulos
    else { jobs.push(() => store.update(old.id, { amount: t.amount, category: t.category, desc: t.desc, date: t.date, ym: t.ym, parcels: f.n })); changed++; }
  }
  have.forEach(t => { if (t.parcel > f.n && !t.paid) { jobs.push(() => store.remove(t.id)); removed++; } });
  note("p-msg", "Salvando…");
  try {
    await store.updatePlan(p.id, { desc: f.desc, card: f.card, category: f.category, n: f.n, amount: base, extra, first: f.date });
    for (let i = 0; i < jobs.length; i += 20) await Promise.all(jobs.slice(i, i + 20).map(j => j()));
    resetPlanForm();
    note("p-msg", `Parcelamento atualizado: ${changed} parcelas recalculadas, ${created} criadas, ${removed} removidas. Parcelas pagas foram mantidas (só título e categoria mudam).`, "okk");
  } catch (err) { note("p-msg", "Falha ao salvar: " + (err && err.message || err), "err"); }
}
$("p-cancel").onclick = () => { note("p-msg", ""); resetPlanForm(); };
function renderParcelas() {
  if (editingPlan && !plans.some(p => p.id === editingPlan)) { resetPlanForm(); return; }
  const B = $("plans"); B.textContent = "";
  $("plans-empty").hidden = plans.length > 0;
  plans.slice().sort((a, b) => a.first.localeCompare(b.first)).forEach(p => {
    const ts = txs.filter(t => t.planId === p.id && !t.skipped), open = ts.filter(t => !t.paid);
    const rest = open.reduce((s, t) => s + t.amount, 0), last = ts.map(t => t.date).sort().pop();
    const acts = el("td", { class: "num" });
    if (delPlan === p.id) {
      const ok = el("button", {}, "Confirmar"), no = el("button", { class: "ghost" }, "Cancelar");
      ok.onclick = async () => {
        delPlan = null;
        await Promise.all(open.map(t => store.remove(t.id)));
        await store.removePlan(p.id);
        note("p-msg", `Parcelamento excluído: ${open.length} parcelas em aberto removidas${ts.length - open.length ? `; as ${ts.length - open.length} pagas foram mantidas` : ""}.`, "okk");
      };
      no.onclick = () => { delPlan = null; renderParcelas(); };
      acts.append(ok, " ", no);
    } else {
      const ed = el("button", { class: "x", title: "Editar parcelamento", "aria-label": "Editar " + p.desc }, "✎");
      ed.onclick = () => startPlanEdit(p);
      const x = el("button", { class: "x", title: "Excluir parcelamento", "aria-label": "Excluir " + p.desc }, "✕");
      x.onclick = () => { delPlan = p.id; renderParcelas(); };
      acts.append(ed, x);
    }
    B.append(el("tr", {},
      el("td", { class: "ellip", title: p.desc }, p.desc, p.card ? el("span", { class: "pill" }, p.card) : "", editingPlan === p.id ? el("span", { class: "pill warn" }, "editando") : ""),
      el("td", {}, p.category),
      el("td", { class: "num" }, `${p.n}x ${brl(p.amount)}`),
      el("td", { class: "num" }, `${ts.length - open.length}/${ts.length}`),
      el("td", { class: "num" }, el("b", { class: rest ? "bad" : "ok" }, brl(rest))),
      el("td", {}, last ? monthLabel(last.slice(0, 7)) : "—"),
      acts));
  });
}

/* ====================== categorias ====================== */
let editingCat = null;
function renderCategorias() {
  if (editingCat && document.activeElement && document.activeElement.id === "c-edit") return;   // não recria o campo em edição
  const used = {};
  txs.filter(t => !t.skipped).forEach(t => { const k = t.type + "|" + t.category; used[k] = (used[k] || 0) + 1; });
  [["expense", "cat-exp", EXP], ["income", "cat-inc", INC]].forEach(([type, id, defs]) => {
    const B = $(id); B.textContent = "";
    catList(type).forEach(name => {
      const custom = defs.includes(name) ? null : customCats.find(c => c.type === type && c.name === name);
      const n = used[type + "|" + name] || 0;
      if (custom && editingCat === custom.id) {
        const inp = el("input", { id: "c-edit", value: name, maxlength: "30" });
        inp.setAttribute("aria-label", "Novo nome");
        const save = el("button", {}, "Salvar"), cancel = el("button", { class: "ghost" }, "Cancelar");
        save.onclick = () => doRename(custom, inp.value);
        cancel.onclick = () => { editingCat = null; note("c-msg", ""); renderCategorias(); };
        inp.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); save.click(); } else if (e.key === "Escape") cancel.click(); };
        B.append(el("tr", {}, el("td", { colSpan: 3 }, el("div", { class: "actions" }, inp, save, cancel))));
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
        return;
      }
      const acts = el("td", { class: "num" });
      if (custom) {
        const ed = el("button", { class: "x", title: "Renomear", "aria-label": "Renomear " + name }, "✎");
        ed.onclick = () => { editingCat = custom.id; note("c-msg", ""); renderCategorias(); };
        const x = el("button", { class: "x", title: "Excluir categoria", "aria-label": "Excluir " + name }, "✕");
        x.onclick = async () => {
          await store.removeCat(custom.id);
          note("c-msg", n === 1 ? "Categoria excluída. O lançamento que a usava mantém o nome." : n ? `Categoria excluída. Os ${n} lançamentos que a usavam mantêm o nome.` : "Categoria excluída.", "okk");
        };
        acts.append(ed, x);
      }
      B.append(el("tr", {}, el("td", {}, name + " ", custom ? "" : el("span", { class: "pill" }, "padrão")), el("td", { class: "num" }, String(n)), acts));
    });
  });
}
async function doRename(c, raw) {
  const name = raw.trim().replace(/\s+/g, " "), old = c.name;
  if (name === old) { editingCat = null; note("c-msg", ""); return renderCategorias(); }
  if (!NAME.test(name)) return note("c-msg", "Use de 1 a 30 caracteres: letras, números, espaço, hífen ou sublinhado.", "err");
  if (catList(c.type).some(x => x !== old && norm(x) === norm(name))) return note("c-msg", "Já existe uma categoria com esse nome.", "err");
  note("c-msg", "Renomeando…");
  const tl = txs.filter(t => t.type === c.type && t.category === old), rl = recs.filter(r => r.type === c.type && r.category === old);
  const pl = plans.filter(p => c.type === "expense" && p.category === old);
  const jobs = [...tl.map(t => () => store.update(t.id, { category: name })), ...rl.map(r => () => store.updateRec(r.id, { category: name })), ...pl.map(p => () => store.updatePlan(p.id, { category: name }))];
  if (c.type === "expense" && budgets[old]) { const v = budgets[old]; jobs.push(() => store.setBudget(name, v), () => store.setBudget(old, 0)); }
  try {
    for (let i = 0; i < jobs.length; i += 20) await Promise.all(jobs.slice(i, i + 20).map(j => j()));
    await store.updateCat(c.id, { name });
    editingCat = null;
    note("c-msg", `Categoria renomeada para “${name}”: ${tl.length} lançamentos e ${rl.length} fixos atualizados.`, "okk");
    renderCategorias();
  } catch (err) { note("c-msg", "Falha ao renomear: " + (err && err.message || err), "err"); }
}
$("cf").onsubmit = async e => {
  e.preventDefault();
  const name = $("c-name").value.trim().replace(/\s+/g, " "), type = $("c-type").value;
  if (!store) return;
  if (!NAME.test(name)) return note("c-msg", "Use de 1 a 30 caracteres: letras, números, espaço, hífen ou sublinhado.", "err");
  if (catList(type).some(c => norm(c) === norm(name))) return note("c-msg", "Já existe uma categoria com esse nome.", "err");
  await store.addCat({ type, name });
  $("c-name").value = ""; note("c-msg", "Categoria adicionada.", "okk");
};

/* ====================== formulários e navegação ====================== */
function fillCats(sel, type) {
  const list = catList(type), k = list.join("|");
  if (sel.dataset.k === k) return;                  // lista igual: não mexe (preserva dropdown aberto)
  const prev = sel.value;
  sel.textContent = "";
  list.forEach(c => sel.append(el("option", {}, c)));
  sel.dataset.k = k;
  if (list.includes(prev)) sel.value = prev;
}
function refreshCatSelects() {
  fillCats($("cat"), typeNow()); fillCats($("r-cat"), $("r-type").value); fillCats($("p-cat"), "expense");
  fillCats($("bk-defexp"), "expense"); fillCats($("bk-definc"), "income");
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
$("date").value = stamp(); $("p-date").value = stamp();
fillCats($("cat"), "expense"); fillCats($("r-cat"), "expense");
route(); render();
(async () => {
  let s = null;
  if (document.querySelector('meta[name="fin-backend"][content="api"]')) s = apiStore();   // sem cair para o localStorage
  else { try { s = await Promise.race([dbStore(), new Promise(r => setTimeout(() => r(null), 10000))]); } catch (e) {} }
  store = s || localStore();
  $("status").textContent = store.label;
  store.watch((t, b, r, c, p, f) => { txs = t; budgets = b; recs = r; customCats = c; plans = p; fresh = f; loaded = true; render(); });
})();
