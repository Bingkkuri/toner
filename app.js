"use strict";
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const main = $("#main"), foot = $("#foot"), dlg = $("#dlg"), msg = $("#msg");
const KIND = {IN: "입고", OUT: "출고", ADJ: "조정"};
let M = null, F = null, view = "", idle = 0, doneTimer = 0;

let msgT;
function say(t, ok) { const m = msg; (dlg.open ? dlg : document.body).append(m); m.textContent = t; m.className = ok ? "ok" : ""; m.hidden = false; clearTimeout(msgT); msgT = setTimeout(() => m.hidden = true, 5000); }
async function tryDo(fn, btn) {
  if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (e) {
    say(e.message);
    if (e.status === 401) view === "admin" ? home() : start();
  } finally { if (btn) btn.disabled = false; }
}
function show(name, html, footer) {
  view = name; msg.hidden = true; main.innerHTML = html; main.scrollTop = 0;
  foot.hidden = !footer; foot.innerHTML = footer || "";
  $("#adm").hidden = name !== "home";
}
const reqId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("");
const modelsOf = list => [...new Set(list.flatMap(t => t.models.split(",").map(x => x.trim())))].filter(Boolean);
const named = m => m.split(",").map(x => x.trim()).filter(Boolean).map(x => `${M.kinds[x] || ""} ${x}`.trim()).join(", ");
const groups = list => { const g = new Map(); for (const t of list) g.set(t.models, [...(g.get(t.models) || []), t]); return g; };

/* ---------- 시작 ---------- */
async function start() {
  try {
    if (navigator.locks && !await new Promise(ok => navigator.locks.request("toner-app", {ifAvailable: true}, l => { ok(!!l); return l ? new Promise(() => {}) : null; })))
      return show("wait", `<div class="center"><h2>다른 탭에서 이미 열려 있습니다</h2><p>기록이 엇갈리지 않도록 한 곳에서만 씁니다. 다른 탭을 닫은 뒤 다시 확인해 주세요.</p><button class="go" id="again">다시 확인</button></div>`), $("#again").onclick = () => location.reload();
    (await api("/api/state")).ready ? home() : setup();
  } catch (e) { show("wait", `<div class="center"><h2>앱을 열지 못했습니다</h2><p>${esc(e.message)}</p><button class="go" id="again">다시 열기</button></div>`); $("#again").onclick = () => location.reload(); }
}
const readText = f => f.size > 2e8 ? Promise.reject(new Error("파일이 너무 큽니다.")) : f.text();
function setup() {
  $("#title").textContent = "토너 입출고";
  show("setup", `<form class="center" style="max-width:620px"><h2>처음 설정</h2><p>기록과 서명은 이 태블릿에만 저장됩니다.</p>
   <div class="fld"><label for="p1">관리자 비밀번호</label><input id="p1" type="password" autocomplete="new-password" required minlength="6"><p class="hint">기록 취소, 재고 조정, 엑셀 저장에 씁니다. 6자리 이상.</p></div>
   <div class="fld"><label for="p2">백업 비밀번호</label><input id="p2" type="password" autocomplete="new-password" required minlength="10"></div>
   <div class="fld"><label for="p3">백업 비밀번호 확인</label><input id="p3" type="password" autocomplete="new-password" required minlength="10"><p class="hint">백업 파일을 잠급니다. 10자리 이상. <b>잊으면 누구도 백업을 열 수 없으니</b> 따로 적어 보관해 주세요.</p></div>
   <div class="fld"><label for="p4">옮겨 올 자료 파일 (선택)</label><input id="p4" type="file" accept=".txt,text/plain" style="padding-top:10px"><p class="hint">PC용 토너관리에서 내보낸 파일이 있으면 선택해 주세요.</p></div>
   <button class="go">설정 저장</button><button type="button" id="rs">백업에서 복원</button></form>`);
  $("#rs").onclick = () => restore(home);
  $("form").onsubmit = e => { e.preventDefault(); tryDo(async () => {
    if ($("#p2").value !== $("#p3").value) throw new Error("백업 비밀번호가 서로 다릅니다.");
    const f = $("#p4").files[0];
    await api("/api/setup", {admin_pin: $("#p1").value, backup_pin: $("#p2").value, init: f ? await readText(f) : ""});
    keep(); home();
  }, e.submitter); };
}
/* 브라우저가 저장 공간을 정리할 때 이 앱의 기록을 지우지 않도록 요청한다. */
async function keep() { try { return await navigator.storage.persisted() || await navigator.storage.persist(); } catch { return false; } }

