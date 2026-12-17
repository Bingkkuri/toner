"use strict";
/* 토너 입출고 저장소. 모든 기록은 이 기기의 브라우저 저장소(IndexedDB)에만 있다. 외부로 보내는 코드는 없다. */
const COLORS = ["검정", "파랑", "빨강", "노랑"];
const KINDS = ["흑백프린터", "소형 흑백복합기", "대형 흑백복합기", "소형 컬러프린터", "대형 컬러프린터", "소형 컬러복합기", "대형 컬러복합기"];
const PAGE = 50, ADMIN_IDLE = 600000, LOCK_MS = 300000, ITER = 600000;
let DB = null, S = null, DOCS = [], BKEY = null, adminUntil = 0, queue = Promise.resolve();

function fail(msg, status = 400) { const e = new Error(msg); e.status = status; throw e; }
const pad2 = n => String(n).padStart(2, "0");
const dayOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const today = () => dayOf(new Date());
const stamp = () => { const d = new Date(); return `${dayOf(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const unhex = s => new Uint8Array((s.match(/../g) || []).map(x => parseInt(x, 16)));
const utf8 = s => new TextEncoder().encode(s);
const newReq = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const sha = async s => hex(await crypto.subtle.digest("SHA-256", utf8(s)));
function b64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s); }
function unb64(s) { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; }
async function pipe(u8, stream) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer()); }

const blank = () => ({v: 1, seq: {toner: 0, dept: 0, staff: 0, device: 0, doc: 0}, toners: [], kinds: {}, depts: [], staff: [], devices: [], audit: [],
  set: {admin: "", foot: "", supplier: "", dirty: false, lastSave: "", lastShare: "", since: today()}});

/* ---------- 저장 ---------- */
function openDb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open("toner", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("kv"); r.result.createObjectStore("doc", {keyPath: "id"}); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(new Error("이 기기의 저장소를 열지 못했습니다. 시크릿 창이면 일반 창에서 열어 주세요."));
  });
}
const got = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function load() {
  DB = DB || await openDb();
  const t = DB.transaction(["kv", "doc"]);
  const [s, k, d] = await Promise.all([got(t.objectStore("kv").get("state")), got(t.objectStore("kv").get("bkey")), got(t.objectStore("doc").getAll())]);
  S = s || null; BKEY = k || null; DOCS = d;
}
function write(fn) {
  return new Promise((ok, no) => {
    let t;
    try { t = DB.transaction(["kv", "doc"], "readwrite", {durability: "strict"}); fn(t.objectStore("kv"), t.objectStore("doc")); }
    catch (e) { if (t) try { t.abort(); } catch {} no(e); return; }
    t.oncomplete = () => ok();
    t.onerror = t.onabort = () => no(new Error("태블릿에 저장하지 못했습니다. 저장 공간이 남았는지 확인해 주세요. 이번 입력은 반영되지 않았습니다."));
  });
}
/* 바꿀 내용을 사본에서 만들고, 저장이 끝난 뒤에만 화면에 쓰는 자료로 바꾼다. 한 번에 하나씩 처리한다. */
function commit(fn, dirty = true) {
  const job = queue.then(async () => {
    const s = structuredClone(S), puts = [];
    const r = await fn(s, d => { puts.push(d); return d; });
    if (dirty) s.set.dirty = true;
    await write((kv, doc) => { kv.put(s, "state"); puts.forEach(d => doc.put(d)); });
    S = s;
    for (const d of puts) { const i = DOCS.findIndex(x => x.id === d.id); i < 0 ? DOCS.push(d) : DOCS[i] = d; }
    return r;
  });
  queue = job.catch(() => {});
  return job;
}
const audit = (s, action, detail) => { s.audit.push({at: stamp(), action, detail}); if (s.audit.length > 2000) s.audit.splice(0, s.audit.length - 2000); };

/* ---------- 입력 검사 ---------- */
function text(d, key, label, limit, required = true) {
  const v = typeof d[key] === "string" ? d[key].replace(/[\x00-\x1f\x7f]/g, " ").trim() : "";
  if (required && !v) fail(`${label}을(를) 입력해 주세요.`);
  if (v.length > limit) fail(`${label}은(는) ${limit}자까지 입력할 수 있습니다.`);
  return v;
}
function integer(v, label, lo, hi) { if (!Number.isInteger(v) || v < lo || v > hi) fail(`${label}은(는) ${lo}~${hi} 사이의 숫자여야 합니다.`); return v; }
const isDay = s => typeof s === "string" && /^20\d\d-\d\d-\d\d$/.test(s) && dayOf(new Date(s + "T00:00")) === s;
const isMonth = s => /^20\d\d-(0[1-9]|1[0-2])$/.test(s || "") ? s : fail("조회할 월이 올바르지 않습니다.");

/* 서명의 여백을 잘라 작고 투명한 그림으로 저장한다. 비어 있으면 거부한다. */
async function signature(url, label) {
  if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) fail(`${label} 서명을 받아 주세요.`);
  const im = new Image(); im.src = url;
  try { await im.decode(); } catch { fail(`${label} 서명을 읽지 못했습니다. 다시 서명해 주세요.`); }
  const c = document.createElement("canvas"); c.width = im.width; c.height = im.height;
  const g = c.getContext("2d", {willReadFrequently: true}); g.drawImage(im, 0, 0);
  const p = g.getImageData(0, 0, c.width, c.height), a = p.data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4, k = Math.round((255 - (a[i] * 299 + a[i + 1] * 587 + a[i + 2] * 114) / 1000) * a[i + 3] / 255);
    a[i] = 22; a[i + 1] = 36; a[i + 2] = 44; a[i + 3] = k;
    if (k > 40) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  if (x1 < 0) fail(`${label} 서명이 비어 있습니다.`);
  g.putImageData(p, 0, 0);
  x0 = Math.max(0, x0 - 8); y0 = Math.max(0, y0 - 8); const w = Math.min(c.width, x1 + 9) - x0, h = Math.min(c.height, y1 + 9) - y0;
  const k = Math.min(1, 320 / w, 150 / h), o = document.createElement("canvas");
  o.width = Math.max(1, Math.round(w * k)); o.height = Math.max(1, Math.round(h * k));
  const q = o.getContext("2d"); q.imageSmoothingQuality = "high"; q.drawImage(c, x0, y0, w, h, 0, 0, o.width, o.height);
  const z = q.getImageData(0, 0, o.width, o.height); // 농도를 5단계로 줄여 파일을 작게 한다
  for (let i = 0; i < z.data.length; i += 4) { const a = Math.round(z.data[i + 3] / 63.75) * 63.75; z.data[i] = 22; z.data[i + 1] = 36; z.data[i + 2] = 44; z.data[i + 3] = a; }
  q.putImageData(z, 0, 0);
  return o.toDataURL("image/png");
}

/* ---------- 비밀번호와 백업 ---------- */
async function pbkdf(pin, salt) {
  const k = await crypto.subtle.importKey("raw", utf8(pin), "PBKDF2", false, ["deriveBits", "deriveKey"]);
  return {k, p: {name: "PBKDF2", hash: "SHA-256", salt, iterations: ITER}};
}
async function hashPin(pin, salt = crypto.getRandomValues(new Uint8Array(16))) { const {k, p} = await pbkdf(pin, salt); return hex(salt) + ":" + hex(await crypto.subtle.deriveBits(p, k, 256)); }
const checkPin = async (pin, saved) => await hashPin(pin, unhex(saved.split(":")[0])) === saved;
async function makeKey(pw, salt = crypto.getRandomValues(new Uint8Array(16))) { const {k, p} = await pbkdf(pw, salt); return {salt: hex(salt), key: await crypto.subtle.deriveKey(p, k, {name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"])}; }
function pinRule(p, label, n) {
  if (typeof p !== "string" || p.length < n || p.length > 64) fail(`${label}은(는) ${n}자리 이상이어야 합니다.`);
  if (new Set(p).size < 3) fail(`${label}에 같은 글자를 반복하지 마세요.`);
}
async function makeBackup() {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const raw = await pipe(utf8(JSON.stringify({state: S, docs: DOCS})), new CompressionStream("gzip"));
  const box = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv}, BKEY.key, raw));
  const now = new Date();
  return new File([`TONERBK1\n${BKEY.salt}\n${hex(iv)}\n${b64(box)}\n`], `토너백업_${today().replaceAll("-", "")}_${pad2(now.getHours())}${pad2(now.getMinutes())}.txt`, {type: "text/plain"});
}
async function openBackup(str, pw) {
  const [head, salt, iv, body] = str.replace(/\r/g, "").split("\n");
  if (head !== "TONERBK1" || !/^[0-9a-f]{32}$/.test(salt) || !/^[0-9a-f]{24}$/.test(iv || "") || !body) fail("토너 백업 파일이 아닙니다.");
  const k = await makeKey(pw, unhex(salt));
  let raw;
  try { raw = new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: unhex(iv)}, k.key, unb64(body))); }
  catch { fail("백업 비밀번호가 맞지 않거나 파일이 손상되었습니다.", 403); }
  return {k, ...clean(JSON.parse(new TextDecoder().decode(await pipe(raw, new DecompressionStream("gzip")))))};
}
/* 파일에서 온 자료는 아는 항목만, 정해진 형식으로 다시 만든다. */
function clean(x) {
  const bad = () => fail("파일 내용이 올바르지 않습니다.");
  const str = (v, n = 300) => v == null ? "" : typeof v === "string" && v.length <= n ? v : bad();
  const int = v => Number.isInteger(v) && Math.abs(v) < 1e9 ? v : bad();
  if (!x || !x.state || !Array.isArray(x.docs)) bad();
  const i = x.state, s = blank();
  for (const k of ["toners", "depts", "staff", "devices"]) if (!Array.isArray(i[k])) bad();
  s.toners = i.toners.map(t => ({id: int(t.id), code: str(t.code), color: COLORS.includes(t.color) ? t.color : bad(), models: str(t.models), min_qty: int(t.min_qty), active: t.active ? 1 : 0}));
  for (const k of ["depts", "staff"]) s[k] = i[k].map(t => ({id: int(t.id), name: str(t.name), active: t.active ? 1 : 0}));
  s.devices = i.devices.map(t => ({id: int(t.id), place: str(t.place), model: str(t.model), qty: int(t.qty), active: t.active ? 1 : 0, dept: str(t.dept)}));
  for (const [m, k] of Object.entries(i.kinds || {})) s.kinds[str(m)] = KINDS.includes(k) ? k : bad();
  s.audit = (i.audit || []).map(a => ({at: str(a.at), action: str(a.action), detail: str(a.detail, 500)}));
  for (const k of ["admin", "foot", "supplier", "lastSave", "lastShare"]) s.set[k] = str((i.set || {})[k]);
  if (isDay((i.set || {}).since)) s.set.since = i.set.since;
  const ids = new Set(s.toners.map(t => t.id)), img = v => v == null || v === "" ? "" : typeof v === "string" && v.length < 2e6 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v) ? v : bad();
  const docs = x.docs.map(d => ({id: int(d.id), req_id: /^[0-9a-f]{32}$/.test(d.req_id) ? d.req_id : bad(), kind: ["IN", "OUT", "ADJ"].includes(d.kind) ? d.kind : bad(), day: isDay(d.day) ? d.day : bad(),
    dept: str(d.dept), device: str(d.device), location: str(d.location), returned: !!d.returned, person: str(d.person), issuer: str(d.issuer), supplier: str(d.supplier), memo: str(d.memo),
    sig_person: img(d.sig_person), sig_issuer: img(d.sig_issuer), created_at: str(d.created_at), canceled_at: str(d.canceled_at), cancel_reason: str(d.cancel_reason),
    lines: (Array.isArray(d.lines) ? d.lines : bad()).map(l => ({toner_id: ids.has(l.toner_id) ? l.toner_id : bad(), qty: int(l.qty)}))}));
  if (new Set(docs.map(d => d.id)).size !== docs.length || ids.size !== s.toners.length) bad();
  const top = a => a.reduce((m, r) => Math.max(m, r.id), 0);
  s.seq = {toner: top(s.toners), dept: top(s.depts), staff: top(s.staff), device: top(s.devices), doc: top(docs)};
  return {state: s, docs};
}
async function replaceAll(state, docs, k) {
  await queue;
  await write((kv, doc) => { doc.clear(); kv.put(state, "state"); kv.put(k, "bkey"); docs.forEach(d => doc.put(d)); });
  await load();
}

/* ---------- 조회 ---------- */
function stockOf(s = S) { const m = {}; for (const d of DOCS) if (!d.canceled_at) for (const l of d.lines) m[l.toner_id] = (m[l.toner_id] || 0) + l.qty; return m; }
const byId = id => S.toners.find(t => t.id === id);
const sorted = list => [...list].sort((a, b) => a.day < b.day ? 1 : a.day > b.day ? -1 : b.id - a.id);
const linesOf = d => d.lines.map(l => ({code: byId(l.toner_id).code, color: byId(l.toner_id).color, qty: l.qty}));
function master(all) {
  const st = stockOf(), keep = a => structuredClone(all ? a : a.filter(r => r.active));
  return {today: today(), toners: keep(S.toners).map(t => ({...t, stock: st[t.id] || 0})), depts: keep(S.depts), staff: keep(S.staff).sort((a, b) => a.name.localeCompare(b.name, "ko")),
    kinds: {...S.kinds}, printers: keep(S.devices), supplier: S.set.supplier, foot: S.set.foot, backup: {dirty: S.set.dirty, lastSave: S.set.lastSave, lastShare: S.set.lastShare, since: S.set.since, docs: DOCS.length}};
}
const mask = n => !n ? "" : n[0] + "*".repeat(Math.max(1, n.length - 2)) + (n.length > 2 ? n[n.length - 1] : "");
function recent(q) {
  const off = +q.get("offset") || 0, kind = q.get("kind") || "", dept = q.get("dept") || "";
  const l = sorted(DOCS.filter(d => (!kind || d.kind === kind) && (!dept || d.dept === dept)));
  return {more: l.length > off + PAGE, docs: l.slice(off, off + PAGE).map(d => ({kind: d.kind, day: d.day, dept: d.dept, device: d.device, location: d.location, returned: d.returned, supplier: d.supplier,
    person: mask(d.person), issuer: mask(d.issuer), canceled: !!d.canceled_at, lines: linesOf(d)}))};
}
const monthDocs = m => sorted(DOCS.filter(d => d.day.startsWith(m))).map(({sig_person, sig_issuer, ...d}) => ({...d, lines: linesOf(d)}));
function summary(m) {
  return S.toners.map(t => { const r = {code: t.code, color: t.color, models: t.models, min_qty: t.min_qty, opening: 0, qin: 0, qout: 0, adj: 0, closing: 0};
    for (const d of DOCS) if (!d.canceled_at) for (const l of d.lines) if (l.toner_id === t.id) { const x = d.day.slice(0, 7);
      if (x < m) r.opening += l.qty; if (x <= m) r.closing += l.qty;
      if (x === m) d.kind === "IN" ? r.qin += l.qty : d.kind === "OUT" ? r.qout -= l.qty : r.adj += l.qty; }
    return r; });
}

/* ---------- 저장 동작 ---------- */
async function saveDoc(kind, d) {
  if (!/^[0-9a-f]{32}$/.test(d.req_id || "")) fail("요청이 올바르지 않습니다.");
  const sig = kind === "OUT" && {p: await signature(d.sig_person, "수령자"), i: await signature(d.sig_issuer, "불출자")};
  return commit((s, put) => {
    if (DOCS.some(x => x.req_id === d.req_id)) return {ok: true, repeated: true};
    const items = Array.isArray(d.items) ? d.items : [], seen = new Set(), st = stockOf();
    if (!items.length || items.length > 50) fail("토너와 수량을 선택해 주세요.");
    const doc = {id: ++s.seq.doc, req_id: d.req_id, kind, created_at: stamp(), canceled_at: "", cancel_reason: "", person: text(d, "person", kind === "IN" ? "입고자" : "수령자", 20), memo: text(d, "memo", "메모", 200, false),
      day: today(), dept: "", device: "", location: "", returned: false, issuer: "", supplier: "", sig_person: "", sig_issuer: ""};
    doc.lines = items.map(i => { const t = s.toners.find(x => x.id === i.toner_id && x.active);
      if (!t || seen.has(t.id)) fail("토너 선택이 올바르지 않습니다. 처음 화면에서 다시 시작해 주세요.");
      seen.add(t.id); integer(i.qty, "수량", 1, 999);
      if (kind === "OUT" && i.qty > (st[t.id] || 0)) fail(`${t.code} 재고가 ${st[t.id] || 0}개라 ${i.qty}개를 출고할 수 없습니다.`, 409);
      return {toner_id: t.id, qty: kind === "IN" ? i.qty : -i.qty}; });
    if (kind === "IN") {
      if (!isDay(d.day)) fail("입고일을 확인해 주세요.");
      if (d.day > today()) fail("입고일은 오늘 이후로 입력할 수 없습니다.");
      if (d.checked !== true) fail("거래명세서와 수량이 맞는지 확인해 주세요.");
      doc.day = d.day; doc.supplier = text(d, "supplier", "거래처", 40, false);
    } else {
      if (typeof d.returned !== "boolean") fail("다 쓴 토너를 반납받았는지 선택해 주세요.");
      Object.assign(doc, {dept: text(d, "dept", "수령부서", 30), device: text(d, "device", "사용장비", 40), location: text(d, "location", "설치위치", 40, false), returned: d.returned,
        issuer: text(d, "issuer", "불출자", 20), sig_person: sig.p, sig_issuer: sig.i});
    }
    put(doc); return {ok: true};
  });
}
const adjDoc = (s, t, diff, memo) => ({id: ++s.seq.doc, req_id: newReq(), kind: "ADJ", day: today(), created_at: stamp(), memo, lines: [{toner_id: t, qty: diff}],
  dept: "", device: "", location: "", returned: false, person: "", issuer: "", supplier: "", sig_person: "", sig_issuer: "", canceled_at: "", cancel_reason: ""});
const adjust = d => commit((s, put) => {
  const actual = integer(d.actual, "실제 수량", 0, 9999), reason = text(d, "reason", "사유", 100), t = s.toners.find(x => x.id === d.toner_id) || fail("토너를 찾을 수 없습니다.");
  const diff = actual - (stockOf()[t.id] || 0);
  if (diff) { put(adjDoc(s, t.id, diff, reason)); audit(s, "재고 조정", `${t.code} ${diff > 0 ? "+" : ""}${diff} (${reason})`); }
  return {ok: true, diff};
});
const cancel = d => commit((s, put) => {
  const reason = text(d, "reason", "취소 사유", 100), x = DOCS.find(r => r.id === d.id), st = stockOf();
  if (!x || x.canceled_at) fail("이미 취소되었거나 없는 기록입니다.", 409);
  for (const l of x.lines) if ((st[l.toner_id] || 0) - l.qty < 0) fail(`${byId(l.toner_id).code}는 이미 출고되어 취소하면 재고가 0보다 작아집니다. 출고 기록을 먼저 확인해 주세요.`, 409);
  put({...x, canceled_at: stamp(), cancel_reason: reason}); audit(s, "기록 취소", `${x.kind} #${x.id} (${reason})`); return {ok: true};
});
const saveToner = d => commit(s => {
  const v = {code: text(d, "code", "토너명", 40), color: COLORS.includes(d.color) ? d.color : fail("색상을 선택해 주세요."), models: text(d, "models", "사용 프린터", 120), min_qty: integer(d.min_qty, "부족 기준", 0, 999), active: d.active === false ? 0 : 1};
  if (!v.active && stockOf()[d.id]) fail("재고가 남아 있는 토너는 숨길 수 없습니다.", 409);
  if (s.toners.some(t => t.id !== d.id && t.code.toLowerCase() === v.code.toLowerCase())) fail("같은 이름의 토너가 이미 있습니다.", 409);
  if (d.id) Object.assign(s.toners.find(t => t.id === d.id) || fail("토너를 찾을 수 없습니다.", 404), v); else s.toners.push({id: ++s.seq.toner, ...v});
  audit(s, "품목 저장", v.code); return {ok: true};
});
const saveKind = d => commit(s => { const m = text(d, "model", "모델명", 40); if (!KINDS.includes(d.kind)) fail("프린터 종류를 선택해 주세요."); s.kinds[m] = d.kind; return {ok: true}; });
const saveDevice = d => commit(s => {
  const v = {place: text(d, "place", "설치장소", 40), model: text(d, "model", "모델명", 40), qty: integer(d.qty, "대수", 1, 99), active: d.active === false ? 0 : 1, dept: text(d, "dept", "담당 부서", 30, false)};
  if (v.dept && !s.depts.some(x => x.name === v.dept)) fail("담당 부서를 목록에서 선택해 주세요.");
  if (s.devices.some(x => x.id !== d.id && x.place === v.place && x.model === v.model)) fail("같은 장소에 같은 모델이 이미 있습니다. 대수를 고쳐 주세요.", 409);
  if (d.id != null) Object.assign(s.devices.find(x => x.id === d.id) || fail("프린터를 찾을 수 없습니다.", 404), v); else s.devices.push({id: ++s.seq.device, ...v});
  audit(s, "설치 프린터 저장", `${v.place} ${v.model} ${v.qty}대`); return {ok: true};
});
function addName(s, key, name, active = 1) { const list = key === "dept" ? s.depts : s.staff, x = list.find(r => r.name === name); x ? x.active = active : list.push({id: ++s.seq[key], name, active}); }
const saveName = (key, d) => commit(s => { addName(s, key, text(d, "name", "이름", key === "dept" ? 30 : 20), d.active === false ? 0 : 1); return {ok: true}; });