/* ---------- 백업 ---------- */
function download(file, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function saveBackup() { const f = await api("/api/backup"); download(f, f.name); await api("/api/backed", {how: "save"}); }
/* 하루의 첫 저장 때와 오후 5시 이후 한 번, 바뀐 기록이 있으면 잠긴 백업 파일을 다운로드 폴더에 남긴다. */
let backing = false;
async function autoBackup() {
  if (!M || !M.backup || backing) return;
  const now = new Date(), last = M.backup.lastSave;
  if (!M.backup.dirty || !(last.slice(0, 10) !== M.today || (now.getHours() >= 17 && +last.slice(11, 13) < 17))) return;
  backing = true;
  try { await saveBackup(); } catch (e) { say("자동 백업을 만들지 못했습니다. " + e.message); } finally { backing = false; }
}
const sinceShare = b => Math.round((new Date(today()) - new Date(b.lastShare || b.since)) / 864e5);
async function sendBackup(after) {
  await tryDo(async () => {
    const f = await api("/api/backup"), can = navigator.canShare && navigator.canShare({files: [f]});
    ask("백업 보내기", `<p>백업 비밀번호로 잠긴 파일입니다. 직원 이름과 서명이 들어 있으니 <b>받는 사람을 꼭 확인</b>해 주세요. 비밀번호는 같은 메일에 적지 마세요.</p><p class="hint">${esc(f.name)}, ${Math.max(1, Math.round(f.size / 1024)).toLocaleString()}KB</p>
      ${can ? "" : `<p>이 브라우저는 파일 공유를 지원하지 않습니다. 파일을 내려받아 메일에 직접 첨부해 주세요.</p><button type="button" id="dl">파일 내려받기</button>`}`, can ? "메일 등으로 보내기" : "보냈습니다", async () => {
      if (can) try { await navigator.share({files: [f], title: "토너 백업"}); } catch (e) { if (e.name === "AbortError") throw new Error("보내지 않았습니다."); throw new Error("공유 창을 열지 못했습니다. 다시 눌러 주세요."); }
      await api("/api/backed", {how: "share"}); setTimeout(after);
    });
    if (!can) $("#dl").onclick = () => download(f, f.name);
  });
}
function restore(after) {
  ask("백업에서 복원", `<p>지금 태블릿에 있는 기록은 모두 백업 파일의 내용으로 바뀝니다.</p><div class="fld"><label for="bf">백업 파일</label><input id="bf" type="file" accept=".txt,text/plain" style="padding-top:10px" required></div>
    <div class="fld"><label for="bp">백업 비밀번호</label><input id="bp" type="password" autocomplete="off" required></div><p class="hint">관리자 비밀번호도 백업할 때의 것으로 돌아갑니다.</p>`, "복원", async () => {
    const d = await api("/api/restore", {text: await readText($("#bf").files[0]), pin: $("#bp").value}); keep(); setTimeout(async () => { await after(); say(`기록 ${d.docs}건을 복원했습니다.`, true); });
  });
}

/* ---------- 첫 화면 ---------- */
async function home() {
  clearTimeout(doneTimer); F = null;
  if (dlg.open) dlg.close();
  await tryDo(async () => {
    M = await api("/api/master");
    const d = new Date(M.today + "T00:00");
    $("#day").textContent = d.toLocaleDateString("ko-KR", {year: "numeric", month: "long", day: "numeric", weekday: "long"});
    $("#title").textContent = "토너 입출고";
    let h = "";
    for (const [m, ts] of groups(M.toners)) h += `<section class="grp"><h3>${esc(named(m))}</h3><div class="cells">` + ts.map(t =>
      `<div class="cell ${t.color} ${t.stock <= t.min_qty ? "low" : ""}"><span>${esc(t.code)}</span><b class="num">${t.stock}개</b>${t.stock <= t.min_qty ? `<span class="tag">${t.stock ? "부족" : "없음"}</span>` : `<span class="hint">${t.color}</span>`}</div>`).join("") + "</div></section>";
    const late = M.backup.docs && sinceShare(M.backup) >= 7;
    show("home", `${late ? `<div class="sum late"><span>백업을 태블릿 밖으로 보낸 지 ${sinceShare(M.backup)}일 지났습니다.</span><button id="sb">백업 보내기</button></div>` : ""}<div class="home"><div class="acts"><button class="go" id="out">출고<small>토너를 내줄 때</small></button><button id="in">입고<small>토너가 들어왔을 때</small></button><button id="hist">기록 보기</button></div><div><h2 style="margin-bottom:12px">현재 재고</h2>${h}</div></div>`);
    $("#out").onclick = () => { F = {kind: "out", req_id: reqId(), step: 1, dept: "", device: "", location: "", mode: "", qty: {}, returned: null, person: "", issuer: "", sig: {}}; outStep(); };
    if (late) $("#sb").onclick = () => sendBackup(home);
    $("#hist").onclick = () => { H = {kind: "", dept: "", docs: []}; history_(); };
    $("#in").onclick = () => { F = {kind: "in", req_id: reqId(), qty: {}, person: "", day: M.today, supplier: M.supplier, memo: "", checked: false}; inForm(); };
  });
}

/* ---------- 기록 보기 ---------- */
let H = null;
function history_() {
  show("hist", `<div class="col" style="gap:14px"><div class="bar" style="margin:0"><div class="chips" data-chips="hk">${[["", "전체"], ["OUT", "출고"], ["IN", "입고"], ["ADJ", "조정"]].map(([v, n]) => `<button type="button" aria-pressed="${v === H.kind}" data-v="${v}">${n}</button>`).join("")}</div>
    <select id="hd" aria-label="부서"><option value="">모든 부서</option>${M.depts.map(d => `<option>${esc(d.name)}</option>`).join("")}</select></div>
    <div id="hl"></div></div>`, `<button id="bk">첫 화면으로</button><span class="sp">이름은 일부만 보입니다. 전체 이름과 서명은 관리자 화면에서 확인합니다.</span>`);
  $("#title").textContent = "기록 보기";
  $("#bk").onclick = home;
  onChips("hk", v => { H.kind = v; if (v === "IN" || v === "ADJ") { H.dept = ""; $("#hd").value = ""; } hLoad(true); });
  $("#hd").onchange = e => { H.dept = e.target.value; if (H.dept && H.kind !== "OUT") { H.kind = "OUT"; $$('[data-chips="hk"] button').forEach(b => b.setAttribute("aria-pressed", b.dataset.v === "OUT")); } hLoad(true); };
  hLoad(true);
}
async function hLoad(fresh, btn) {
  const n = H.n = (H.n || 0) + 1;
  await tryDo(async () => {
    const d = await api("/api/history?" + new URLSearchParams({kind: H.kind, dept: H.dept, offset: fresh ? 0 : H.docs.length}));
    if (view !== "hist" || n !== H.n) return;
    H.docs = fresh ? d.docs : [...H.docs, ...d.docs];
    const days = new Map(); for (const x of H.docs) days.set(x.day, [...(days.get(x.day) || []), x]);
    $("#hl").innerHTML = [...days].map(([day, l]) => `<section class="grp hday"><h3>${new Date(day + "T00:00").toLocaleDateString("ko-KR", {year: "numeric", month: "long", day: "numeric", weekday: "long"})}</h3>${l.map(x => `<div class="hrow ${x.canceled ? "off" : ""}"><span class="kd ${x.kind}">${KIND[x.kind]}</span>
      <div>${x.lines.map(i => `<b>${esc(i.code)}</b> ${x.kind === "ADJ" && i.qty > 0 ? "+" : ""}${x.kind === "ADJ" ? i.qty : Math.abs(i.qty)}개`).join("<br>")}</div>
      <div>${x.kind === "OUT" ? `<b>${esc(x.dept)}</b>${x.location ? ", " + esc(x.location) : ""}<br><span class="hint">${esc(named(x.device))}</span>` : esc(x.supplier || "")}</div>
      <div>${x.kind === "OUT" ? `수령 ${esc(x.person)}<br>불출 ${esc(x.issuer)}` : esc(x.person)}</div>
      <div>${x.canceled ? '<span class="tag">취소됨</span>' : x.kind === "OUT" && !x.returned ? '<span class="tag">다 쓴 토너 미반납</span>' : ""}</div></div>`).join("")}</section>`).join("") || `<p class="sum">조건에 맞는 기록이 없습니다.</p>`;
    if (d.more) { $("#hl").insertAdjacentHTML("beforeend", `<button type="button" id="hm" style="width:100%">이전 기록 더 보기</button>`); $("#hm").onclick = e => hLoad(false, e.target); }
    if (fresh) main.scrollTop = 0;
  }, btn);
}

/* ---------- 공통 입력 ---------- */
const chips = (name, list, cur) => `<div class="chips" data-chips="${name}">` + list.map(v => `<button type="button" aria-pressed="${v === cur}" data-v="${esc(v)}">${esc(v)}</button>`).join("") + "</div>";
function onChips(name, fn) { $$(`[data-chips="${name}"] button`).forEach(b => b.onclick = () => { $$("button", b.parentNode).forEach(x => x.setAttribute("aria-pressed", x === b)); fn(b.dataset.v); }); }
function picker(list, limit) {
  return `<div class="pick">` + list.map(t => { const q = F.qty[t.id] || 0; return `<div class="item ${t.color} ${q ? "on" : ""}" data-t="${t.id}"><div><b>${esc(t.code)}</b><br><span class="hint">${t.color}, 재고 ${t.stock}개</span></div><button type="button" data-d="-1" aria-label="${esc(t.code)} 줄이기" ${q ? "" : "disabled"}>−</button><output>${q}</output><button type="button" data-d="1" aria-label="${esc(t.code)} 늘리기" ${limit && q >= t.stock ? "disabled" : ""}>+</button></div>`; }).join("") + "</div>";
}
function onPicker(limit, fn) {
  $$(".item").forEach(el => { const t = M.toners.find(x => x.id == el.dataset.t), [a, b] = $$("button", el);
    const set = d => { const q = Math.max(0, Math.min(limit ? t.stock : 999, (F.qty[t.id] || 0) + d));
      if (q) F.qty[t.id] = q; else delete F.qty[t.id];
      $("output", el).textContent = q; a.disabled = !q; b.disabled = limit && q >= t.stock; el.classList.toggle("on", q > 0); fn && fn(); };
    a.onclick = () => set(-1); b.onclick = () => set(1); });
}
const items = () => Object.entries(F.qty).map(([id, qty]) => ({toner_id: +id, qty}));
const listText = () => items().map(i => `${M.toners.find(t => t.id === i.toner_id).code} ${i.qty}개`).join(", ");
const total = () => items().reduce((a, i) => a + i.qty, 0);
function nameField(key, label) {
  const s = M.staff.map(x => x.name);
  return `<div class="fld"><label for="f-${key}">${label} 이름</label>${s.length && key !== "recv" ? chips(key, s, F[key]) + '<div style="height:10px"></div>' : ""}<input id="f-${key}" maxlength="20" autocomplete="off" value="${esc(F[key === "recv" ? "person" : key])}"></div>`;
}
function onName(key, prop) { const i = $("#f-" + key); i.oninput = () => { F[prop] = i.value.trim(); $$(`[data-chips="${key}"] button`).forEach(b => b.setAttribute("aria-pressed", b.dataset.v === F[prop])); };
  onChips(key, v => { i.value = v; F[prop] = v; }); }
async function send(path, body, title, btn) {
  await tryDo(async () => {
    const t = listText();
    await api(path, body);
    F = null;
    show("done", `<div class="done"><h2>${title}</h2><p>${esc(t)}</p><button class="go" id="gh">첫 화면으로</button></div>`);
    $("#gh").onclick = home;
    doneTimer = setTimeout(home, 6000);
    M = await api("/api/master"); await autoBackup();
  }, btn);
}

/* ---------- 출고 ---------- */
function outStep() {
  $("#title").textContent = `출고 ${F.step}/3`;
  const btns = next => `<button id="bk">${F.step === 1 ? "그만두기" : "이전"}</button><span class="sp" id="sum"></span><button class="go" id="nx">${next}</button>`;
  if (F.step === 1) {
    const rank = m => (KINDS.indexOf(M.kinds[m]) + 99) % 99 + (KINDS.includes(M.kinds[m]) ? 0 : 99);
    const models = modelsOf(M.toners).sort((a, b) => rank(a) - rank(b));
    const dong = p => /^[A-Z]동 /.test(p) ? p.slice(0, 2) : "동 구분 없음", room = p => p.replace(/^[A-Z]동 /, "");
    const spotsOf = dept => [...new Set(M.printers.filter(d => d.dept === dept).map(d => d.place))].sort((a, b) => a.localeCompare(b, "ko", {numeric: true}));
    const devs = list => `<div class="chips devs" data-chips="device">${list.map(m => `<button type="button" aria-pressed="${m === F.device}" data-v="${esc(m)}" ${models.includes(m) ? "" : "disabled"}>${M.kinds[m] || "기타 기기"}<small>${esc(m)}${models.includes(m) ? "" : ", 맞는 토너 미등록"}</small></button>`).join("")}</div>`;
    show("out", `<div class="col"><div class="fld"><span class="lb">어느 부서에서 받아 가나요?</span>${chips("dept", M.depts.map(d => d.name), F.dept)}</div>
      <div class="fld"><span class="lb">프린터가 어디에 있나요?</span><div id="spots"></div></div>
      <div id="man"><div class="fld"><span class="lb">어떤 프린터인가요?</span>${devs(models)}<p class="hint" style="margin:8px 0 20px">기기 앞면의 모델명을 확인해 주세요. 복합기는 복사와 스캔이 되는 기기이고, 대형은 A3 용지까지 나오는 큰 기기입니다.</p></div>
      <div class="fld"><label for="loc">설치위치 (선택)</label><input id="loc" maxlength="40" autocomplete="off" placeholder="예: A동 접수창구" value="${esc(F.mode === "man" ? F.location : "")}"></div></div></div>`, btns("다음"));
    const sum = () => $("#sum").textContent = F.device ? [F.mode === "man" ? "" : F.location, named(F.device)].filter(Boolean).join(", ") : "";
    const pickDev = m => { if (F.device !== m) F.qty = {}; F.device = m; msg.hidden = true; sum(); };
    const clear = () => { F.location = ""; pickDev(""); $$("#man [data-v]").forEach(x => x.setAttribute("aria-pressed", false)); };
    /* F.mode: ""=고른 부서의 장소, "all"=다른 부서 장소까지, "man"=직접 선택 */
    const draw = () => {
      $("#man").hidden = F.mode !== "man";
      if (!F.dept) { $("#spots").innerHTML = `<p class="hint">부서를 선택하면 그 부서의 설치장소가 나옵니다.</p>`; return; }
      const others = [...M.depts.map(d => d.name).filter(n => n !== F.dept && spotsOf(n).length)];
      const rest = [...new Set(M.printers.filter(d => !M.depts.some(x => x.name === d.dept)).map(d => d.place))];
      if (F.mode === "all" && !others.includes(F.area) && F.area !== "부서 미지정") F.area = others[0] || "부서 미지정";
      const list = F.mode === "all" ? (F.area === "부서 미지정" ? rest : spotsOf(F.area)) : spotsOf(F.dept);
      const tabs = F.mode === "all" ? `<div class="areas" data-chips="area">${[...others, ...(rest.length ? ["부서 미지정"] : [])].map(n => `<button type="button" aria-pressed="${n === F.area}" data-v="${esc(n)}">${esc(n)}</button>`).join("")}</div>` : "";
      $("#spots").innerHTML = (F.mode === "man" ? "" : tabs + ([...new Set(list.map(dong))].sort().map(g => `<p class="hint dong">${g}</p><div class="spots" data-chips="spot">${list.filter(p => dong(p) === g).map(p => `<button type="button" aria-pressed="${p === F.location}" data-v="${esc(p)}">${esc(room(p))}</button>`).join("")}</div>`).join("") || `<p class="hint">이 부서에 등록된 설치장소가 없습니다.</p>`))
        + `<div class="bar alt">${F.mode ? `<button type="button" data-mode="">${esc(F.dept)} 장소로 돌아가기</button>` : ""}${F.mode !== "all" ? `<button type="button" data-mode="all">다른 부서 장소 보기</button>` : ""}${F.mode !== "man" ? `<button type="button" data-mode="man">목록에 없어요</button>` : ""}</div>`;
      $$("[data-mode]").forEach(b => b.onclick = () => { F.mode = b.dataset.mode; $("#loc").value = ""; clear(); draw(); });
      onChips("area", v => { F.area = v; clear(); draw(); });
      $$(".spots button").forEach(b => b.onclick = () => pickSpot(b.dataset.v));
    };
    const pickSpot = v => {
      const l = M.printers.filter(d => d.place === v).map(d => d.model).sort((a, b) => rank(a) - rank(b));
      F.location = v; pickDev(l.length === 1 && models.includes(l[0]) ? l[0] : ""); draw();
      if (l.length > 1) { ask(`${esc(v)} 프린터를 골라 주세요`, devs(l)); $$("[data-v]", dlg).forEach(b => b.onclick = () => { pickDev(b.dataset.v); dlg.close(); }); }
      else if (!F.device) say(`${named(l[0])}에 맞는 토너가 아직 등록되지 않았습니다. 담당자에게 알려 주세요.`);
    };
    onChips("dept", v => { if (v !== F.dept) { F.dept = v; F.mode = ""; clear(); } draw(); });
    onChips("device", pickDev);
    $("#loc").oninput = e => F.location = e.target.value.trim();
    draw(); sum();
  } else if (F.step === 2) {
    const l = M.toners.filter(t => t.models.split(",").some(x => x.trim() === F.device));
    show("out", `<div class="col"><div class="fld"><span class="lb">${esc(named(F.device))}에 맞는 토너</span>${picker(l, true)}</div>
      <div class="fld"><span class="lb">다 쓴 토너를 돌려받았나요?</span>${chips("ret", ["반납받음", "아직 못 받음"], F.returned === null ? "" : F.returned ? "반납받음" : "아직 못 받음")}</div></div>`, btns("다음"));
    const s = () => $("#sum").textContent = total() ? `모두 ${total()}개` : "";
    onPicker(true, s); s();
    onChips("ret", v => F.returned = v === "반납받음");
  } else {
    show("out", `<div class="col"><div class="sum"><b>${esc(F.dept)}</b>, ${esc(named(F.device))}${F.location ? ", " + esc(F.location) : ""}<br>${esc(listText())}, 다 쓴 토너 ${F.returned ? "반납받음" : "아직 못 받음"}</div>
      <div class="two"><section>${nameField("recv", "수령자")}${pad("person", "수령자")}</section><section>${nameField("issuer", "불출자")}${pad("issuer", "불출자")}</section></div>
      <p class="hint">이름과 서명은 토너 수령 확인에만 쓰며, 이 태블릿과 잠긴 백업 파일에만 보관합니다.</p></div>`, btns("출고 저장"));
    onName("recv", "person"); onName("issuer", "issuer");
    signPad("person"); signPad("issuer");
  }
  $("#bk").onclick = () => F.step === 1 ? home() : (F.step--, outStep());
  $("#nx").onclick = e => {
    if (F.step === 1) { if (!F.dept) return say("수령부서를 선택해 주세요."); if (!F.device) return say(F.location || F.mode === "man" ? "어떤 프린터인지 선택해 주세요." : "프린터가 있는 곳을 선택해 주세요."); }
    if (F.step === 2) { if (!total()) return say("토너 수량을 선택해 주세요."); if (F.returned === null) return say("다 쓴 토너를 돌려받았는지 선택해 주세요."); }
    if (F.step < 3) { F.step++; return outStep(); }
    if (!F.person) return say("수령자 이름을 입력해 주세요.");
    if (!F.sig.person) return say("수령자 서명을 받아 주세요.");
    if (!F.issuer) return say("불출자 이름을 입력해 주세요.");
    if (!F.sig.issuer) return say("불출자 서명을 받아 주세요.");
    send("/api/out", {req_id: F.req_id, dept: F.dept, device: F.device, location: F.location, returned: F.returned, items: items(),
      person: F.person, issuer: F.issuer, sig_person: F.sig.person, sig_issuer: F.sig.issuer}, "출고를 저장했습니다", e.target);
  };
}
const pad = (k, label) => `<div class="pad" id="pad-${k}"><canvas aria-label="${label} 서명란"></canvas><span>여기에 ${label} 서명</span><button type="button" hidden>지우기</button></div>`;
function signPad(k) {
  const box = $("#pad-" + k), cv = $("canvas", box), clr = $("button", box), g = cv.getContext("2d");
  const r = cv.getBoundingClientRect(), s = Math.min(2, 1200 / r.width);
  cv.width = Math.round(r.width * s); cv.height = Math.round(r.height * s);
  const wipe = () => { g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height); g.lineWidth = 3 * s; g.lineCap = g.lineJoin = "round"; g.strokeStyle = "#16242c"; };
  wipe();
  let len = 0, last = null;
  const mark = () => { box.classList.add("on"); clr.hidden = false; };
  if (F.sig[k]) { const im = new Image(); im.onload = () => g.drawImage(im, 0, 0, cv.width, cv.height); im.src = F.sig[k]; len = 999; mark(); }
  const at = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * cv.width / b.width, (e.clientY - b.top) * cv.height / b.height]; };
  cv.onpointerdown = e => { if (last) return; try { cv.setPointerCapture(e.pointerId); } catch {} last = {id: e.pointerId, p: at(e)}; mark(); if (document.activeElement) document.activeElement.blur(); };
  cv.onpointermove = e => { if (!last || e.pointerId !== last.id) return;
    const ev = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const x of ev.length ? ev : [e]) { const p = at(x); g.beginPath(); g.moveTo(...last.p); g.lineTo(...p); g.stroke(); len += Math.hypot(p[0] - last.p[0], p[1] - last.p[1]) / s; last.p = p; } };
  cv.onpointerup = cv.onpointercancel = e => { if (!last || e.pointerId !== last.id) return; last = null; if (len > 40) F.sig[k] = cv.toDataURL("image/png"); };
  clr.onclick = () => { wipe(); len = 0; delete F.sig[k]; box.classList.remove("on"); clr.hidden = true; };
}

/* ---------- 입고 ---------- */
function inForm() {
  $("#title").textContent = "입고";
  let h = "";
  for (const [m, ts] of groups(M.toners)) h += `<div class="fld"><span class="lb">${esc(named(m))}</span>${picker(ts, false)}</div>`;
  show("in", `<div class="col">${h}<div class="two">${nameField("person", "입고자")}<div class="fld"><label for="d">입고일</label><input id="d" type="date" max="${M.today}" value="${F.day}"></div>
    <div class="fld"><label for="sp">거래처</label><input id="sp" maxlength="40" value="${esc(F.supplier)}"></div><div class="fld"><label for="me">메모 (선택)</label><input id="me" maxlength="200" autocomplete="off"></div></div>
    <label class="check"><input type="checkbox" id="ck">거래명세서의 품목, 수량과 실제 물건이 맞는지 확인했습니다</label></div>`,
    `<button id="bk">그만두기</button><span class="sp" id="sum"></span><button class="go" id="nx">입고 저장</button>`);
  onPicker(false, () => $("#sum").textContent = total() ? `모두 ${total()}개` : "");
  onName("person", "person");
  $("#bk").onclick = home;
  $("#nx").onclick = e => {
    if (!total()) return say("입고한 토너 수량을 선택해 주세요.");
    if (!F.person) return say("입고자 이름을 입력해 주세요.");
    if (!$("#d").value) return say("입고일을 입력해 주세요.");
    if (!$("#ck").checked) return say("거래명세서와 수량이 맞는지 확인해 주세요.");
    send("/api/in", {req_id: F.req_id, items: items(), person: F.person, day: $("#d").value, supplier: $("#sp").value, memo: $("#me").value, checked: true}, "입고를 저장했습니다", e.target);
  };
}