/* ---------- 엑셀 불러오기 ---------- */
const LINK = {"토너·재고": ["토너명", "색상", "사용 프린터", "부족 기준", "현재 재고(참고)", "실제 수량(입력)"], "입고 등록": ["입고일", "토너명", "수량", "입고자", "거래처", "메모"], "부서·담당자": ["구분", "이름"]};
const cellInt = (v, hi) => !v ? null : /^[0-9]{1,4}(\.0+)?$/.test(v) && +v <= hi ? +v : "";
function cellDay(v) {
  if (/^\d{5}(\.\d+)?$/.test(v)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+v) * 864e5); return d.toISOString().slice(0, 10); }
  const m = /^(20\d\d)[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?$/.exec(v), s = m && `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  return s && isDay(s) ? s : "";
}
function readLink(book) {
  const out = {};
  for (const [name, heads] of Object.entries(LINK)) {
    if (!book[name]) fail(`'${name}' 시트가 없습니다. 앱에서 받은 연동 엑셀을 사용해 주세요.`);
    const rows = book[name], top = rows[1] || [], lost = heads.find(h => !top.includes(h));
    if (lost) fail(`'${name}' 시트의 첫 줄에 '${lost}' 제목이 없습니다.`);
    if (rows.length > 3001) fail(`'${name}' 시트의 줄이 너무 많습니다.`);
    out[name] = [];
    for (let n = 2; n < rows.length; n++) { const r = rows[n] || [], v = Object.fromEntries(heads.map(h => [h, r[top.indexOf(h)] || ""])); if (Object.values(v).some(Boolean)) out[name].push([n, v]); }
  }
  return out;
}
async function planImport(bytes) {
  const data = readLink(await readXlsx(bytes)), st = stockOf(), p = {toners: [], counts: [], recv: [], names: [], errors: [], changes: [], skipped: 0};
  const find = k => S.toners.find(t => t.code.toLowerCase() === k), seen = new Set(), known = new Set(S.toners.map(t => t.code.toLowerCase())), counted = new Set(), same = {};
  for (const [n, v] of data["토너·재고"]) {
    const code = v["토너명"], color = v["색상"], models = v["사용 프린터"], k = code.toLowerCase(), low = cellInt(v["부족 기준"], 999), actual = cellInt(v["실제 수량(입력)"], 9999), old = find(k);
    const msg = !code ? "토너명이 없습니다." : code.length > 40 ? "토너명이 너무 깁니다." : seen.has(k) ? "같은 토너가 두 번 있습니다." : !COLORS.includes(color) ? "색상은 검정, 파랑, 빨강, 노랑 중 하나여야 합니다."
      : !models || models.length > 120 ? "사용 프린터를 120자 이내로 적어 주세요." : low === null || low === "" ? "부족 기준은 0~999 숫자여야 합니다." : actual === "" ? "실제 수량은 0~9999 숫자여야 합니다."
      : old && !old.active ? `${code}는 숨김 상태입니다. 앱에서 먼저 표시로 바꿔 주세요.` : "";
    if (msg) { p.errors.push(`[토너·재고] ${n}행: ${msg}`); continue; }
    seen.add(k); known.add(k);
    if (!old || old.color !== color || old.models !== models || old.min_qty !== low) { p.toners.push({k, code: old ? old.code : code, color, models, min_qty: low}); p.changes.push(`토너 ${old ? "수정" : "추가"}: ${code} (${color}, ${models}, 부족 기준 ${low})`); }
    if (actual !== null) { const cur = old ? st[old.id] || 0 : 0; counted.add(k); p.counts.push([k, actual, cur]); if (actual !== cur) p.changes.push(`재고 맞춤: ${code} ${cur}개 → ${actual}개`); }
  }
  for (const [n, v] of data["입고 등록"]) {
    const code = v["토너명"], k = code.toLowerCase(), day = cellDay(v["입고일"]), qty = cellInt(v["수량"], 999), person = v["입고자"], supplier = v["거래처"], memo = v["메모"], old = find(k);
    const msg = !day ? "입고일은 2026-12-17처럼 적어 주세요." : day > today() ? "입고일이 오늘보다 뒤입니다." : !known.has(k) || (old && !old.active) ? `등록되지 않은 토너입니다: ${code.slice(0, 40) || "(빈칸)"}` : !qty ? "수량은 1~999 숫자여야 합니다."
      : !person || person.length > 20 ? "입고자를 20자 이내로 적어 주세요." : supplier.length > 40 || memo.length > 200 ? "거래처나 메모가 너무 깁니다." : counted.has(k) ? "같은 토너에 입고와 실제 수량을 함께 적을 수 없습니다. 둘 중 하나만 적어 주세요." : "";
    if (msg) { p.errors.push(`[입고 등록] ${n}행: ${msg}`); continue; }
    const base = JSON.stringify([day, k, qty, person, supplier, memo]); same[base] = (same[base] || 0) + 1;
    const req = (await sha(`xlsx|${base}|${same[base]}`)).slice(0, 32);
    if (DOCS.some(d => d.req_id === req)) { p.skipped++; continue; }
    p.recv.push({req, day, k, qty, person, supplier, memo}); p.changes.push(`입고: ${day} ${code} ${qty}개 (입고자 ${person})`);
  }
  const have = {dept: new Set(S.depts.filter(x => x.active).map(x => x.name)), staff: new Set(S.staff.filter(x => x.active).map(x => x.name))};
  for (const [n, v] of data["부서·담당자"]) {
    const key = {"부서": "dept", "담당자": "staff"}[v["구분"]], name = v["이름"];
    if (!key || !name || name.length > (key === "dept" ? 30 : 20)) p.errors.push(`[부서·담당자] ${n}행: 구분은 부서 또는 담당자로, 이름은 부서 30자·담당자 20자 이내로 적어 주세요.`);
    else if (!have[key].has(name)) { have[key].add(name); p.names.push([key, name]); p.changes.push(`${v["구분"]} 추가: ${name}`); }
  }
  p.key = await sha(JSON.stringify([p.toners, p.counts, p.recv, p.names]));
  return p;
}
async function importXlsx(d) {
  const p = await planImport(d.file);
  if (!d.key) return {errors: p.errors, changes: p.changes, skipped: p.skipped, key: p.key};
  if (p.errors.length || !p.changes.length) fail("반영할 수 없는 파일입니다. 내용을 다시 확인해 주세요.");
  if (d.key !== p.key) fail("확인하는 사이에 재고나 파일이 바뀌었습니다. 파일을 다시 선택해 주세요.", 409);
  return commit((s, put) => {
    for (const {k, ...v} of p.toners) { const t = s.toners.find(x => x.code.toLowerCase() === k); t ? Object.assign(t, v) : s.toners.push({id: ++s.seq.toner, ...v, active: 1}); }
    p.names.forEach(([key, name]) => addName(s, key, name));
    const id = k => s.toners.find(x => x.code.toLowerCase() === k).id;
    for (const r of p.recv) put({...adjDoc(s, id(r.k), r.qty, r.memo), req_id: r.req, kind: "IN", day: r.day, person: r.person, supplier: r.supplier});
    for (const [k, actual, cur] of p.counts) if (actual !== cur) put(adjDoc(s, id(k), actual - cur, "엑셀 실사 수량"));
    audit(s, "엑셀 불러오기", `${p.changes.length}건 반영`); return {ok: true, count: p.changes.length};
  });
}

/* ---------- 엑셀 내보내기 ---------- */
const HW = [12, 8, 16, 8, 8, 16, 18, 16, 18, 14, 14, 12, 26, 20];
function historyRows(m = "") {
  const b = [["일자", "구분", "토너", "색상", "수량", "부서", "프린터 종류", "사용장비", "설치위치", "거래처", "입고자/수령자", "불출자", "메모", "상태"]], n = {IN: "입고", OUT: "출고", ADJ: "조정"};
  for (const d of monthDocs(m).reverse()) for (const l of d.lines) b.push([d.day, n[d.kind], l.code, l.color, d.kind === "ADJ" ? l.qty : Math.abs(l.qty), d.dept, S.kinds[d.device] || "", d.device, d.location, d.supplier, d.person, d.issuer, d.memo, d.canceled_at ? `취소 (${d.cancel_reason})` : "정상"]);
  return b;
}
const HEAD = {b: 1, fill: "E4E9E8", h: "center"};
const table = (name, rows, widths) => ({name, widths, freeze: true, landscape: true, cells: rows.map((r, i) => r.map(v => i ? {v} : {v, s: HEAD}))});
function stockXlsx(m) {
  const a = [["토너", "색상", "사용 프린터", "월초 재고", "입고", "출고", "조정", "월말 재고", "부족 기준"], ...summary(m).map(r => [r.code, r.color, r.models, r.opening, r.qin, r.qout, r.adj, r.closing, r.min_qty])];
  return writeXlsx([table("재고 현황", a, [16, 8, 26, 11, 9, 9, 9, 11, 11]), table("입출고 내역", historyRows(m), HW)]);
}
function linkXlsx() {
  const st = stockOf(), guide = ["토너 입출고 연동 엑셀", "이 파일을 고쳐서 [관리자] > [엑셀 연동]에서 다시 불러올 수 있습니다. 시트 이름과 첫 줄 제목은 바꾸지 마세요.",
    "토너·재고: 품목을 추가하거나 고칩니다. 노란 칸에 직접 센 수량을 적으면 재고가 그 수량으로 맞춰집니다. 빈칸이면 그대로 둡니다.", "입고 등록: 입고 내역을 한 줄에 하나씩 적습니다. 같은 내용을 다시 불러오면 중복으로 보고 건너뜁니다.",
    "부서·담당자: 새 부서나 담당자를 추가합니다. 줄을 지워도 앱에서 삭제되지는 않습니다.", "입출고 내역(보기용): 전체 기간 기록입니다. 여기를 고쳐도 앱에 반영되지 않습니다.",
    "출고는 수령자와 불출자의 서명이 필요하므로 엑셀로 등록할 수 없습니다. 태블릿에서 입력해 주세요.", "직원 이름이 들어 있습니다. 병원에서 허용한 곳에만 보관하세요."];
  const t = table("토너·재고", [LINK["토너·재고"], ...S.toners.filter(x => x.active).map(x => [x.code, x.color, x.models, x.min_qty, st[x.id] || 0, ""])], [18, 10, 30, 12, 20, 20]);
  t.cells.forEach((r, i) => { if (i) r[5].s = {fill: "FFF6D6"}; });
  return writeXlsx([{name: "안내", widths: [100], cells: guide.map(v => [{v}])}, t, table("입고 등록", [LINK["입고 등록"]], [14, 18, 10, 14, 16, 34]),
    table("부서·담당자", [LINK["부서·담당자"], ...S.depts.filter(x => x.active).map(x => ["부서", x.name]), ...S.staff.filter(x => x.active).map(x => ["담당자", x.name])], [12, 24]), table("입출고 내역(보기용)", historyRows(), HW)]);
}
async function ledgerXlsx(m) {
  const rows = []; for (const d of sorted(DOCS.filter(x => x.kind === "OUT" && !x.canceled_at && x.day.startsWith(m))).reverse()) for (const l of d.lines) rows.push([d, l]);
  const per = 18, pages = Math.max(1, Math.ceil(rows.length / per)), [y, mo] = m.split("-"), sheets = [];
  const T = "thin", M = "medium", W = [1.88, 9, 14, 20, 23.38, 10, 8, 13.62, 13, 13.62, 13], H = {1: 9.75, 2: 36.75, 3: 24, 4: 24, 23: 12, 24: 22};
  for (let i = 5; i < 23; i++) H[i] = 27;
  for (let p = 0; p < pages; p++) {
    const c = [], images = [], set = (r, col, v, s) => { (c[r - 1] = c[r - 1] || [])[col] = {v, s}; };
    const band = (r, a, b, v, s) => { for (let k = a; k <= b; k++) set(r, k, k === a ? v : "", {...s, l: k === a ? M : 0, r: k === b ? M : 0, t: M, bt: M}); };
    band(2, 1, 10, "토 너  출 고  대 장", {b: 1, sz: 18, fill: "FCE8DA", h: "center"});
    band(3, 1, 2, "관리부서", {b: 1, fill: "FCE8DA", h: "center"}); band(3, 3, 4, S.set.foot.split(" ").pop() || "", {h: "center"});
    band(3, 5, 6, "사용기간", {b: 1, fill: "FCE8DA", h: "center"}); band(3, 7, 10, `${y}년 ${+mo}월`, {h: "center"});
    const edge = k => ({l: k === 1 || k === 9 ? M : T, r: k === 10 ? M : T});
    ["일자", "수령부서", "토너명", "사용장비 / 설치위치", "반납 확인", "수량", "수령자", "서명", "불출자", "서명"].forEach((v, i) => set(4, i + 1, v, {b: 1, sz: 10, fill: i < 8 ? "D9EAF7" : "EAF0DD", h: "center", t: M, bt: T, ...edge(i + 1)}));
    for (let i = 0; i < per; i++) {
      const r = i + 5, x = rows[p * per + i], t = x && byId(x[1].toner_id), d = x && x[0];
      const dev = d ? (S.kinds[d.device] ? S.kinds[d.device] + "\n" : "") + [d.device, d.location].filter(Boolean).join(" / ") : "";
      const v = d ? [`${+d.day.slice(5, 7)}/${+d.day.slice(8)}`, d.dept, `${t.code} (${t.color})`, dev, d.returned ? "확인" : "미반납", -x[1].qty, d.person, "", d.issuer, ""] : Array(10).fill("");
      v.forEach((z, k) => set(r, k + 1, z, {h: "center", wrap: k === 3, sz: k === 3 ? (dev.length > 46 ? 7 : 8) : 11, t: T, bt: i === per - 1 ? M : T, ...edge(k + 1)}));
      if (d) for (const [k, sig] of [[8, d.sig_person], [10, d.sig_issuer]]) if (sig) {
        const im = new Image(); im.src = sig; await im.decode();
        const cw = Math.floor(W[k] * 7 + 5), ch = 36, z = Math.min((cw - 6) / im.width, (ch - 10) / im.height), w = Math.max(1, Math.floor(im.width * z)), h = Math.max(1, Math.floor(im.height * z));
        images.push({col: k, row: r - 1, x: (cw - w) >> 1, y: (ch - h) >> 1, w, h, png: unb64(sig.split(",")[1])});
      }
    }
    for (let k = 1; k <= 10; k++) { set(23, k, "", {l: k === 1 ? M : 0, r: k === 10 ? M : 0}); set(24, k, k === 1 ? "※ 토너 수령 시 사용부서 및 사용장비(복합기/프린터) 확인 후 수령자가 직접 서명하여 주시기 바랍니다." : "", {sz: 9, l: k === 1 ? M : 0, r: k === 10 ? M : 0, bt: M}); }
    sheets.push({name: "토너 출고대장" + (pages > 1 ? ` (${p + 1})` : ""), widths: W, heights: H, cells: c, images, landscape: true, onePage: true, footer: S.set.foot, area: "$B$2:$K$24", merges: ["B2:K2", "B3:C3", "D3:E3", "F3:G3", "H3:K3", "B24:K24"]});
  }
  return writeXlsx(sheets);
}

/* ---------- 화면에서 부르는 창구 ---------- */
async function api(path, d) {
  const u = new URL(path, "http://x"), p = u.pathname, q = u.searchParams;
  if (!DB) await load();
  if (p === "/api/state") return {ready: !!S};
  if (p === "/api/setup") {
    if (S) fail("이미 설정되어 있습니다.", 409);
    pinRule(d.admin_pin, "관리자 비밀번호", 6); pinRule(d.backup_pin, "백업 비밀번호", 10);
    if (d.admin_pin === d.backup_pin) fail("두 비밀번호를 서로 다르게 정해 주세요.");
    let x = {state: blank(), docs: []};
    if (d.init) { if (!/^TONERINIT1\r?\n/.test(d.init)) fail("옮겨 올 자료 파일이 아닙니다. 백업 파일이라면 [백업에서 복원]을 눌러 주세요."); try { x = JSON.parse(d.init.slice(d.init.indexOf("\n") + 1)); } catch { fail("파일을 읽지 못했습니다."); } x = clean(x); }
    x.state.set.admin = await hashPin(d.admin_pin); x.state.set.since = today(); x.state.set.dirty = true; audit(x.state, "설정", "처음 설정");
    await replaceAll(x.state, x.docs, await makeKey(d.backup_pin)); return {ok: true};
  }
  if (p === "/api/restore") { if (S && Date.now() > adminUntil) fail("관리자 확인이 필요합니다.", 401); const x = await openBackup(d.text, d.pin); audit(x.state, "복원", "백업에서 복원"); await replaceAll(x.state, x.docs, x.k); return {ok: true, docs: x.docs.length}; }
  if (!S) fail("처음 설정이 필요합니다.", 401);
  if (p === "/api/master") return master(false);
  if (p === "/api/history") return recent(q);
  if (p === "/api/in") return saveDoc("IN", d);
  if (p === "/api/out") return saveDoc("OUT", d);
  if (p === "/api/logout") { adminUntil = 0; return {ok: true}; }
  if (p === "/api/backup") return makeBackup();
  if (p === "/api/backed") return commit(s => { if (d.how === "share") s.set.lastShare = today(); else { s.set.lastSave = stamp(); s.set.dirty = false; } return {ok: true}; }, false);
  if (p === "/api/login") {
    const f = JSON.parse(localStorage.getItem("toner-fail") || "[0,0]");
    if (f[1] > Date.now()) fail("여러 번 틀려 잠시 잠겼습니다. 5분 뒤 다시 시도해 주세요.", 429);
    if (typeof d.pin !== "string" || d.pin.length > 64 || !await checkPin(d.pin, S.set.admin)) { localStorage.setItem("toner-fail", JSON.stringify(f[0] + 1 >= 5 ? [0, Date.now() + LOCK_MS] : [f[0] + 1, 0])); fail("번호가 맞지 않습니다.", 403); }
    localStorage.removeItem("toner-fail"); adminUntil = Date.now() + ADMIN_IDLE; return {ok: true};
  }
  if (!p.startsWith("/api/admin/")) fail("없는 기능입니다.", 404);
  if (Date.now() > adminUntil) fail("관리자 확인이 필요합니다.", 401);
  adminUntil = Date.now() + ADMIN_IDLE;
  const xlsx = async (name, fn) => { const b = await fn(); await commit(s => audit(s, "엑셀 저장", name), false); return b; };
  switch (p.slice(11)) {
    case "master": return master(true);
    case "docs": { const m = isMonth(q.get("month")); return {docs: monthDocs(m), summary: summary(m)}; }
    case "sig": { const x = DOCS.find(r => r.id === +q.get("id")); return x ? {person: x.sig_person, issuer: x.sig_issuer} : fail("서명이 없습니다.", 404); }
    case "ledger.xlsx": return xlsx("출고대장", () => ledgerXlsx(isMonth(q.get("month"))));
    case "stock.xlsx": return xlsx("재고·입출고 내역", () => stockXlsx(isMonth(q.get("month"))));
    case "link.xlsx": return xlsx("연동 엑셀", linkXlsx);
    case "import": return importXlsx(d);
    case "adjust": return adjust(d);
    case "cancel": return cancel(d);
    case "toner": return saveToner(d);
    case "kind": return saveKind(d);
    case "device": return saveDevice(d);
    case "dept": return saveName("dept", d);
    case "staff": return saveName("staff", d);
    case "info": return commit(s => { s.set.foot = text(d, "foot", "부서 표기", 40, false); s.set.supplier = text(d, "supplier", "거래처", 40, false); return {ok: true}; });
    case "pin": {
      if (d.which === "admin") { pinRule(d.pin, "관리자 비밀번호", 6); const h = await hashPin(d.pin); return commit(s => { s.set.admin = h; audit(s, "보안", "관리자 비밀번호 변경"); return {ok: true}; }); }
      pinRule(d.pin, "백업 비밀번호", 10); const k = await makeKey(d.pin); await write(kv => kv.put(k, "bkey")); BKEY = k; return commit(s => { audit(s, "보안", "백업 비밀번호 변경"); return {ok: true}; });
    }
  }
  fail("없는 기능입니다.", 404);
}