/* ---------- 창 ---------- */
function ask(title, inner, ok, fn) {
  dlg.innerHTML = `<form><h2>${title}</h2>${inner}<div class="row"><button type="button" id="no">닫기</button>${ok ? `<button class="go">${ok}</button>` : ""}</div></form>`;
  $("#no").onclick = () => dlg.close();
  $("form", dlg).onsubmit = e => { e.preventDefault(); if (fn) tryDo(async () => { await fn(); dlg.close(); }, e.submitter); };
  dlg.showModal();
}

/* ---------- 관리자 ---------- */
$("#adm").onclick = () => ask("관리자 확인", `<input type="password" id="ap" autocomplete="off" aria-label="관리자 비밀번호" required>`, "확인", async () => {
  await api("/api/login", {role: "admin", pin: $("#ap").value}); tab = "기록"; month = M.today.slice(0, 7); setTimeout(admin);
});
let tab = "기록", month = "", A = null;
async function leave() { try { await api("/api/logout", {}); } catch {} home(); }
async function admin() {
  await tryDo(async () => {
    A = await api("/api/admin/master");
    $("#title").textContent = "관리자";
    show("admin", `<div class="tabs chips" data-chips="tab">${["기록", "재고 맞추기", "토너 품목", "설치 프린터", "부서·담당자", "엑셀 연동", "백업·설정"].map(t => `<button aria-pressed="${t === tab}" data-v="${t}">${t}</button>`).join("")}</div><div id="body"></div>`,
      `<button id="bk">관리자 끝내기</button><span class="sp">10분 동안 쓰지 않으면 자동으로 끝납니다.</span>`);
    $("#bk").onclick = leave;
    onChips("tab", v => { tab = v; admin(); });
    await ({"기록": aDocs, "재고 맞추기": aStock, "토너 품목": aToner, "설치 프린터": aPrinter, "부서·담당자": aNames, "엑셀 연동": aExcel, "백업·설정": aSet})[tab]();
  });
}
const reload = async (path, body, t) => { await api(path, body); await admin(); say(t, true); };
async function aDocs() {
  const d = await api("/api/admin/docs?month=" + month);
  const body = $("#body");
  body.innerHTML = `<div class="bar"><input type="month" id="mo" value="${month}" aria-label="조회할 월">
    <button id="x1">출고대장 엑셀</button><button id="x2">재고·입출고 내역 엑셀</button><span class="hint">다운로드 폴더에 저장됩니다. 이름과 서명이 들어 있습니다.</span></div>
    <div class="wrap"><table><thead><tr><th>토너</th><th class="n">월초</th><th class="n">입고</th><th class="n">출고</th><th class="n">조정</th><th class="n">월말</th></tr></thead><tbody>
    ${d.summary.map(s => `<tr><td>${esc(s.code)} (${s.color})</td><td class="n">${s.opening}</td><td class="n">${s.qin}</td><td class="n">${s.qout}</td><td class="n">${s.adj}</td><td class="n"><b>${s.closing}</b></td></tr>`).join("")}</tbody></table></div>
    <div class="wrap"><table><thead><tr><th>일자</th><th>구분</th><th>토너</th><th>내용</th><th>이름</th><th></th></tr></thead><tbody>
    ${d.docs.map(x => `<tr class="${x.canceled_at ? "x" : ""}"><td class="num">${x.day.slice(5).replace("-", "/")}</td><td>${KIND[x.kind]}</td><td>${x.lines.map(l => `${esc(l.code)} ${x.kind === "ADJ" ? (l.qty > 0 ? "+" : "") + l.qty : Math.abs(l.qty)}개`).join("<br>")}</td>
      <td>${x.kind === "OUT" ? [x.dept, x.device, x.location].filter(Boolean).map(esc).join("<br>") + (x.returned ? "" : '<br><span class="tag">다 쓴 토너 미반납</span>') : [x.supplier, x.memo].filter(Boolean).map(esc).join("<br>")}</td>
      <td>${x.kind === "OUT" ? `수령 ${esc(x.person)}<br>불출 ${esc(x.issuer)}` : esc(x.person)}</td>
      <td class="keep">${x.kind === "OUT" ? `<button data-sig="${x.id}">서명 보기</button> ` : ""}${x.canceled_at ? `취소됨: ${esc(x.cancel_reason)}` : `<button data-cancel="${x.id}">기록 취소</button>`}</td></tr>`).join("") || `<tr><td colspan="6">이 달의 기록이 없습니다.</td></tr>`}</tbody></table></div>`;
  $("#mo").onchange = e => { if (e.target.value) { month = e.target.value; tryDo(aDocs); } };
  { $("#x1").onclick = e => save("ledger", "토너_출고대장", e.target); $("#x2").onclick = e => save("stock", "토너_재고_입출고내역", e.target); }
  $$("[data-sig]").forEach(b => b.onclick = () => tryDo(async () => { const s = await api("/api/admin/sig?id=" + b.dataset.sig); ask("서명", `<div><b>수령자</b><img alt="수령자 서명" src="${esc(s.person)}"></div><div><b>불출자</b><img alt="불출자 서명" src="${esc(s.issuer)}"></div>`); }));
  $$("[data-cancel]").forEach(b => b.onclick = () => ask("기록 취소", `<p>재고는 이 기록 전으로 돌아가고, 취소한 내역은 목록에 남습니다.</p><input id="rs" maxlength="100" placeholder="예: 수량 잘못 입력" aria-label="취소 사유" required>`, "기록 취소", () => reload("/api/admin/cancel", {id: +b.dataset.cancel, reason: $("#rs").value}, "기록을 취소했습니다.")));
}
async function save(kind, name, btn, tail = month) {
  await tryDo(async () => {
    const f = new File([await api(`/api/admin/${kind}.xlsx?month=${month}`)], `${name}_${tail}.xlsx`, {type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
    download(f, f.name);
    say("엑셀을 저장했습니다. 메일로 보내려면 태블릿의 [내 파일] > [다운로드]에서 공유해 주세요.", true);
  }, btn);
}
function aStock() {
  $("#body").innerHTML = `<p style="margin-bottom:14px">창고에서 직접 센 수량을 입력하면 차이만큼 조정 기록이 남습니다. 처음 쓰실 때도 여기서 현재 수량을 넣어 주세요.</p><div class="wrap"><table><thead><tr><th>토너</th><th>사용 프린터</th><th class="n">현재 재고</th><th></th></tr></thead><tbody>
    ${A.toners.filter(t => t.active).map(t => `<tr><td>${esc(t.code)} (${t.color})</td><td>${esc(t.models)}</td><td class="n"><b>${t.stock}</b></td><td><button data-a="${t.id}">수량 맞추기</button></td></tr>`).join("")}</tbody></table></div>`;
  $$("[data-a]").forEach(b => b.onclick = () => { const t = A.toners.find(x => x.id == b.dataset.a);
    ask(esc(t.code), `<p>현재 재고는 ${t.stock}개입니다.</p><div class="fld"><label for="ac">실제 수량</label><input id="ac" type="number" min="0" max="9999" inputmode="numeric" required></div><div class="fld"><label for="rs">사유</label><input id="rs" maxlength="100" value="재고 실사" required></div>`, "저장",
      () => reload("/api/admin/adjust", {toner_id: t.id, actual: +$("#ac").value, reason: $("#rs").value}, "재고를 맞췄습니다.")); });
}
function aToner() {
  $("#body").innerHTML = `<div class="bar"><button class="go" id="new">토너 추가</button></div><div class="wrap"><table><thead><tr><th>토너</th><th>색상</th><th>사용 프린터</th><th class="n">부족 기준</th><th></th></tr></thead><tbody>
    ${A.toners.map(t => `<tr><td>${esc(t.code)}${t.active ? "" : ' <span class="tag">숨김</span>'}</td><td>${t.color}</td><td>${esc(t.models)}</td><td class="n">${t.min_qty}개 이하</td><td><button data-e="${t.id}">수정</button></td></tr>`).join("")}</tbody></table></div>`;
  const edit = t => ask(t.id ? "토너 수정" : "토너 추가", `<div class="fld"><label for="c1">토너명</label><input id="c1" maxlength="40" value="${esc(t.code)}" required></div>
    <div class="fld"><label for="c2">색상</label><select id="c2">${["검정", "파랑", "빨강", "노랑"].map(c => `<option ${c === t.color ? "selected" : ""}>${c}</option>`).join("")}</select></div>
    <div class="fld"><label for="c3">사용 프린터</label><input id="c3" maxlength="120" value="${esc(t.models)}" required><p class="hint">여러 대면 쉼표로 나눠 적어 주세요.</p></div>
    <div class="fld"><label for="c4">부족으로 표시할 수량</label><input id="c4" type="number" min="0" max="999" value="${t.min_qty}" required></div>
    <label class="check"><input type="checkbox" id="c5" ${t.active ? "checked" : ""}>태블릿에 표시</label>`, "저장",
    () => reload("/api/admin/toner", {id: t.id, code: $("#c1").value, color: $("#c2").value, models: $("#c3").value, min_qty: +$("#c4").value, active: $("#c5").checked}, "저장했습니다."));
  $("#new").onclick = () => edit({code: "", color: "검정", models: "", min_qty: 1, active: 1});
  $$("[data-e]").forEach(b => b.onclick = () => edit(A.toners.find(x => x.id == b.dataset.e)));
}
function aPrinter() {
  const models = [...new Set([...modelsOf(A.toners), ...A.printers.map(d => d.model)])];
  const fits = m => A.toners.filter(t => t.active && modelsOf([t]).includes(m)).map(t => t.code);
  const count = m => A.printers.filter(d => d.active && d.model === m).reduce((a, d) => a + d.qty, 0);
  $("#body").innerHTML = `<h2>프린터 종류</h2><p class="hint" style="margin-bottom:12px">출고할 때 모델명과 함께 보입니다. 맞는 토너는 [토너 품목]의 '사용 프린터'에 모델명을 적어 연결합니다.</p>
    <div class="wrap"><table><thead><tr><th>모델명</th><th>종류</th><th class="n">대수</th><th>맞는 토너</th></tr></thead><tbody>${models.map(m => `<tr><td>${esc(m)}</td><td><select data-m="${esc(m)}" aria-label="${esc(m)} 종류">${A.kinds[m] ? "" : "<option value=''>선택해 주세요</option>"}${KINDS.map(k => `<option ${k === A.kinds[m] ? "selected" : ""}>${k}</option>`).join("")}</select></td><td class="n">${count(m)}대</td><td>${fits(m).map(esc).join(", ") || '<span class="tag">미등록</span>'}</td></tr>`).join("")}</tbody></table></div>
    <h2>설치장소</h2><p class="hint" style="margin-bottom:12px">출고할 때 담당 부서를 누르면 그 부서의 장소만 나옵니다. 바코드 프린터는 리본을 쓰므로 넣지 않았습니다.</p><div class="bar"><button class="go" id="new">프린터 추가</button></div>
    <div class="wrap"><table><thead><tr><th>장소</th><th>담당 부서</th><th>프린터</th><th class="n">대수</th><th></th></tr></thead><tbody>${[...A.printers].sort((a, b) => a.place.localeCompare(b.place, "ko", {numeric: true})).map(d => `<tr><td>${esc(d.place)}${d.active ? "" : ' <span class="tag">숨김</span>'}</td><td>${esc(d.dept) || '<span class="tag">미지정</span>'}</td><td>${esc(A.kinds[d.model] || "")} ${esc(d.model)}</td><td class="n">${d.qty}대</td><td class="n"><button data-e="${d.id}">수정</button></td></tr>`).join("")}</tbody></table></div>`;
  $$("[data-m]").forEach(s => s.onchange = () => tryDo(async () => { await api("/api/admin/kind", {model: s.dataset.m, kind: s.value}); say("저장했습니다.", true); }));
  const edit = d => ask(d.id ? "프린터 수정" : "프린터 추가", `<div class="fld"><label for="c1">설치장소</label><input id="c1" maxlength="40" placeholder="예: 2층 사무실" value="${esc(d.place)}" required></div>
    <div class="fld"><label for="c4">담당 부서</label><select id="c4"><option value="">미지정</option>${A.depts.map(x => `<option ${x.name === d.dept ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></div>
    <div class="fld"><label for="c2">모델명</label><input id="c2" maxlength="40" list="ml" autocomplete="off" value="${esc(d.model)}" required><datalist id="ml">${models.map(m => `<option value="${esc(m)}">`).join("")}</datalist></div>
    <div class="fld"><label for="c3">대수</label><input id="c3" type="number" min="1" max="99" value="${d.qty}" required></div>
    <label class="check"><input type="checkbox" id="c5" ${d.active ? "checked" : ""}>태블릿에 표시</label>`, "저장",
    () => reload("/api/admin/device", {...(d.id ? {id: d.id} : {}), place: $("#c1").value, dept: $("#c4").value, model: $("#c2").value.trim(), qty: +$("#c3").value, active: $("#c5").checked}, "저장했습니다."));
  $("#new").onclick = () => edit({place: "", dept: "", model: "", qty: 1, active: 1});
  $$("[data-e]").forEach(b => b.onclick = () => edit(A.printers.find(x => x.id == b.dataset.e)));
}
function aNames() {
  const box = (key, title, hint, list) => `<section><h2>${title}</h2><p class="hint">${hint}</p><form class="bar" data-f="${key}" style="margin-top:12px"><input maxlength="${key === "staff" ? 20 : 30}" autocomplete="off" aria-label="${title} 추가" required><button class="go">추가</button></form>
    <div class="wrap"><table><tbody>${list.map(r => `<tr><td>${esc(r.name)}${r.active ? "" : ' <span class="tag">숨김</span>'}</td><td class="n"><button data-k="${key}" data-n="${esc(r.name)}" data-on="${r.active}">${r.active ? "숨기기" : "다시 표시"}</button></td></tr>`).join("") || "<tr><td>아직 없습니다.</td></tr>"}</tbody></table></div></section>`;
  $("#body").innerHTML = `<div class="two">${box("dept", "수령부서", "출고할 때 고르는 부서입니다.", A.depts)}${box("staff", "입고·불출 담당자", "등록하면 태블릿에서 이름을 눌러 고를 수 있습니다.", A.staff)}</div>`;
  $$("[data-f]").forEach(f => f.onsubmit = e => { e.preventDefault(); tryDo(() => reload("/api/admin/" + f.dataset.f, {name: $("input", f).value, active: true}, "추가했습니다."), e.submitter); });
  $$("[data-k]").forEach(b => b.onclick = () => tryDo(() => reload("/api/admin/" + b.dataset.k, {name: b.dataset.n, active: b.dataset.on !== "1"}, "바꿨습니다."), b));
}
function aExcel() {
  $("#body").innerHTML = `<div class="col" style="margin:0"><section class="sum"><h2>1. 엑셀로 보내기</h2><p>품목, 재고, 부서, 담당자와 전체 입출고 내역을 한 파일로 받습니다.</p><button class="go" id="lx" style="margin-top:12px">연동 엑셀 받기</button></section>
    <section class="sum"><h2>2. 엑셀에서 불러오기</h2><p>받은 파일에서 품목, 실제 수량, 입고 내역을 고친 뒤 선택하세요. 바뀔 내용을 먼저 보여 드립니다. 출고는 서명이 필요해 태블릿에서만 등록합니다.</p>
    <input type="file" id="lf" accept=".xlsx" aria-label="불러올 엑셀 파일" style="margin-top:12px;padding-top:10px"><div id="lp"></div></section></div>`;
  $("#lx").onclick = e => save("link", "토너_연동", e.target, M.today);
  $("#lf").onchange = e => { const f = e.target.files[0], box = $("#lp"); box.innerHTML = ""; if (!f) return;
    tryDo(async () => {
      if (f.size > 3500000) throw new Error("엑셀 파일이 너무 큽니다.");
      const file = new Uint8Array(await f.arrayBuffer());
      const d = await api("/api/admin/import", {file});
      const list = a => `<ul style="margin:8px 0;padding-left:22px;max-height:320px;overflow:auto">${a.map(x => `<li>${esc(x)}</li>`).join("")}</ul>`;
      const skip = d.skipped ? `<p class="hint">이미 불러온 입고 ${d.skipped}건은 건너뜁니다.</p>` : "";
      box.style.marginTop = "18px";
      if (d.errors.length) box.innerHTML = `<h3>고쳐야 할 곳이 ${d.errors.length}건 있습니다</h3>${list(d.errors)}<p>엑셀에서 고쳐 저장한 뒤 다시 선택해 주세요. 아직 아무것도 반영하지 않았습니다.</p>`;
      else if (!d.changes.length) box.innerHTML = `<p>앱과 다른 내용이 없습니다.</p>${skip}`;
      else { box.innerHTML = `<h3>바뀔 내용 ${d.changes.length}건</h3>${list(d.changes)}${skip}<button class="go" id="la">이대로 반영</button>`;
        $("#la").onclick = b => tryDo(() => reload("/api/admin/import", {file, key: d.key}, "엑셀 내용을 반영했습니다."), b.target); }
    }).finally(() => e.target.value = ""); };
}
async function aSet() {
  const b = A.backup, safe = await keep(), when = v => v ? v.replace("T", " ").slice(0, 16) : "아직 없음";
  $("#body").innerHTML = `<div class="col" style="margin:0"><section class="sum"><h2>백업</h2><p>바뀐 기록이 있으면 하루의 첫 저장 때와 오후 5시 이후에 잠긴 백업 파일을 다운로드 폴더에 남깁니다. 태블릿이 고장 나거나 없어질 때를 대비해 매주 밖으로도 보내 주세요.</p>
    <p style="margin:10px 0">마지막 자동 저장: <b>${when(b.lastSave)}</b>${b.dirty ? " (그 뒤 바뀐 기록 있음)" : ""}<br>마지막으로 밖으로 보낸 날: <b>${when(b.lastShare)}</b></p>
    ${safe ? "" : `<p class="warn">브라우저가 저장 공간 보호를 아직 허용하지 않았습니다. 크롬 메뉴에서 [홈 화면에 추가]로 설치한 뒤 다시 확인해 주세요.</p>`}
    <div class="bar" style="margin:12px 0 0"><button class="go" id="b1">백업 보내기</button><button id="b2">지금 백업 저장</button><button id="b3">백업에서 복원</button></div></section>
    <section class="sum"><h2>기본 정보</h2><form id="inf"><div class="two" style="margin:12px 0"><div class="fld"><label for="i1">출고대장에 쓸 기관·부서</label><input id="i1" maxlength="40" value="${esc(A.foot)}" placeholder="예: ○○의원 관리팀"></div><div class="fld"><label for="i2">기본 거래처</label><input id="i2" maxlength="40" value="${esc(A.supplier)}"></div></div><button>저장</button></form></section>
    <section class="sum"><h2>비밀번호</h2><div class="bar" style="margin:12px 0 0"><button data-pin="admin">관리자 비밀번호 변경</button><button data-pin="backup">백업 비밀번호 변경</button></div><p class="hint" style="margin-top:8px">백업 비밀번호를 바꿔도 예전 백업 파일은 예전 비밀번호로 엽니다.</p></section></div>`;
  $("#b1").onclick = () => sendBackup(admin);
  $("#b2").onclick = e => tryDo(async () => { await saveBackup(); await admin(); say("다운로드 폴더에 저장했습니다.", true); }, e.target);
  $("#b3").onclick = () => restore(home);
  $("#inf").onsubmit = e => { e.preventDefault(); tryDo(() => reload("/api/admin/info", {foot: $("#i1").value, supplier: $("#i2").value}, "저장했습니다."), e.submitter); };
  $$("[data-pin]").forEach(x => x.onclick = () => { const bk = x.dataset.pin === "backup", n = bk ? 10 : 6;
    ask(x.textContent, `<div class="fld"><label for="n1">새 비밀번호</label><input id="n1" type="password" autocomplete="new-password" minlength="${n}" required><p class="hint">${n}자리 이상</p></div><div class="fld"><label for="n2">한 번 더 입력</label><input id="n2" type="password" autocomplete="new-password" required></div>`, "바꾸기", async () => {
      if ($("#n1").value !== $("#n2").value) throw new Error("두 번 입력한 비밀번호가 다릅니다.");
      await reload("/api/admin/pin", {which: x.dataset.pin, pin: $("#n1").value}, "비밀번호를 바꿨습니다."); }); });
}

/* ---------- 자동 복귀: 이름과 서명이 화면에 남지 않게 한다 ---------- */
["pointerdown", "pointermove", "keydown", "input"].forEach(t => addEventListener(t, () => idle = 0, {passive: true}));
setInterval(() => {
  idle += 5;
  if (view === "home" && !dlg.open && idle % 60 === 0) home().then(autoBackup);
  if (view === "home" && dlg.open && idle >= 60) home();
  if ((view === "in" || view === "out") && idle >= 180) home();
  if (view === "hist" && idle >= 180) home();
  if (view === "admin" && idle >= 600) leave();
}, 5000);
$("#full").onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => say("이 기기에서는 전체 화면을 쓸 수 없습니다."));
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
start();
