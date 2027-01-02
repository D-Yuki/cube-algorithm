// 本番アプリ（app/）のUI回帰検証。ヘッドレス Edge/Chrome（CDP）で共通レイアウト・画面遷移（STEP 4-1）と
// ホーム画面・グループ一覧（STEP 4-2）を確認する。追加の依存関係は不要（Node標準の WebSocket / fetch を使用）。
// 前提: 開発サーバーが起動済み（npm run dev → http://127.0.0.1:5174/）。
// 使い方（app で実行）: node scripts/check-ui.mjs [URL]
// ブラウザの場所は環境変数 BROWSER_PATH で指定できる（未指定時は Edge / Chrome の一般的な場所を探す）。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { seedEnvelopeText, seedData, SEED_STORAGE_KEY } from "./test-data.mjs";
import { SCHEMA_VERSION, toEnvelope } from "../src/data/schema.js";
import { createDefaultThumbnailSettings } from "../src/core/thumbnail.js";
import {
  deleteAtSelection,
  findEditableMove,
  insertNewlineAtSelection,
  insertSymbolAtSelection,
  toggleModifierAtSelection,
} from "../src/core/command-edit.js";
import { performance } from "node:perf_hooks";

const step45Only = process.argv.includes("--step45-only");
const step46Through47Only = process.argv.includes("--step46-47-only");
const step49OnwardOnly = process.argv.includes("--step49-onward-only");
const base = process.argv.slice(2).find((argument) => !argument.startsWith("--")) ?? "http://127.0.0.1:5174/";
try {
  const response = await fetch(base, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
} catch (error) {
  console.error(`開発サーバーに接続できません: ${base} (${error.message})`);
  process.exit(1);
}

function findBrowser() {
  const pf = process.env["ProgramFiles"];
  const pf86 = process.env["ProgramFiles(x86)"];
  const local = process.env["LOCALAPPDATA"];
  const candidates = [
    process.env.BROWSER_PATH,
    pf86 && join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    pf && join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    pf && join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    pf86 && join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    local && join(local, "Google", "Chrome", "Application", "chrome.exe"),
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("ブラウザが見つかりません。BROWSER_PATH を指定してください。");
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitForSocketOpen = (socket, label) => new Promise((resolve, reject) => {
  const finish = (error) => {
    clearTimeout(timer);
    socket.removeEventListener("open", onOpen);
    socket.removeEventListener("error", onError);
    socket.removeEventListener("close", onClose);
    if (error) reject(error);
    else resolve();
  };
  const onOpen = () => finish();
  const onError = () => finish(new Error(`${label} WebSocket接続に失敗しました`));
  const onClose = () => finish(new Error(`${label} WebSocketが接続前に閉じました`));
  const timer = setTimeout(() => finish(new Error(`${label} WebSocket接続タイムアウト`)), 15000);
  if (socket.readyState === WebSocket.OPEN) {
    finish();
    return;
  }
  socket.addEventListener("open", onOpen, { once: true });
  socket.addEventListener("error", onError, { once: true });
  socket.addEventListener("close", onClose, { once: true });
});
const profile = mkdtempSync(join(tmpdir(), "cdp-app-"));
let port = 0;
let browser1Port = 0;
let browser2Port = 0;
const browser = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });

const traceEnabled = process.env.CHECK_UI_TRACE === "1";
if (traceEnabled) console.error("[TRACE] CHECK_UI_TRACE enabled");
let fails = 0;
let browser2 = null;
let total = 0;
let mainRunnerError = null;
let lastCheckName = "(検証開始前)";
const check = (name, ok, extra = "") => {
  total++;
  lastCheckName = name;
  if (!ok) fails++;
  console.log(`${ok ? "OK" : "NG"} ${name}${ok || !extra ? "" : ` | ${extra}`}`);
};

async function waitForBrowserPort(child, userDataDir) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`検証ブラウザーが起動前に終了しました (${child.exitCode})`);
    try {
      const activePort = Number(readFileSync(join(userDataDir, "DevToolsActivePort"), "utf8").split(/\r?\n/, 1)[0]);
      if (Number.isInteger(activePort) && activePort > 0 && (await fetch(`http://127.0.0.1:${activePort}/json/version`)).ok) return activePort;
    } catch {
      // 起動待ち
    }
    await sleep(100);
  }
  throw new Error("検証ブラウザーの専用DevToolsポートが起動しませんでした");
}

async function closeBrowserProcess(child, debugPort, label) {
  if (!child || child.exitCode !== null) return true;
  const exited = new Promise((resolve) => child.once("exit", () => resolve(true)));
  let control;
  try {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error(`${label}のDevTools応答がありません`);
    const version = await response.json();
    control = new WebSocket(version.webSocketDebuggerUrl);
    await waitForSocketOpen(control, `${label}終了用`);
    control.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    if (await Promise.race([exited, sleep(5000).then(() => false)])) return true;
  } catch {
    // Fall back to terminating the test-owned browser process.
  } finally {
    control?.close();
  }
  if (child.exitCode === null) child.kill();
  return Promise.race([exited, sleep(5000).then(() => false)]);
}

try {
  port = await waitForBrowserPort(browser, profile);
  browser1Port = port;
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await waitForSocketOpen(ws, "検証ブラウザー");
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener("close", () => {
    if (traceEnabled) console.error(`[TRACE] CDP WebSocket closed; lastCheck=${lastCheckName}`);
  });
  ws.addEventListener("error", () => {
    if (traceEnabled) console.error(`[TRACE] CDP WebSocket error; lastCheck=${lastCheckName}`);
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) {
      logs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
      if (traceEnabled) console.error(`[TRACE] Page ${m.params.type}; lastCheck=${lastCheckName}: ${logs.at(-1)}`);
    } else if (m.method === "Runtime.exceptionThrown") {
      logs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (traceEnabled) console.error(`[TRACE] Page exception; lastCheck=${lastCheckName}: ${logs.at(-1)}`);
    } else if (traceEnabled && (m.method === "Page.javascriptDialogOpening" || m.method === "Page.javascriptDialogClosed")) {
      console.error(`[TRACE] ${m.method}; lastCheck=${lastCheckName} ${JSON.stringify(m.params)}`);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      const request = method === "Runtime.evaluate"
        ? String(params.expression ?? "").replace(/\s+/g, " ").slice(0, 180)
        : JSON.stringify(params).slice(0, 180);
      const traceThis = traceEnabled && lastCheckName === "4-6 初期状態の破棄では手順の下書き全体は破棄されず、フォームは未変更扱い";
      const startedAt = performance.now();
      if (traceThis) console.error(`[TRACE] CDP start id=${i} method=${method} request=${request}`);
      const watchdog = traceEnabled
        ? setTimeout(() => console.error(`[TRACE] CDP pending id=${i} method=${method} request=${request} lastCheck=${lastCheckName} readyState=${ws.readyState} pending=${pending.size}`), 10000)
        : null;
      const timer = setTimeout(() => {
        pending.delete(i);
        if (watchdog) clearTimeout(watchdog);
        if (traceThis) console.error(`[TRACE] CDP timeout id=${i} method=${method} request=${request} elapsed=${Math.round(performance.now() - startedAt)}ms`);
        reject(new Error(`CDP応答タイムアウト: ${method}`));
      }, 120000);
      pending.set(i, (message) => {
        clearTimeout(timer);
        if (watchdog) clearTimeout(watchdog);
        if (traceThis) console.error(`[TRACE] CDP response id=${i} elapsed=${Math.round(performance.now() - startedAt)}ms error=${JSON.stringify(message.error ?? null)}`);
        resolve(message);
      });
      try {
        ws.send(JSON.stringify({ id: i, method, params }));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(i);
        reject(error);
      }
    });
  const ev = async (x) => {
    const response = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true });
    if (response.result.exceptionDetails) {
      throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text);
    }
    const result = response.result.result;
    return result.subtype === "null" ? null : result.value;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  // cubing の shadow root は closed のため、3D の canvas を調べられるよう attachShadow を記録する(検証専用)。
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(()=>{window.__roots=[];const o=Element.prototype.attachShadow;Element.prototype.attachShadow=function(i){const r=o.call(this,i);window.__roots.push(r);return r}${traceEnabled ? `;window.__checkUiTrace={pageErrors:[],unhandledRejections:[],focus:null,selection:null,composition:false};window.addEventListener('error',e=>window.__checkUiTrace.pageErrors.push(String(e.message||e.error||'error')));window.addEventListener('unhandledrejection',e=>window.__checkUiTrace.unhandledRejections.push(String(e.reason)));document.addEventListener('focusin',e=>{if(e.target instanceof HTMLTextAreaElement)window.__checkUiTrace.focus={active:true,value:e.target.value,selectionStart:e.target.selectionStart,selectionEnd:e.target.selectionEnd}});document.addEventListener('focusout',e=>{if(e.target instanceof HTMLTextAreaElement)window.__checkUiTrace.focus={active:false,value:e.target.value,selectionStart:e.target.selectionStart,selectionEnd:e.target.selectionEnd}});document.addEventListener('selectionchange',()=>{const e=document.activeElement;if(e instanceof HTMLTextAreaElement)window.__checkUiTrace.selection={value:e.value,selectionStart:e.selectionStart,selectionEnd:e.selectionEnd}});document.addEventListener('compositionstart',()=>window.__checkUiTrace.composition=true,true);document.addEventListener('compositionend',()=>window.__checkUiTrace.composition=false,true);` : ""}})()` });
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });

  const q = (sel) => JSON.stringify(sel);
  const state = () =>
    ev(`JSON.stringify({hash:location.hash,title:document.querySelector('[data-role=title]').textContent,backHidden:document.querySelector('[data-role=back]').hidden,settingsHidden:document.querySelector('[data-role=settings]').hidden,sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})`).then(JSON.parse);
  const hashNow = async () => (await state()).hash;
  const click = (sel) => ev(`(()=>{const e=document.querySelector(${q(sel)});if(!e)return false;e.click();return true})()`);
  const clickIn = (rowSel, sel) => ev(`(()=>{const e=document.querySelector(${q(rowSel)})?.querySelector(${q(sel)});if(!e)return false;e.click();return true})()`);
  const text = (sel) => ev(`document.querySelector(${q(sel)})?.textContent ?? null`);
  const val = (sel) => ev(`document.querySelector(${q(sel)})?.value ?? null`);
  const shown = (sel) => ev(`(()=>{const e=document.querySelector(${q(sel)});return !!e&&!e.hidden&&e.textContent.length>0})()`);
  const checkState = () => ev(`document.querySelector('[data-role=check]').dataset.state`);
  const checkText = () => text("[data-role=check]");
  const exists = (sel) => ev(`!!document.querySelector(${q(sel)})`);
  const setValue = (sel, v) =>
    ev(`(()=>{const e=document.querySelector(${q(sel)});const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(e,${JSON.stringify(v)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  const submit = () => ev(`(()=>{const f=document.querySelector('form.inline-form');f.requestSubmit();return true})()`);
  const names = () => ev(`JSON.stringify([...document.querySelectorAll('.group-row .group-name')].map(e=>e.textContent))`).then(JSON.parse);
  const rowId = (name) => ev(`[...document.querySelectorAll('.group-row')].find(r=>r.querySelector('.group-name').textContent===${JSON.stringify(name)})?.dataset.id ?? null`);
  // 検証用データの注入: 新しいドキュメントの読み込み前に、検証用ブラウザプロファイルのlocalStorageへテストデータを書く。
  // mode: "seed"=テストデータ(旧仮データ) / "empty"=保存データなし(初回起動) / "off"=何もしない(再読み込み後の永続保存を確認する)。
  // 本番アプリのコードにはテストデータを含めない。
  const origin = new URL(base).origin;
  let seedScriptId = null;
  let seedSig = "";
  let seedMode = "seed";
  const setSeedMode = async (mode, listMode = "detail") => {
    const sig = `${mode}:${listMode}`;
    if (sig === seedSig) return;
    if (seedScriptId) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seedScriptId });
    const body = mode === "seed" ? `localStorage.setItem(K, ${JSON.stringify(seedEnvelopeText({ listMode }))})` : mode === "empty" ? "localStorage.removeItem(K)" : "";
    seedScriptId = body
      ? (await send("Page.addScriptToEvaluateOnNewDocument", { source: `(()=>{try{if(location.origin!==${JSON.stringify(origin)})return;const K=${JSON.stringify(SEED_STORAGE_KEY)};${body}}catch(e){}})()` })).result.identifier
      : null;
    seedSig = sig;
  };
  // STEP 4-9: 既存の検証は詳細表示(従来の一覧)を前提とするため、テストデータの表示モードを詳細にする。4-9の検証ではfalseにして既定(簡易表示)を確認する。
  let detailForExisting = true;
  const useDetail = async (v) => {
    detailForExisting = v;
    await setSeedMode(seedMode, v ? "detail" : "compact");
  };
  const fresh = async () => {
    await setSeedMode(seedMode, detailForExisting ? "detail" : "compact");
    await send("Page.navigate", { url: "about:blank" });
    await sleep(100);
    await send("Page.navigate", { url: base });
    await sleep(700);
  };
  // localStorageを使うのは本番の保存キー1つだけ(旧: localStorage未使用の検証の置き換え)
  const lsOnlyProd = async () => JSON.stringify(JSON.parse(await ev("JSON.stringify(Object.keys(localStorage))"))) === JSON.stringify([SEED_STORAGE_KEY]);
  const persisted = async () => {
    const raw = await ev(`localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})`);
    return raw === null || raw === undefined ? null : JSON.parse(raw);
  };
  const noOverflow = async () => {
    const s = await state();
    return s.sw <= s.cw;
  };
  const wait = () => sleep(120);
  const waitForState = async (hash, title, timeout = 3000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const current = await state();
      if (current.hash === hash && current.title === title) return true;
      await sleep(50);
    }
    return false;
  };
  const waitForVisible = async (sel, timeout = 3000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await visible(sel)) return true;
      await sleep(50);
    }
    return false;
  };
  const waitUntil = async (probe, predicate, label, timeout = 25000) => {
    const deadline = Date.now() + timeout;
    let value;
    while (Date.now() < deadline) {
      value = await probe();
      if (predicate(value)) return value;
      await sleep(50);
    }
    throw new Error(`待機タイムアウト: ${label} (${JSON.stringify(value)})`);
  };

  let s = null;
  let all = null;
  const algos = () =>
    ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>({id:r.dataset.id,name:r.querySelector('[data-role=algo-name]').textContent,command:r.querySelector('[data-role=algo-command]')?.textContent??null,moves:r.querySelector('[data-role=algo-moves]')?.textContent??null,status:r.querySelector('[data-role=status]').textContent,group:r.querySelector('[data-role=algo-group]')?.textContent??null})))`).then(JSON.parse);
  const go = async (hash) => {
    await ev(`location.hash=${JSON.stringify(hash)}; true`);
    await wait();
  };
  const rowSel = (id) => `.algo-row[data-id=${id}]`;
  const ids = async () => JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>r.dataset.id))`));
  const key = (k) => click(`[data-key=${JSON.stringify(k)}]`);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const backHref = () => ev(`document.querySelector('[data-role=back]').getAttribute('href')`);
  const setField = (sel, v) =>
    ev(`(()=>{const e=document.querySelector(${q(sel)});if(e.tagName==='SELECT'){e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('change',{bubbles:true}))}else{const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(v)});if(e.tagName==='TEXTAREA')e.setSelectionRange(e.value.length,e.value.length);e.dispatchEvent(new Event('input',{bubbles:true}))}return true})()`);
  const visible = (sel) => ev(`(()=>{const e=document.querySelector(${q(sel)});return !!e&&!e.hidden})()`);
  const sm = (fn) => ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>/\\/src\\/data\\/store\\.js(\\?|$)/.test(n))??'/src/data/store.js').then(m=>JSON.stringify((${fn})(m)))`).then(JSON.parse);
  const open = async (hash) => {
    await fresh();
    await go(hash);
  };
  const inOrder = (sels) =>
    ev(`(()=>{const tops=${JSON.stringify(sels)}.map(s=>document.querySelector(s)?.getBoundingClientRect().top);return tops.every(t=>t!==undefined)&&tops.every((t,i)=>i===0||t>=tops[i-1])})()`);

  testSuites: {
  if (!step45Only && !step46Through47Only && !step49OnwardOnly) {
  // ===== STEP 4-1 回帰: 共通レイアウト・画面遷移 =====
  await fresh();
  s = await state();
  check("4-1 初期表示=ホーム、戻る非表示、設定表示", s.title === "ホーム" && s.backHidden && !s.settingsHidden, JSON.stringify(s));
  check("4-1 ヘッダーのアプリ名", (await text(".app-name")) === "Cube アルゴリズム");

  const direct = [
    ["グループが見つかりません", "#/group/sample"], // 4-3: 存在しないグループIDは案内表示（旧: 仮画面タイトル）
    ["全手順", "#/all"], // 4-3: タイトルを仕様どおり「全手順」に変更
    ["手順の新規登録", "#/new"],
    ["手順の編集", "#/edit/sample"],
    ["手順が見つかりません", "#/play/sample"], // 4-5: 存在しない手順IDは案内表示（旧: 仮画面タイトル「3D再生」）
    ["初期状態設定", "#/initial/sample"],
    ["設定", "#/settings"],
  ];
  for (const [title, hash] of direct) {
    await fresh();
    await ev(`location.hash=${JSON.stringify(hash)}; true`);
    await wait();
    s = await state();
    check(`4-1 遷移: ${title}`, s.title === title && !s.backHidden && s.sw <= s.cw, JSON.stringify(s));
    await ev("history.back(); true");
    await wait();
    s = await state();
    check(`4-1 ブラウザ戻る: ${title}`, s.title === "ホーム", s.hash);
  }
  await fresh();
  await ev("location.hash='#/play/sample'; true");
  await wait();
  await send("Page.reload");
  await sleep(700);
  s = await state();
  check("4-1 再読み込みで同一画面を維持", s.title === "手順が見つかりません" && s.hash === "#/play/sample", s.hash); // 4-5: タイトル変更
  await click("[data-role=back]");
  await wait();
  check("4-1 画面内の戻る(3D再生→全手順)", (await state()).title === "全手順");
  await click("[data-role=back]");
  await wait();
  check("4-1 画面内の戻る(全手順→ホーム)", (await state()).title === "ホーム");
  await click("[data-role=settings]");
  await wait();
  s = await state();
  check("4-1 ヘッダー設定ボタン", s.title === "設定" && s.settingsHidden, s.hash);
  await ev("location.hash='#/nothing'; true");
  await wait();
  check("4-1 未定義ハッシュ", (await state()).title === "画面が見つかりません");

  // ===== STEP 4-2: ホーム画面・グループ一覧 =====
  await fresh();
  check("4-2 配置順(見出し→追加/並び替え→一覧→全手順→新規登録)", await ev(`(()=>{const m=document.querySelector('[data-role=screen]');const c=[...m.children].map(e=>e.className+'|'+(e.dataset.role??''));return c[0].startsWith('section-title')&&c[1].startsWith('controls')&&c[2].includes('group-list')&&c[3].includes('link-all')&&c[4].includes('new-algorithm')})()`));
  check("4-2 グループ追加・並び替えボタンが一覧より上", await ev(`(()=>{const a=document.querySelector('[data-role=add-group]').getBoundingClientRect().top;const s=document.querySelector('[data-role=sort-toggle]').getBoundingClientRect().top;const l=document.querySelector('[data-role=group-list]').getBoundingClientRect().top;return a<l&&s<l})()`));
  check("4-2 仮グループ4件の表示順", JSON.stringify(await names()) === JSON.stringify(["OLL", "PLL", "F2L", "その他"]), JSON.stringify(await names()));
  const counts = await ev(`JSON.stringify([...document.querySelectorAll('.group-count')].map(e=>e.textContent))`).then(JSON.parse);
  check("4-2 所属手順数の表示", counts.every((c) => /^手順 \d+件$/.test(c)) && counts.length === 4, JSON.stringify(counts));
  check("4-2 ホーム初期表示で横スクロールなし", await noOverflow());

  // 遷移
  const ollId = await rowId("OLL");
  await ev(`document.querySelector('.group-row[data-id=${JSON.stringify(ollId)}] .group-link').click(); true`);
  await wait();
  s = await state();
  check("4-2 グループ名タップ→グループ別手順一覧", s.title === "OLL" && s.hash === `#/group/${ollId}`, s.hash);
  await ev("history.back(); true");
  await wait();
  await click("[data-role=link-all]");
  await wait();
  check("4-2 全手順一覧へ遷移", (await state()).title === "全手順");
  await ev("history.back(); true");
  await wait();
  await click("[data-role=new-algorithm]");
  await wait();
  check("4-2 手順の新規登録へ遷移", (await state()).title === "手順の新規登録");
  await ev("history.back(); true");
  await wait();
  await click("[data-role=settings]");
  await wait();
  check("4-2 設定画面へ遷移", (await state()).title === "設定");
  await ev("history.back(); true");
  await wait();

  // 追加
  await click("[data-role=add-group]");
  await wait();
  check("4-2 追加フォーム表示(保存・キャンセル)", (await exists("[data-role=add-form] [data-role=save]")) && (await exists("[data-role=add-form] [data-role=cancel]")));
  await setValue("[data-role=name-input]", "テスト群");
  await submit();
  await wait();
  check("4-2 グループ追加", (await names()).at(-1) === "テスト群" && !(await exists("[data-role=add-form]")), JSON.stringify(await names()));
  const addedCount = await ev(`[...document.querySelectorAll('.group-row')].at(-1).querySelector('.group-count').textContent`);
  check("4-2 追加グループの手順数は0件", addedCount === "手順 0件", addedCount);

  // 空名・重複
  await click("[data-role=add-group]");
  await wait();
  await setValue("[data-role=name-input]", "   ");
  await submit();
  await wait();
  check("4-2 空の名前を拒否(エラー表示・フォーム維持)", (await exists("[data-role=form-error]")) && (await names()).length === 5);
  await setValue("[data-role=name-input]", "OLL");
  await submit();
  await wait();
  check("4-2 重複する名前を拒否(追加時)", (await text("[data-role=form-error]"))?.includes("同じ名前") && (await names()).length === 5);
  await setValue("[data-role=name-input]", "　OLL　");
  await submit();
  await wait();
  check("4-2 前後の空白(全角含む)を除いた重複も拒否", (await text("[data-role=form-error]"))?.includes("同じ名前") && (await names()).length === 5);
  await click("[data-role=add-form] [data-role=cancel]");
  await wait();
  check("4-2 追加のキャンセル", !(await exists("[data-role=add-form]")) && (await names()).length === 5);

  // 名前変更
  const pllRow = `.group-row[data-id=${JSON.stringify(await rowId("PLL"))}]`;
  await clickIn(pllRow, "[data-role=row-menu]");
  await wait();
  check("4-2 操作メニュー(名前変更・削除)", (await exists(`${pllRow} [data-role=rename]`)) && (await exists(`${pllRow} [data-role=delete]`)));
  await clickIn(pllRow, "[data-role=rename]");
  await wait();
  check("4-2 名前変更フォームに現在の名前", (await ev(`document.querySelector('[data-role=name-input]').value`)) === "PLL");
  await setValue("[data-role=name-input]", "");
  await submit();
  await wait();
  check("4-2 名前変更で空の名前を拒否", (await exists("[data-role=form-error]")) && (await names())[1] === "PLL");
  await setValue("[data-role=name-input]", "OLL");
  await submit();
  await wait();
  check("4-2 名前変更で重複を拒否", (await text("[data-role=form-error]"))?.includes("同じ名前") && (await names())[1] === "PLL");
  await setValue("[data-role=name-input]", "PLL");
  await submit();
  await wait();
  check("4-2 自分自身と同じ名前は保存可(重複扱いにしない)", !(await exists("[data-role=form-error]")) && (await names())[1] === "PLL");
  await clickIn(pllRow, "[data-role=row-menu]");
  await wait();
  await clickIn(pllRow, "[data-role=rename]");
  await wait();
  await setValue("[data-role=name-input]", "PLL改");
  await submit();
  await wait();
  check("4-2 グループ名変更", (await names())[1] === "PLL改", JSON.stringify(await names()));
  const renamedCount = await ev(`document.querySelectorAll('.group-row')[1].querySelector('.group-count').textContent`);
  check("4-2 名前変更後も手順数を維持", renamedCount === "手順 3件" /* 4-3: 固定値から実データ算出へ変更（PLLの仮データ3件） */, renamedCount);
  await clickIn(pllRow, "[data-role=row-menu]");
  await wait();
  await clickIn(pllRow, "[data-role=rename]");
  await wait();
  await click(`${pllRow} [data-role=cancel]`);
  await wait();
  check("4-2 名前変更のキャンセル", !(await exists("form.inline-form")) && (await names())[1] === "PLL改");

  // 削除
  const f2lRow = `.group-row[data-id=${JSON.stringify(await rowId("F2L"))}]`;
  await clickIn(f2lRow, "[data-role=row-menu]");
  await wait();
  await clickIn(f2lRow, "[data-role=delete]");
  await wait();
  const msg = await text(`${f2lRow} .confirm-text`);
  check("4-2 削除確認にグループ名と所属手順も削除される旨", !!msg && msg.includes("F2L") && msg.includes("所属する手順") && msg.includes("3件") /* 4-3: F2Lの仮データ3件 */ && msg.includes("削除されます"), msg);
  check("4-2 削除確認中は削除されていない", (await names()).length === 5);
  await clickIn(f2lRow, "[data-role=cancel]");
  await wait();
  check("4-2 削除のキャンセル", (await names()).includes("F2L") && !(await exists("[data-role=delete-confirm]")));
  await clickIn(f2lRow, "[data-role=row-menu]");
  await wait();
  await clickIn(f2lRow, "[data-role=delete]");
  await wait();
  await clickIn(f2lRow, "[data-role=confirm-delete]");
  await wait();
  check("4-2 削除後の表示", JSON.stringify(await names()) === JSON.stringify(["OLL", "PLL改", "その他", "テスト群"]), JSON.stringify(await names()));

  // 並び替えモード
  check("4-2 並び替え前は↑↓なし", !(await exists("[data-role=move-up]")));
  await click("[data-role=sort-toggle]");
  await wait();
  check("4-2 並び替えモード表示(↑↓、追加不可、操作メニューなし)", (await exists("[data-role=move-up]")) && (await ev(`document.querySelector('[data-role=add-group]').disabled`)) && !(await exists("[data-role=row-menu]")));
  check("4-2 先頭の↑・末尾の↓は無効", (await ev(`document.querySelector('.group-row [data-role=move-up]').disabled`)) && (await ev(`[...document.querySelectorAll('.group-row')].at(-1).querySelector('[data-role=move-down]').disabled`)));
  await ev(`document.querySelectorAll('.group-row')[0].querySelector('[data-role=move-down]').click(); true`);
  await wait();
  check("4-2 ↓で順序変更", JSON.stringify(await names()) === JSON.stringify(["PLL改", "OLL", "その他", "テスト群"]), JSON.stringify(await names()));
  await ev(`document.querySelectorAll('.group-row')[3].querySelector('[data-role=move-up]').click(); true`);
  await wait();
  check("4-2 ↑で順序変更", JSON.stringify(await names()) === JSON.stringify(["PLL改", "OLL", "テスト群", "その他"]), JSON.stringify(await names()));
  await click("[data-role=sort-toggle]");
  await wait();
  check("4-2 並び替え完了で通常表示へ", (await exists("[data-role=row-menu]")) && !(await exists("[data-role=move-up]")));

  // 仮データの保持（画面遷移中）
  await click("[data-role=link-all]");
  await wait();
  await click("[data-role=back]");
  await wait();
  check("4-2 画面遷移後も仮データの変更を保持", JSON.stringify(await names()) === JSON.stringify(["PLL改", "OLL", "テスト群", "その他"]), JSON.stringify(await names()));
  await ev("location.hash='#/settings'; true");
  await wait();
  await ev("history.back(); true");
  await wait();
  check("4-2 ブラウザ戻る後も仮データを保持", (await names()).length === 4);

  // 長いグループ名
  const long = "非常に長いグループ名".repeat(8) + "A".repeat(80);
  await click("[data-role=add-group]");
  await wait();
  await setValue("[data-role=name-input]", long);
  await submit();
  await wait();
  check("4-2 長いグループ名を追加できる", (await names()).at(-1) === long);
  check("4-2 長いグループ名でも横スクロールなし", await noOverflow());
  const lastRow = await ev(`(()=>{const r=[...document.querySelectorAll('.group-row')].at(-1);const b=r.querySelector('[data-role=row-menu]').getBoundingClientRect();return b.right<=document.documentElement.clientWidth&&b.width>=44})()`);
  check("4-2 長いグループ名でも操作ボタンが画面内・幅44px以上", lastRow);

  // タップ領域
  const small = await ev(`[...document.querySelectorAll('.btn,.group-link,.list-link,.text-input')].filter(b=>!b.hidden&&b.getBoundingClientRect().height<(b.classList.contains('btn')?25.5:44)).length`);
  check("4-2 タップ領域の高さ(ボタン26px以上・リンクと入力欄44px以上)", small === 0, String(small));
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(tmpdir(), "app-home.png"), Buffer.from(shot.result.data, "base64"));

  // 0件
  await fresh();
  for (let i = 0; i < 4; i++) {
    const row = ".group-row";
    await clickIn(row, "[data-role=row-menu]");
    await wait();
    await clickIn(row, "[data-role=delete]");
    await wait();
    await clickIn(row, "[data-role=confirm-delete]");
    await wait();
  }
  check("4-2 グループ0件の表示", (await exists("[data-role=empty]")) && !(await exists("[data-role=group-list]")) && (await ev(`document.querySelector('[data-role=sort-toggle]').disabled`)));
  check("4-2 0件でも全手順一覧・新規登録・追加が使える", (await exists("[data-role=link-all]")) && (await exists("[data-role=new-algorithm]")) && !(await ev(`document.querySelector('[data-role=add-group]').disabled`)));
  await click("[data-role=add-group]");
  await wait();
  await setValue("[data-role=name-input]", "新規");
  await submit();
  await wait();
  check("4-2 0件から追加", JSON.stringify(await names()) === JSON.stringify(["新規"]) && !(await exists("[data-role=empty]")));

  // 再読み込み後もグループの変更が永続保存されている(STEP 5-2: 旧「再読み込みで仮データが初期状態に戻る」を置き換え)
  await setSeedMode("off");
  await send("Page.reload");
  await sleep(700);
  check("4-2 再読み込み後もグループの変更(削除・追加)が永続保存されている(旧: 仮データが初期状態に戻る)", JSON.stringify(await names()) === JSON.stringify(["新規"]), JSON.stringify(await names()));
  check("4-2 localStorageは保存データの1キーのみ(旧: 未使用)", await lsOnlyProd());

  // ===== STEP 4-3: グループ別手順一覧・全手順一覧 =====
  await fresh();
  check("4-3 ホームの全手順数が実データと一致", (await text("[data-role=all-count]")) === "12件 ›", await text("[data-role=all-count]"));
  const homeCounts = await ev(`JSON.stringify([...document.querySelectorAll('.group-count')].map(e=>e.textContent))`).then(JSON.parse);
  check("4-3 ホームのグループ別手順数", eq(homeCounts, ["手順 4件", "手順 3件", "手順 3件", "手順 2件"]), JSON.stringify(homeCounts));

  // 全手順一覧
  await go("#/all");
  s = await state();
  all = await algos();
  check("4-3 全手順: タイトル・件数・行数", s.title === "全手順" && (await text("[data-role=summary]")) === "全手順 12件" && all.length === 12, `${s.title}/${all.length}`);
  check("4-3 全手順: 自由順の初期順", eq((await ids()).slice(0, 4), ["tmp-a1", "tmp-a2", "tmp-a3", "tmp-a4"]));
  check("4-3 全手順: 所属グループ名を表示", all[0].group === "OLL" && all[2].group === "PLL" && all[3].group === "F2L", JSON.stringify(all.map((a) => a.group)));
  check("4-3 全手順: 配置順(件数→ボタン→並び順→一覧)", await ev(`(()=>{const c=[...document.querySelector('[data-role=screen]').children].map(e=>e.dataset.role||e.className);return c[0]==='summary'&&c[1]==='controls'&&c[2]==='sort-bar'&&c.includes('algo-list')})()`));
  check("4-3 全手順: 所属手順数合計=グループ手順数の合計", all.length === 4 + 3 + 3 + 2);

  // 手数（notation.jsの解析結果）
  const expectMoves = { "tmp-a1": 7, "tmp-a2": 6, "tmp-a3": 11, "tmp-a4": 4, "tmp-a5": 7, "tmp-a6": 11, "tmp-a7": 5, "tmp-a8": 9, "tmp-a9": 7, "tmp-a10": 9, "tmp-a11": 60, "tmp-a12": 4 };
  const badMoves = all.filter((a) => a.moves !== `${expectMoves[a.id]}手`).map((a) => `${a.id}:${a.moves}`);
  check("4-3 手数の正確性(通常・空白なし・R2/U2/M2・x y z・全角空白/曲線アポストロフィ・改行・長大)", badMoves.length === 0, badMoves.join(","));
  const a5 = all.find((a) => a.id === "tmp-a5");
  check("4-3 空白なしコマンドも手数を表示し原文を保持", a5.command === "RUR'URU2R'" && a5.moves === "7手");
  const a6 = all.find((a) => a.id === "tmp-a6");
  check("4-3 改行を含むコマンドを原文のまま表示(pre-wrap)", a6.command.includes("\n") && (await ev(`getComputedStyle(document.querySelector('.algo-row[data-id=tmp-a6] .algo-command')).whiteSpace`)) === "pre-wrap");
  const a12 = all.find((a) => a.id === "tmp-a12");
  check("4-3 全角空白・曲線アポストロフィの原文を保持", a12.command === "R\u3000U\u3000R\u2019\u3000U\u2019");

  // 習得状況
  check("4-3 習得状況の初期表示", all[0].status === "習得済" && all[1].status === "練習中" && all[2].status === "未習");
  check("4-3 習得状況の色分けクラス", await ev(`(()=>{const c=id=>document.querySelector('.algo-row[data-id='+id+'] [data-role=status]').className;return c('tmp-a1').includes('status-mastered')&&c('tmp-a2').includes('status-learning')&&c('tmp-a3').includes('status-none')})()`));
  const hashBefore = (await state()).hash;
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();
  let st = (await algos()).find((a) => a.id === "tmp-a3").status;
  check("4-3 状態タップ: 未習→練習中(画面遷移なし)", st === "練習中" && (await state()).hash === hashBefore, st);
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();
  st = (await algos()).find((a) => a.id === "tmp-a3").status;
  check("4-3 状態タップ: 練習中→習得済", st === "習得済", st);
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();
  st = (await algos()).find((a) => a.id === "tmp-a3").status;
  check("4-3 状態タップ: 習得済→未習", st === "未習", st);
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();
  await go("#/group/tmp-g2");
  check("4-3 習得状況が全手順一覧とグループ別一覧で共通", (await algos()).find((a) => a.id === "tmp-a3").status === "練習中");
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();
  await go("#/all");
  check("4-3 グループ別一覧での変更が全手順一覧にも反映", (await algos()).find((a) => a.id === "tmp-a3").status === "習得済");
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();

  // 並び順
  const freeIds = await ids();
  const freeNames = (await algos()).map((a) => a.name);
  check("4-3 並び順の既定は自由順", await ev(`document.querySelector('[data-role=sort-free]').getAttribute('aria-pressed')`) === "true");
  await click("[data-role=sort-name]");
  await wait();
  const byName = (await algos()).map((a) => a.name);
  const expectedName = await ev(`JSON.stringify(${JSON.stringify(freeNames)}.slice().sort((a,b)=>a.localeCompare(b,'ja')))`).then(JSON.parse);
  check("4-3 名前順", eq(byName, expectedName), JSON.stringify(byName));
  check("4-3 名前順では並び替えボタン無効", await ev(`document.querySelector('[data-role=reorder-toggle]').disabled`));
  await click("[data-role=sort-status]");
  await wait();
  const bySt = await algos();
  const order = { 未習: 0, 練習中: 1, 習得済: 2 };
  const mono = bySt.every((a, i) => i === 0 || order[bySt[i - 1].status] <= order[a.status]);
  const stable = ["未習", "練習中", "習得済"].every((k) => eq(bySt.filter((a) => a.status === k).map((a) => a.id), freeIds.filter((id) => bySt.find((a) => a.id === id).status === k)));
  check("4-3 習得状況順(未習→練習中→習得済、同状況内は自由順)", mono && stable, JSON.stringify(bySt.map((a) => a.status)));
  await click("[data-role=sort-free]");
  await wait();
  check("4-3 自由順に戻すと元の並びを保持", eq(await ids(), freeIds));

  // 自由順の並び替え: グループ別
  await go("#/group/tmp-g1");
  check("4-3 グループ別: タイトル=グループ名・件数", (await state()).title === "OLL" && (await text("[data-role=summary]")) === "所属手順 4件");
  check("4-3 グループ別: 自由順の初期順", eq(await ids(), ["tmp-a1", "tmp-a2", "tmp-a5", "tmp-a10"]), JSON.stringify(await ids()));
  check("4-3 グループ別: 所属グループ列を表示しない", !(await exists("[data-role=algo-group]")));
  check("4-3 並び替え前は↑↓なし", !(await exists("[data-role=move-up]")));
  await click("[data-role=reorder-toggle]");
  await wait();
  check("4-3 並び替えモード(↑↓表示・編集リンクなし)", (await exists("[data-role=move-up]")) && !(await exists("[data-role=edit]")));
  check("4-3 先頭の↑・末尾の↓は無効", (await ev(`document.querySelector('.algo-row [data-role=move-up]').disabled`)) && (await ev(`[...document.querySelectorAll('.algo-row')].at(-1).querySelector('[data-role=move-down]').disabled`)));
  await clickIn(rowSel("tmp-a5"), "[data-role=move-up]");
  await wait();
  check("4-3 グループ別で↑による順序変更", eq(await ids(), ["tmp-a1", "tmp-a5", "tmp-a2", "tmp-a10"]), JSON.stringify(await ids()));
  await clickIn(rowSel("tmp-a1"), "[data-role=move-down]");
  await wait();
  check("4-3 グループ別で↓による順序変更", eq(await ids(), ["tmp-a5", "tmp-a1", "tmp-a2", "tmp-a10"]), JSON.stringify(await ids()));
  await click("[data-role=reorder-toggle]");
  await wait();
  await go("#/all");
  all = await algos();
  const seq = (g) => all.filter((a) => a.group === g).map((a) => a.id);
  check("4-3 グループ別の並び替えは全手順の同グループ順に反映", eq(seq("OLL"), ["tmp-a5", "tmp-a1", "tmp-a2", "tmp-a10"]), JSON.stringify(seq("OLL")));
  check("4-3 他グループの相対順序は不変", eq(seq("PLL"), ["tmp-a3", "tmp-a6", "tmp-a9"]) && eq(seq("F2L"), ["tmp-a4", "tmp-a7", "tmp-a11"]) && eq(seq("その他"), ["tmp-a8", "tmp-a12"]));

  // 自由順の並び替え: 全手順
  const before = await ids();
  await click("[data-role=reorder-toggle]");
  await wait();
  await clickIn(".algo-row", "[data-role=move-down]");
  await wait();
  const after = await ids();
  check("4-3 全手順で↓による順序変更", after[0] === before[1] && after[1] === before[0] && eq(after.slice(2), before.slice(2)), JSON.stringify(after));
  await click("[data-role=sort-name]");
  await wait();
  check("4-3 名前順へ切替で並び替えモード終了", !(await exists("[data-role=move-up]")));
  await click("[data-role=sort-free]");
  await wait();
  check("4-3 並び替え結果が自由順として保持", eq(await ids(), after));

  // 遷移と戻り先
  await go("#/all");
  await click(`${rowSel("tmp-a1")} [data-role=algo-name]`);
  await wait();
  s = await state();
  check("4-3 全手順から3D再生へ(遷移元付き)", s.title === "OLL 手順A" && s.hash === "#/play/tmp-a1?from=%2Fall", s.hash); // 4-5: 画面タイトルは手順名
  check("4-3 3D再生の戻る先=全手順", (await backHref()) === "#/all");
  await click("[data-role=back]");
  await wait();
  check("4-3 戻ると全手順", (await state()).title === "全手順");
  await click(`${rowSel("tmp-a2")} [data-role=edit]`);
  await wait();
  s = await state();
  check("4-3 全手順から編集へ", s.title === "手順の編集" && s.hash === "#/edit/tmp-a2?from=%2Fall", s.hash);
  await click("[data-role=back]");
  await wait();
  check("4-3 編集から戻ると全手順", (await state()).title === "全手順");
  await click("[data-role=add-algorithm]");
  await wait();
  s = await state();
  check("4-3 全手順から新規登録へ", s.title === "手順の新規登録" && s.hash === "#/new?from=%2Fall", s.hash);
  check("4-3 新規登録(全手順発)の戻る先", (await backHref()) === "#/all");

  await go("#/group/tmp-g1");
  await click(`${rowSel("tmp-a2")} [data-role=algo-name]`);
  await wait();
  s = await state();
  check("4-3 グループ別から3D再生へ→戻るでグループ別", s.title === "OLL 手順B" && (await backHref()) === "#/group/tmp-g1", s.hash); // 4-5: 画面タイトルは手順名
  await click("[data-role=back]");
  await wait();
  check("4-3 戻るとグループ別一覧", (await state()).title === "OLL");
  await click(`${rowSel("tmp-a2")} [data-role=edit]`);
  await wait();
  check("4-3 グループ別から編集→戻るでグループ別", (await state()).title === "手順の編集" && (await backHref()) === "#/group/tmp-g1");
  await click("[data-role=back]");
  await wait();
  await click("[data-role=add-algorithm]");
  await wait();
  s = await state();
  check("4-3 グループ別から新規登録へ(グループID引き継ぎ)", s.title === "手順の新規登録" && s.hash === "#/new?group=tmp-g1&from=%2Fgroup%2Ftmp-g1", s.hash);
  check("4-3 新規登録(グループ発)の戻る先=そのグループ", (await backHref()) === "#/group/tmp-g1");
  check("4-3 新規登録画面で所属グループIDを受け取る", (await ev(`document.querySelector('[data-role=group]')?.value`)) === "tmp-g1"); // 4-4: 仮画面の文言表示から、フォームの初期選択値の確認に変更
  await click("[data-role=back]");
  await wait();
  check("4-3 新規登録から戻るとそのグループ", (await state()).title === "OLL");

  // 直接アクセス・不正なfrom
  await fresh();
  await go("#/play/tmp-a1");
  check("4-3 直接アクセス時の戻る先は既定(全手順)", (await backHref()) === "#/all");
  await go("#/play/tmp-a1?from=http%3A%2F%2Fevil.example");
  check("4-3 不正なfrom(URL)は無視", (await backHref()) === "#/all");
  await go("#/edit/tmp-a1?from=%2Fsettings");
  check("4-3 許可しない画面のfromは無視", (await backHref()) === "#/all");
  await go("#/play/tmp-a1?from=%2Fgroup%2Ftmp-g1");
  await send("Page.reload");
  await sleep(700);
  check("4-3 再読み込み後も遷移元を維持", (await state()).title === "OLL 手順A" && (await backHref()) === "#/group/tmp-g1"); // 4-5: 画面タイトルは手順名

  // 存在しないグループ
  await go("#/group/nonexistent");
  s = await state();
  check("4-3 存在しないグループID: 案内表示・ホームへのリンク", s.title === "グループが見つかりません" && (await exists("[data-role=to-home]")) && !(await exists("[data-role=algo-list]")), s.title);
  await click("[data-role=to-home]");
  await wait();
  check("4-3 案内からホームへ戻れる", (await state()).title === "ホーム");

  // グループ追加後は0件、名前変更・削除の反映
  await click("[data-role=add-group]");
  await wait();
  await setValue("[data-role=name-input]", "空群");
  await submit();
  await wait();
  const newId = await rowId("空群");
  await ev(`document.querySelector('.group-row[data-id=${JSON.stringify(newId)}] .group-link').click(); true`);
  await wait();
  check("4-3 追加直後のグループは0件・空表示", (await state()).title === "空群" && (await text("[data-role=summary]")) === "所属手順 0件" && (await exists("[data-role=empty]")) && (await exists("[data-role=add-algorithm]")));
  check("4-3 0件でも並び順ボタンあり・並び替え無効", (await exists("[data-role=sort-name]")) && (await ev(`document.querySelector('[data-role=reorder-toggle]').disabled`)));
  await click("[data-role=back]");
  await wait();
  const oll2 = `.group-row[data-id=${JSON.stringify(await rowId("OLL"))}]`;
  await clickIn(oll2, "[data-role=row-menu]");
  await wait();
  await clickIn(oll2, "[data-role=rename]");
  await wait();
  await setValue("[data-role=name-input]", "OLL改");
  await submit();
  await wait();
  await go("#/all");
  all = await algos();
  check("4-3 グループ名変更が全手順の所属グループ名に反映", all.find((a) => a.id === "tmp-a1").group === "OLL改" && !all.some((a) => a.group === "OLL"), JSON.stringify(all.map((a) => [a.id, a.group])) + (await ev(`document.querySelector('[data-role=mode-detail]')?.getAttribute('aria-pressed')+' '+location.href`)));
  await go("#/group/tmp-g1");
  check("4-3 グループ名変更がグループ画面タイトルに反映", (await state()).title === "OLL改");
  await go("#/");
  const f2l2 = `.group-row[data-id=${JSON.stringify(await rowId("F2L"))}]`;
  await clickIn(f2l2, "[data-role=row-menu]");
  await wait();
  await clickIn(f2l2, "[data-role=delete]");
  await wait();
  await clickIn(f2l2, "[data-role=confirm-delete]");
  await wait();
  check("4-3 グループ削除で全手順数が減る(ホーム)", (await text("[data-role=all-count]")) === "9件 ›", await text("[data-role=all-count]"));
  await go("#/all");
  all = await algos();
  check("4-3 グループ削除で所属手順も削除", all.length === 9 && !all.some((a) => a.group === "F2L") && (await text("[data-role=summary]")) === "全手順 9件");
  await go("#/group/tmp-g3");
  check("4-3 削除済グループのURLは案内表示", (await state()).title === "グループが見つかりません");

  // 表示崩れ
  await fresh();
  for (const h of ["#/all", "#/group/tmp-g3", "#/group/tmp-g1"]) {
    await go(h);
    check(`4-3 360px横スクロールなし(${h})`, await noOverflow(), JSON.stringify(await state()));
  }
  await go("#/all");
  const inside = await ev(`[...document.querySelectorAll('.algo-row')].every(r=>[...r.querySelectorAll('a,button,pre')].every(e=>e.getBoundingClientRect().right<=document.documentElement.clientWidth+0.5&&e.getBoundingClientRect().left>=-0.5))`);
  check("4-3 長い名前・空白なし長大コマンドでも全要素が画面内", inside);
  const smallTap = await ev(`[...document.querySelectorAll('.algo-row .btn,.algo-row .algo-name,.controls .btn,.sort-btn')].filter(b=>b.getBoundingClientRect().height<(b.classList.contains('algo-name')?43.5:25.5)).length`);
  check("4-3 タップ領域の高さ(ボタン26px以上・手順名44px以上)", smallTap === 0, String(smallTap));
  const shot3 = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(tmpdir(), "app-list.png"), Buffer.from(shot3.result.data, "base64"));

  // 再利用コードの同一性
  const same = readFileSync(new URL("../src/core/notation.js", import.meta.url)).equals(readFileSync(new URL("../../verification/cubing-basic-view/src/notation.js", import.meta.url)));
  check("4-3 core/notation.js が検証済みの notation.js と同一", same);

  // ===== STEP 4-4: 手順の新規登録・編集 =====
  const val = (sel) => ev(`document.querySelector(${q(sel)})?.value ?? null`);
  const shown = (sel) => ev(`(()=>{const e=document.querySelector(${q(sel)});return !!e&&!e.hidden&&e.textContent.length>0})()`);
  // アプリが実際に読み込んだ temp-store と同一のモジュールを使う(開発サーバーが ?t= を付ける場合に別インスタンスになるのを避ける)
  const checkState = () => ev(`document.querySelector('[data-role=check]').dataset.state`);
  const checkText = () => text("[data-role=check]");
  const hashNow = async () => (await state()).hash;

  // 画面構成
  await open("#/new");
  s = await state();
  check("4-4 新規登録画面の表示", s.title === "手順の新規登録" && !s.backHidden && s.sw <= s.cw, JSON.stringify(s));
  const orderOk = await ev(`(()=>{const roles=['name','group','command','copy','check','keyboard','comment','status','initial-link','save'];const tops=roles.map(r=>document.querySelector('[data-role='+r+']')?.getBoundingClientRect().top);return tops.every(t=>t!==undefined)&&tops.every((t,i)=>i===0||t>=tops[i-1])})()`);
  check("4-4 項目の配置順(手順名→グループ→コマンド→コピー→チェック→キーボード→コメント→習得→初期状態→保存)", orderOk);
  check("4-4 新規登録に削除ボタンなし", !(await exists("[data-role=delete]")) && (await exists("[data-role=cancel]")));
  check("4-4 新規登録の初期値(空・未選択・未習・自動生成)", (await val("[data-role=name]")) === "" && (await val("[data-role=group]")) === "" && (await val("[data-role=command]")) === "" && (await text("[data-role=status]")) === "未習" && (await text("[data-role=initial-mode]")) === "自動生成" && (await checkState()) === "empty");
  check("4-4 コマンド入力欄はtextarea", (await ev(`document.querySelector('[data-role=command]').tagName`)) === "TEXTAREA");
  check("4-4 グループ選択肢=既存グループ4件+未選択", (await ev(`document.querySelector('[data-role=group]').options.length`)) === 5);
  check("4-4 初期状態のリンクはフォーム上にあり遷移先は initial/new", (await ev(`document.querySelector('[data-role=initial-link]').getAttribute('href')`)).startsWith("#/initial/new?"));

  // キーボード配置
  const layoutKb = await ev(`JSON.stringify([...document.querySelectorAll('.kbd-row')].map(r=>[...r.children].map(b=>b.textContent)))`).then(JSON.parse);
  check("4-4 キーボード配置(6×3行+補助行4ボタン)", eq(layoutKb, [["R", "L", "F", "U", "D", "B"], ["r", "l", "f", "u", "d", "b"], ["M", "E", "S", "x", "y", "z"], ["'", "2", "改行", "削除"]]), JSON.stringify(layoutKb)); // 4-4修正: 空白キーを削除
  check("4-4 専用キーボードはちょうど22ボタン・空白キーなし", (await ev(`document.querySelectorAll('[data-role=keyboard] button').length`)) === 22 && !(await exists('[data-key=space]')) && !(await ev(`[...document.querySelectorAll('[data-role=keyboard] button')].some(b=>b.textContent.trim()==='空白')`)));
  check("4-4 キーボードのボタンの高さが26px以上・横幅が画面内", await ev(`[...document.querySelectorAll('[data-role=keyboard] button')].every(b=>{const r=b.getBoundingClientRect();return r.height>=25.5&&r.width>=30&&r.right<=document.documentElement.clientWidth})`));
  check("4-4 大文字と小文字を同時表示", (await exists('[data-key="R"]')) && (await exists('[data-key="r"]')) && (await exists('[data-key="B"]')) && (await exists('[data-key="b"]')));
  check("4-4 空の入力では ' と 2 が無効", (await ev(`document.querySelector('[data-key=prime]').disabled`)) && (await ev(`document.querySelector('[data-key="2"]').disabled`)));

  // キーボード入力
  const cmd = () => val("[data-role=command]");
  await key("R");
  await key("U");
  check("4-4 キーボード: 回転記号の末尾追加(区切りの半角空白)", (await cmd()) === "R U", await cmd());
  check("4-4 キーボード: 入力と同時に手数表示を更新", (await checkText()).includes("2手") && (await checkState()) === "ok");
  await key("prime");
  check("4-4 キーボード: 逆回転(')", (await cmd()) === "R U'", await cmd());
  await key("prime");
  const modifierSequence = [];
  modifierSequence.push(await cmd());
  await key("2");
  modifierSequence.push(await cmd());
  await key("prime");
  modifierSequence.push(await cmd());
  await key("2");
  modifierSequence.push(await cmd());
  check("4-4 修飾キーは同じ修飾を解除し、異なる修飾と組み合わせる", eq(modifierSequence, ["R U", "R U2", "R U2'", "R U'"]), JSON.stringify(modifierSequence));
  await setField("[data-role=command]", "R U'");
  await key("F");
  await key("2");
  check("4-4 キーボード: 180度回転(2)", (await cmd()) === "R U' F2", await cmd());
  await key("L");
  check("4-4 回転記号の入力時に区切りの半角空白を自動補完(修飾記号の後)", (await cmd()) === "R U' F2 L", JSON.stringify(await cmd()));
  await setField("[data-role=command]", "R U "); // 通常のキーボードからの空白入力を維持
  check("4-4 通常のキーボードからの空白入力を維持(原文保持)", (await cmd()) === "R U " && (await checkState()) === "ok", JSON.stringify(await cmd()));
  await key("F");
  check("4-4 既に空白で終わっている場合は空白を重複しない", (await cmd()) === "R U F", JSON.stringify(await cmd()));
  await setField("[data-role=command]", "R U' F2 L");
  await key("newline");
  await key("newline");
  check("4-4 キーボード: 改行(連続は追加しない)", (await cmd()) === "R U' F2 L\n", JSON.stringify(await cmd()));
  await key("d");
  check("4-4 キーボード: 小文字(2層回転)と改行後の入力", (await cmd()) === "R U' F2 L\nd", JSON.stringify(await cmd()));
  const dels = [];
  await key("delete");
  dels.push(await cmd());
  for (let i = 0; i < 6; i++) {
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});const p=e.value.indexOf('\\n');const i=p<0?e.value.length:p;e.setSelectionRange(i,i);return true})()`);
    await key("delete");
    dels.push(await cmd());
  }
  check("4-4 キーボード: caret位置の1手削除と改行保持、対象なしの無操作", eq(dels, ["R U' F2 L\n", "R U' F2\n", "R U'\n", "R\n", "\n", "\n", "\n"]), JSON.stringify(dels));
  await setField("[data-role=command]", "R X");
  check("4-4 不正な末尾では ' ・2 を追加不可", await ev(`document.querySelector('[data-key=prime]').disabled`));
  await setField("[data-role=command]", "");

  // コマンドの判定・原文保持
  const cases = [
    ["R U R' U'", 4, "ok", "通常"],
    ["RUR'U'", 4, "ok", "空白なし"],
    ["R2 x y z", 4, "ok", "R2・全体回転"],
    ["R\u3000U\u3000R\u2019\u3000U\u2019", 4, "ok", "全角空白・曲線アポストロフィ"],
    ["R U\nR' U'\n\nF", 5, "ok", "改行"],
    ["R3", 1, "error", "不正な修飾"],
    ["R X", 1, "error", "未対応の記号"],
    ["   ", 0, "empty", "空白のみ"],
  ];
  for (const [c, n, st, label] of cases) {
    await setField("[data-role=command]", c);
    const t = await checkText();
    check(`4-4 コマンド判定(${label})`, (await checkState()) === st && t.includes(`手数 ${n}手`) && (await cmd()) === c, `${st}/${t}`);
  }
  await setField("[data-role=command]", "R X");
  check("4-4 不正コマンドのエラー位置を表示", (await checkText()).includes("1行3文字目") && (await checkText()).includes("X"));

  // コピー
  await setField("[data-role=command]", "R U\nR'");
  await ev(`window.__copied=null; Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.__copied=t}},configurable:true}); true`);
  await click("[data-role=copy]");
  await wait();
  check("4-4 コピー成功(Clipboard API)と原文(改行含む)のコピー", (await text("[data-role=copy-result]")) === "コピーしました。" && (await ev("window.__copied")) === "R U\nR'");
  await ev(`Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('denied')}},configurable:true}); document.execCommand=()=>false; true`);
  await click("[data-role=copy]");
  await wait();
  check("4-4 コピー失敗(API拒否+フォールバック失敗)を成功と表示しない", (await text("[data-role=copy-result]")).includes("失敗") && (await ev(`document.querySelector('[data-role=copy-result]').dataset.state`)) === "ng");
  await ev(`Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}); window.__execCopied=null; document.execCommand=(c)=>{window.__execCopied=c;return true}; true`);
  await click("[data-role=copy]");
  await wait();
  check("4-4 Clipboard APIなし(LANのHTTP等)でもexecCommandでコピー", (await text("[data-role=copy-result]")) === "コピーしました。" && (await ev("window.__execCopied")) === "copy");
  await ev(`document.execCommand=()=>false; true`);
  await click("[data-role=copy]");
  await wait();
  check("4-4 Clipboard APIなし・execCommand失敗で失敗表示", (await text("[data-role=copy-result]")).includes("失敗"));
  await setField("[data-role=command]", "");
  await click("[data-role=copy]");
  await wait();
  check("4-4 空のコマンドのコピーは失敗扱い", (await ev(`document.querySelector('[data-role=copy-result]').dataset.state`)) === "ng");

  // 習得状況(下書き)
  await click("[data-role=status]");
  const stSeq = [await text("[data-role=status]")];
  await click("[data-role=status]");
  stSeq.push(await text("[data-role=status]"));
  await click("[data-role=status]");
  stSeq.push(await text("[data-role=status]"));
  check("4-4 習得状況の切替(未習→練習中→習得済→未習)", eq(stSeq, ["練習中", "習得済", "未習"]), JSON.stringify(stSeq));

  // 検証・保存拒否
  await open("#/new?group=tmp-g1&from=%2Fall");
  check("4-4 グループ別一覧のグループIDで初期選択", (await val("[data-role=group]")) === "tmp-g1");
  await click("[data-role=save]");
  await wait();
  check("4-4 空の手順名・空のコマンドを拒否", (await shown("[data-role=error-name]")) && (await shown("[data-role=error-command]")) && (await hashNow()).startsWith("#/new"));
  await setField("[data-role=name]", "   ");
  await setField("[data-role=command]", "R U");
  await click("[data-role=save]");
  await wait();
  check("4-4 空白のみの手順名を拒否", (await shown("[data-role=error-name]")) && !(await shown("[data-role=error-command]")));
  await setField("[data-role=name]", "OLL 手順B");
  await setField("[data-role=group]", "tmp-g2");
  await click("[data-role=save]");
  await wait();
  check("4-4 別グループの同名手順を拒否(全グループで重複禁止)", (await text("[data-role=error-name]")).includes("同じ名前"));
  await setField("[data-role=name]", "\u3000PLL H \u3000");
  await click("[data-role=save]");
  await wait();
  check("4-4 前後の空白(全角含む)を除いた重複も拒否", (await text("[data-role=error-name]")).includes("同じ名前"));
  await setField("[data-role=name]", "新しい名前");
  check("4-4 入力すると名前のエラー表示を解除", !(await shown("[data-role=error-name]")));
  await setField("[data-role=group]", "");
  await click("[data-role=save]");
  await wait();
  check("4-4 所属グループ未選択を拒否", await shown("[data-role=error-group]"));
  await setField("[data-role=group]", "tmp-g1");
  await setField("[data-role=command]", "R X");
  await click("[data-role=save]");
  await wait();
  check("4-4 不正なコマンドを拒否", (await shown("[data-role=error-command]")) && (await hashNow()).startsWith("#/new"));
  await setField("[data-role=command]", "R3");
  await click("[data-role=save]");
  await wait();
  check("4-4 修飾記号不正(R3)を拒否", await shown("[data-role=error-command]"));
  check("4-4 拒否された保存で仮データは変更されない", (await sm("m=>m.countAlgorithms()")) === 12);
  check("4-4 存在しないグループIDでは保存できない(ストア)", (await sm(`m=>m.validateAlgorithm({name:'x',groupId:'nope',command:'R',comment:'',status:0,initial:m.newInitialState()}).errors.group`)) !== undefined);

  // 初期選択・不正ID
  await open("#/new?group=nonexistent");
  check("4-4 存在しないグループIDを指定しても未選択で安全に表示", (await val("[data-role=group]")) === "" && (await exists("[data-role=save]")));
  await open("#/edit/does-not-exist");
  check("4-4 存在しない手順IDの編集: 案内表示・フォームなし", (await state()).title === "手順の編集" && (await exists("[data-role=to-all]")) && !(await exists("[data-role=save]")));
  await click("[data-role=to-all]");
  await wait();
  check("4-4 案内から全手順へ", (await state()).title === "全手順");

  // 編集画面の読み込み
  await open("#/edit/tmp-a1?from=%2Fall");
  check("4-4 編集画面: 既存データの読み込み", (await val("[data-role=name]")) === "OLL 手順A" && (await val("[data-role=group]")) === "tmp-g1" && (await cmd()) === "R U R' U R U2 R'" && (await val("[data-role=comment]")) === "コメント例\n2行目" && (await text("[data-role=status]")) === "習得済" && (await text("[data-role=initial-mode]")) === "自動生成");
  check("4-4 編集画面: 手数表示と削除ボタン", (await checkText()).includes("7手") && (await exists("[data-role=delete]")) && (await state()).title === "手順の編集");
  await click("[data-role=save]");
  await wait();
  check("4-4 自分自身と同じ名前で編集保存できる・保存後は遷移元へ", (await hashNow()) === "#/all" && (await state()).title === "全手順");
  check("4-4 変更なし保存でコメント・状況を維持", (await sm(`m=>{const a=m.getAlgorithm('tmp-a1');return [a.comment,a.status,a.initial.mode]}`)).join("|") === "コメント例\n2行目|2|auto");

  // 下書きと仮データの分離
  await open("#/edit/tmp-a3?from=%2Fall");
  await setField("[data-role=name]", "変更中");
  await click("[data-role=status]");
  await setField("[data-role=group]", "tmp-g4");
  const mid = await sm(`m=>{const a=m.getAlgorithm('tmp-a3');return [a.name,a.status,a.groupId]}`);
  check("4-4 保存前は仮データ本体を変更しない(名前・習得状況・グループ)", eq(mid, ["PLL Ua", 0, "tmp-g2"]), JSON.stringify(mid));
  await click("[data-role=cancel]");
  await wait();
  check("4-4 変更ありのキャンセルで破棄確認を表示(遷移しない)", (await visible("[data-role=leave-confirm]")) && (await hashNow()).startsWith("#/edit/tmp-a3"));
  await click("[data-role=keep-editing]");
  check("4-4 確認のキャンセル(編集を続ける)で入力を保持", !(await visible("[data-role=leave-confirm]")) && (await val("[data-role=name]")) === "変更中" && (await text("[data-role=status]")) === "練習中");
  await click("[data-role=cancel]");
  await click("[data-role=discard]");
  await wait();
  const afterDiscard = await sm(`m=>{const a=m.getAlgorithm('tmp-a3');return [a.name,a.status,a.groupId]}`);
  check("4-4 破棄で遷移元へ戻り仮データは不変", (await hashNow()) === "#/all" && eq(afterDiscard, ["PLL Ua", 0, "tmp-g2"]));
  await go("#/edit/tmp-a3?from=%2Fall");
  check("4-4 破棄後に再度開くと下書きは元に戻る", (await val("[data-role=name]")) === "PLL Ua");
  await click("[data-role=cancel]");
  await wait();
  check("4-4 変更なしのキャンセルは確認なしで戻る", (await hashNow()) === "#/all");
  await go("#/edit/tmp-a3?from=%2Fall");
  await setField("[data-role=name]", "PLL Ua");
  await click("[data-role=cancel]");
  await wait();
  check("4-4 元と同じ内容を入力しただけなら変更なし扱い", (await hashNow()) === "#/all");

  // 未保存変更の保護: ヘッダー・設定・ブラウザ戻る・再読み込み
  await go("#/new?from=%2Fall");
  check("4-4 変更なしではbeforeunload警告を出さない", !(await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`)));
  await setField("[data-role=name]", "下書き");
  check("4-4 変更ありではbeforeunload警告を出す", await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`));
  await click("[data-role=back]");
  await wait();
  check("4-4 ヘッダーの戻るで破棄確認", (await visible("[data-role=leave-confirm]")) && (await state()).title === "手順の新規登録");
  await click("[data-role=keep-editing]");
  await click("[data-role=settings]");
  await wait();
  check("4-4 設定画面への移動でも破棄確認", (await visible("[data-role=leave-confirm]")) && (await state()).title === "手順の新規登録");
  await click("[data-role=keep-editing]");
  await click(".app-name");
  await wait();
  check("4-4 アプリ名リンク(ホーム)でも破棄確認", (await visible("[data-role=leave-confirm]")) && (await state()).title === "手順の新規登録");
  await click("[data-role=discard]");
  await wait();
  check("4-4 破棄してホームへ移動", (await state()).title === "ホーム");
  check("4-4 破棄後はbeforeunload警告なし", !(await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`)));
  await go("#/all");
  await go("#/new?from=%2Fall");
  await setField("[data-role=name]", "戻るテスト");
  await ev("history.back(); true");
  await sleep(400);
  s = await state();
  check("4-4 ブラウザの戻るでも確認を表示し入力を保持", s.title === "手順の新規登録" && s.hash === "#/new?from=%2Fall" && (await visible("[data-role=leave-confirm]")) && (await val("[data-role=name]")) === "戻るテスト", JSON.stringify(s));
  await click("[data-role=keep-editing]");
  await click("[data-role=discard]");
  await wait();
  check("4-4 ブラウザ戻る→確認→破棄で移動先へ", (await state()).title === "全手順", await hashNow());

  // 初期状態設定への移動と下書き保持
  await open("#/new?group=tmp-g2&from=%2Fgroup%2Ftmp-g2");
  await setField("[data-role=name]", "保持テスト");
  await key("R");
  await key("prime");
  await setField("[data-role=comment]", "メモ\n2行");
  await click("[data-role=status]");
  await click("[data-role=initial-link]");
  await wait();
  s = await state();
  check("4-4 初期状態設定へ移動(確認なし・登録中は initial/new)", s.title === "初期状態設定" && s.hash.startsWith("#/initial/new?ret=") && !(await visible("[data-role=leave-confirm]")), s.hash);
  check("4-4 新規登録中の仮のID(new)を保存済みIDとして扱わない", (await sm("m=>m.getAlgorithm('new')")) === null && (await sm("m=>m.countAlgorithms()")) === 12);
  check("4-4 初期状態設定の戻る先=元のフォーム", (await backHref()) === "#/new?group=tmp-g2&from=%2Fgroup%2Ftmp-g2", await backHref());
  await click("[data-role=back]");
  await wait();
  check("4-4 初期状態から戻っても下書き(全項目)を保持", (await val("[data-role=name]")) === "保持テスト" && (await cmd()) === "R'" && (await val("[data-role=comment]")) === "メモ\n2行" && (await text("[data-role=status]")) === "練習中" && (await val("[data-role=group]")) === "tmp-g2", `${await val("[data-role=name]")}/${await cmd()}`);
  await click("[data-role=cancel]");
  check("4-4 戻った後も未保存変更として扱われる", await visible("[data-role=leave-confirm]"));
  await click("[data-role=discard]");
  await wait();
  await open("#/edit/tmp-a1?from=%2Fall");
  await setField("[data-role=name]", "編集中保持");
  await click("[data-role=initial-link]");
  await wait();
  check("4-4 編集中の初期状態設定への移動(手順IDを引き継ぎ)", (await hashNow()).startsWith("#/initial/tmp-a1?ret=") && (await backHref()) === "#/edit/tmp-a1?from=%2Fall", await backHref());
  await click("[data-role=back]");
  await wait();
  check("4-4 編集中の下書きを保持", (await val("[data-role=name]")) === "編集中保持");
  await click("[data-role=initial-link]");
  await wait();
  await click(".app-name");
  await wait();
  check("4-4(4-6で更新) 初期状態からホームへ離れるときは手順の下書き破棄の確認を表示", (await visible("[data-role=leave-confirm]")) && (await state()).title === "初期状態設定");
  await click("[data-role=discard]");
  await wait();
  await go("#/edit/tmp-a1?from=%2Fall");
  check("4-4 初期状態から他画面へ離れた場合は下書きを保持しない", (await val("[data-role=name]")) === "OLL 手順A");
  await go("#/initial/tmp-a1?ret=http%3A%2F%2Fevil.example");
  check("4-4 不正な ret は既定の戻り先", (await backHref()) === "#/all");

  // 登録と一覧・件数への反映
  await open("#/new?group=tmp-g2&from=%2Fgroup%2Ftmp-g2");
  const orig = "R\u3000U\u3000R\u2019\u3000U\u2019\nF2";
  await setField("[data-role=name]", "  新規テスト  ");
  await setField("[data-role=command]", orig);
  await setField("[data-role=comment]", "メモ\n改行あり");
  await click("[data-role=status]");
  check("4-4 入力中は一覧・件数に反映されない", (await sm("m=>m.countAlgorithms()")) === 12 && (await sm("m=>m.listGroups().find(g=>g.id==='tmp-g2').count")) === 3);
  await click("[data-role=save]");
  await wait();
  s = await state();
  check("4-4 新規保存後は遷移元(グループ別一覧)へ戻る", s.title === "PLL" && s.hash === "#/group/tmp-g2", s.hash);
  all = await algos();
  const added = all.find((a) => a.name === "新規テスト");
  check("4-4 新規保存: グループ別一覧の件数・表示内容(前後空白除去・原文保持・手数・状況)", (await text("[data-role=summary]")) === "所属手順 4件" && !!added && added.command === orig && added.moves === "5手" && added.status === "練習中", JSON.stringify(added));
  check("4-4 新規保存: 一意のIDを割当(仮のID 'new' ではない)", !!added && /^a-[A-Za-z0-9-]+$/.test(added.id) && new Set(all.map((a) => a.id)).size === all.length);
  const stored = await sm(`m=>m.getAlgorithm(${JSON.stringify(added?.id)})`);
  check("4-4 コメント(改行)・初期状態(自動生成)を保持", stored.comment === "メモ\n改行あり" && stored.initial.mode === "auto" && stored.initial.command === "" && stored.initial.colors === null);
  await go("#/");
  const hc = await ev(`JSON.stringify([...document.querySelectorAll('.group-count')].map(e=>e.textContent))`).then(JSON.parse);
  check("4-4 ホームのグループ別件数・全手順数に反映", eq(hc, ["手順 4件", "手順 4件", "手順 3件", "手順 2件"]) && (await text("[data-role=all-count]")) === "13件 ›", JSON.stringify(hc));
  await go("#/all");
  check("4-4 全手順一覧では自由順の末尾に追加", (await ids()).at(-1) === added.id && (await text("[data-role=summary]")) === "全手順 13件");
  await click(`${rowSel(added.id)} [data-role=edit]`);
  await wait();
  check("4-4 一覧から編集を開き、登録内容(原文・コメント・状況)を再現", (await cmd()) === orig && (await val("[data-role=comment]")) === "メモ\n改行あり" && (await text("[data-role=status]")) === "練習中" && (await val("[data-role=name]")) === "新規テスト");

  // 編集保存（所属変更・件数・位置維持）
  await open("#/edit/tmp-a4?from=%2Fall");
  await setField("[data-role=name]", "F2L 1改");
  await setField("[data-role=group]", "tmp-g1");
  await setField("[data-role=command]", "U R U' R' F");
  await setField("[data-role=comment]", "追記");
  await click("[data-role=save]");
  await wait();
  all = await algos();
  const edited = all.find((a) => a.id === "tmp-a4");
  check("4-4 編集保存: 同じID・名前・グループ・手数・一覧位置を維持", (await hashNow()) === "#/all" && edited?.name === "F2L 1改" && edited.group === "OLL" && edited.moves === "5手" && all.length === 12 && all.findIndex((a) => a.id === "tmp-a4") === 3, JSON.stringify(edited));
  await go("#/");
  const hc2 = await ev(`JSON.stringify([...document.querySelectorAll('.group-count')].map(e=>e.textContent))`).then(JSON.parse);
  check("4-4 所属グループ変更で両グループの件数が変わる(OLL+1・F2L-1)", eq(hc2, ["手順 5件", "手順 3件", "手順 2件", "手順 2件"]), JSON.stringify(hc2));
  check("4-4 編集後のコメントを保持", (await sm("m=>m.getAlgorithm('tmp-a4').comment")) === "追記");

  // 習得状況を保存
  await open("#/edit/tmp-a3?from=%2Fall");
  await click("[data-role=status]");
  await click("[data-role=save]");
  await wait();
  check("4-4 編集で変更した習得状況は保存後に反映", (await algos()).find((a) => a.id === "tmp-a3").status === "練習中");

  // 削除
  await open("#/edit/tmp-a9?from=%2Fall");
  await click("[data-role=delete]");
  const dmsg = await text("[data-role=delete-confirm] .confirm-text");
  check("4-4 削除確認に手順名を表示・確認中は削除されない", (await visible("[data-role=delete-confirm]")) && dmsg.includes("PLL H") && (await sm("m=>m.countAlgorithms()")) === 12);
  await click("[data-role=cancel-delete]");
  check("4-4 削除のキャンセル", !(await visible("[data-role=delete-confirm]")) && (await sm("m=>m.countAlgorithms()")) === 12 && (await hashNow()).startsWith("#/edit/tmp-a9"));
  await click("[data-role=delete]");
  await click("[data-role=confirm-delete]");
  await wait();
  all = await algos();
  check("4-4 削除後は遷移元へ戻り一覧から消える", (await hashNow()) === "#/all" && all.length === 11 && !all.some((a) => a.id === "tmp-a9") && (await text("[data-role=summary]")) === "全手順 11件");
  await go("#/");
  const hc3 = await ev(`JSON.stringify([...document.querySelectorAll('.group-count')].map(e=>e.textContent))`).then(JSON.parse);
  check("4-4 削除後のホームの件数", eq(hc3, ["手順 4件", "手順 2件", "手順 3件", "手順 2件"]) && (await text("[data-role=all-count]")) === "11件 ›", JSON.stringify(hc3));

  // グループが0件
  await fresh();
  for (let i = 0; i < 4; i++) {
    await clickIn(".group-row", "[data-role=row-menu]");
    await wait();
    await clickIn(".group-row", "[data-role=delete]");
    await wait();
    await clickIn(".group-row", "[data-role=confirm-delete]");
    await wait();
  }
  await go("#/new");
  check("4-4 グループが0件: グループ作成が必要な旨を表示しホームへの移動を用意", (await text("[data-role=no-group]"))?.includes("グループの作成") && (await exists("[data-role=to-home]")) && !(await exists("[data-role=save]")));
  await click("[data-role=to-home]");
  await wait();
  check("4-4 グループ0件からホームへ移動", (await state()).title === "ホーム");

  // 長い入力・表示崩れ
  await open("#/new?group=tmp-g1&from=%2Fall");
  const longName = "あ".repeat(120) + "A".repeat(80);
  const longCmd = "RUR'U'".repeat(60);
  await setField("[data-role=name]", longName);
  await setField("[data-role=command]", longCmd);
  await setField("[data-role=comment]", "長いコメント".repeat(100));
  check("4-4 長い入力でも手数を正確に表示(240手)・横スクロールなし", (await checkText()).includes("240手") && (await noOverflow()), await checkText());
  const fi = await ev(`[...document.querySelector('[data-role=screen]').querySelectorAll('input,textarea,select,button,a,p')].every(e=>e.getBoundingClientRect().right<=document.documentElement.clientWidth+0.5)`);
  check("4-4 長い入力でも全要素が画面内", fi);
  const smallF = await ev(`[...document.querySelectorAll('[data-role=screen] .btn,[data-role=screen] .text-input')].filter(b=>b.offsetParent!==null&&b.getBoundingClientRect().height<(b.classList.contains('btn')?25.5:43.5)).length`);
  check("4-4 フォームとキーボードのタップ領域(ボタン26px以上・入力欄44px以上)", smallF === 0, String(smallF));
  const kbw = await ev(`[...document.querySelectorAll('.kbd-btn')].map(b=>b.getBoundingClientRect().width)`);
  check("4-4 キーボードボタンの幅が十分(40px以上)", kbw.every((w) => w >= 40), String(Math.min(...kbw)));
  await click("[data-role=save]");
  await wait();
  all = await algos();
  check("4-4 長い手順名・長いコマンドの保存と一覧表示(横スクロールなし)", all.some((a) => a.name === longName && a.command === longCmd && a.moves === "240手") && (await noOverflow()));
  await open("#/edit/tmp-a1?from=%2Fall");
  const shot4 = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(tmpdir(), "app-form.png"), Buffer.from(shot4.result.data, "base64"));
  check("4-4 編集画面の360px表示で横スクロールなし", (await noOverflow()));
  check("4-4 localStorageは保存データの1キーのみ(旧: 未使用)", await lsOnlyProd());

  // ===== STEP 4-4 修正: 項目順（画面タイトル→…→削除）と手数・入力チェック結果の表示 =====
  const FORM_ORDER = ["title", "name", "group", "command", "copy", "check", "keyboard", "comment", "status", "initial-link", "save", "cancel"].map((r) => `[data-role=${r}]`);
  await open("#/new?from=%2Fall");
  check("4-4修正 新規: 画面タイトル→手順名→グループ→コマンド→コピー→手数/チェック→キーボード→コメント→習得状況→初期状態→保存・キャンセル", await inOrder(FORM_ORDER));
  await open("#/edit/tmp-a1?from=%2Fall");
  check("4-4修正 編集: 上記の順序の最後に削除ボタン", await inOrder([...FORM_ORDER, "[data-role=delete]"]));
  check("4-4修正 保存とキャンセルが同じ行、削除はその後の別行", await ev(`(()=>{const r=n=>document.querySelector('[data-role='+n+']').getBoundingClientRect();return Math.abs(r('save').top-r('cancel').top)<2&&r('delete').top>r('save').bottom})()`));
  await open("#/new?from=%2Fall");
  check("4-4修正 手数・入力チェック: 未入力", (await checkText()) === "手数 0手 ／ コマンドが未入力です" && (await checkState()) === "empty", await checkText());
  await setField("[data-role=command]", "R U R' U'");
  check("4-4修正 手数・入力チェック: 正常(手数と問題なし)", (await checkText()) === "手数 4手 ／ 入力チェック: 問題なし" && (await checkState()) === "ok", await checkText());
  await setField("[data-role=command]", "R U Q");
  check("4-4修正 手数・入力チェック: エラー(件数と位置・文字)", (await checkText()).startsWith("手数 2手 ／ 入力エラー 1件: 1行5文字目「Q」") && (await checkState()) === "error", await checkText());
  check("4-4修正 手数・入力チェックの表示がコマンド入力・コピーの直下", await ev(`(()=>{const r=n=>document.querySelector('[data-role='+n+']').getBoundingClientRect();return r('check').top>=r('copy').bottom-1&&r('keyboard').top>=r('check').bottom-1})()`));
  }

  // ===== STEP 4-5: 3D再生画面 =====
  const waitCube = async (state = "ready", ms = 25000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if ((await ev(`document.querySelector('[data-role=cube-status]')?.dataset.state`)) === state) return true;
      await sleep(150);
    }
    return false;
  };
  const twistyCount = () => ev(`document.querySelectorAll('twisty-player').length`);
  // verification の readFaceColorMap と同じ方法（3Dオブジェクトのステッカー色を面ごとに集計）
  const faceColors = () =>
    ev(`(async()=>{const p=document.querySelector('twisty-player');if(!p)return null;const obj=await p.experimentalCurrentThreeJSPuzzleObject();
      const faces={U:new Map(),D:new Map(),F:new Map(),B:new Map(),R:new Map(),L:new Map()};obj.updateMatrixWorld(true);
      obj.traverse(node=>{if(!node.isMesh||!node.material)return;const ms=Array.isArray(node.material)?node.material:[node.material];const m=ms.find(i=>i&&i.color);if(!m)return;
        const hex='#'+m.color.getHexString();if(hex==='#000000')return;const e=node.matrixWorld&&node.matrixWorld.elements;if(!e)return;
        const x=e[12]||0,y=e[13]||0,z=e[14]||0;const mx=Math.max(Math.abs(x),Math.abs(y),Math.abs(z));if(mx<0.45)return;
        const near=v=>Math.abs(Math.abs(v)-mx)<0.0001;let f=null;if(near(y))f=y>0?'U':'D';else if(near(z))f=z>0?'F':'B';else if(near(x))f=x>0?'R':'L';if(!f)return;
        faces[f].set(hex,(faces[f].get(hex)||0)+1)});
      const out={};for(const [f,mp] of Object.entries(faces)){let best=null;for(const [h,c] of mp){if(!best||c>best.c)best={h,c}}out[f]=best?best.h:null}
      return JSON.stringify(out)})()`).then((v) => (v ? JSON.parse(v) : null));
  const EXPECTED_FACES = { U: "#00ff00", D: "#66aaff", F: "#ffffff", B: "#ffff00", R: "#ffcb00", L: "#ff0000" };
  const registeredStartState = (id) => ev(`(async()=>{const [{createInitialSetup,loadKpuzzle},{parseCommand},{expectedPlaybackPattern},store]=await Promise.all([import('/src/core/initial-state.js'),import('/src/core/notation.js'),import('/src/core/playback.js'),import('/src/data/store.js')]);const algorithm=store.getAlgorithm(${q(id)});const settings=store.getSettings();const parsed=parseCommand(algorithm.command);const setup=await createInitialSetup({startMethod:'registered',initial:algorithm.initial,orientation:settings.orientation,sequence:parsed.moves.map(move=>move.playback),kpuzzle:await loadKpuzzle()});const expected=await expectedPlaybackPattern('',setup.setupAlg);window.__registeredExpectedPattern=expected;const player=document.querySelector('twisty-player');const model=player.experimentalModel;const [actual,timeline,playing,indexer]=await Promise.all([model.currentPattern.get(),model.detailedTimelineInfo.get(),model.playingInfo.get(),model.indexer.get()]);return {setupOk:setup.ok,patternMatches:actual.isIdentical(expected),atStart:timeline.atStart,playing:playing.playing,total:indexer.numAnimatedLeaves(),method:document.querySelector('input[name=start-method]:checked')?.value}})()`);
  const orbit = () =>
    ev(`(async()=>{const p=document.querySelector('twisty-player');const o=await p.experimentalModel.twistySceneModel.orbitCoordinates.get();return JSON.stringify({lat:Math.round(o.latitude*100)/100,lon:Math.round(o.longitude*100)/100,dist:Math.round(o.distance*100)/100})})()`).then(JSON.parse);
  const noText = (t) => ev(`!document.body.innerText.includes(${JSON.stringify(t)})`);
  const allInside = () =>
    ev(`[...document.querySelector('[data-role=screen]').querySelectorAll('*')].filter(e=>e.offsetParent!==null||e.tagName==='TWISTY-PLAYER').every(e=>e.getBoundingClientRect().right<=document.documentElement.clientWidth+0.5)`);

  // 画面構成・読み込み
  await open("#/play/tmp-a1?from=%2Fall");
  const readyA1 = await waitCube();
  s = await state();
  check("4-5 3D再生画面へ遷移(手順名がタイトル・戻るあり)", s.title === "OLL 手順A" && !s.backHidden && (await backHref()) === "#/all", JSON.stringify(s));
  check("4-5 3D表示の準備完了(読み込み表示が消えtwisty-playerが1つ)", readyA1 && (await twistyCount()) === 1 && !(await visible("[data-role=cube-status]")));
  check(
    "4-5 画面構成の順序(タイトル→グループ等→3D→視点リセット→位置→コマンド→再生操作→速度→繰り返し→逆手順→開始方法)",
    await inOrder(["[data-role=title]", "[data-role=group-name]", "[data-role=cube-stage]", "[data-role=reset-view]", "[data-role=position]", "[data-role=command]", ".play-controls", ".play-speeds", "[data-role=loop]", "[data-role=reverse]", ".play-start"]),
  );
  check("4-5 グループ名・手数・習得状況を同じ行に表示", (await text("[data-role=group-name]")) === "OLL" && (await text("[data-role=move-count]")) === "7手" && (await text("[data-role=status]")) === "習得済", await ev(`JSON.stringify([...document.querySelectorAll('.play-meta > *')].map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.top),Math.round(r.bottom)]}))`));
  check("4-5 グループ名・手数・習得状況が同じ行に並ぶ", await ev(`(()=>{const r=n=>document.querySelector('[data-role='+n+']').getBoundingClientRect();const c=n=>(r(n).top+r(n).bottom)/2;return Math.abs(c('group-name')-c('move-count'))<6&&Math.abs(c('group-name')-c('status'))<6})()`));
  check("4-5 コメントは表示しない", (await noText("コメント例")) && (await noText("2行目")));
  check("4-5 コマンド原文と現在位置(0手)の表示", (await text("[data-role=command]")) === "R U R' U R U2 R'" && (await text("[data-role=position]")) === "現在位置: 0 / 7 手", await text("[data-role=position]"));
  check("4-5 3D表示領域は画面幅に収まる正方形で横スクロールなし", await ev(`(()=>{const r=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();return r.width<=document.documentElement.clientWidth&&Math.abs(r.width-r.height)<2&&r.width>=300})()`) && (await noOverflow()) && (await allInside()));
  check("4-5 twisty-playerが表示領域内に収まっている", await ev(`(()=>{const s=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();const p=document.querySelector('twisty-player').getBoundingClientRect();return p.width>0&&p.height>0&&p.left>=s.left-1&&p.right<=s.right+1&&p.top>=s.top-1&&p.bottom<=s.bottom+1})()`));
  const shot5 = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(tmpdir(), "app-play.png"), Buffer.from(shot5.result.data, "base64"));

  // 実際の描画結果の検証(STEP 4-5 不具合修正): canvasの実寸と、画面スクリーンショット上のピクセル色
  const canvasDims = () =>
    ev(`JSON.stringify([...(window.__roots||[])].flatMap(r=>[...r.querySelectorAll('canvas')]).filter(c=>c.isConnected).map(c=>({w:c.width,h:c.height,cw:c.clientWidth,ch:c.clientHeight})))`).then(JSON.parse);
  const stageShot = async () => {
    const r = await ev(`(()=>{const r=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();return JSON.stringify({x:r.left+window.scrollX,y:r.top+window.scrollY,width:r.width,height:r.height})})()`).then(JSON.parse);
    const shot = await send("Page.captureScreenshot", { format: "png", clip: { ...r, scale: 1 } });
    return shot.result.data;
  };
  const pixelStats = (b64) =>
    ev(`(async()=>{const img=new Image();img.src='data:image/png;base64,${b64}';await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const x=c.getContext('2d');x.drawImage(img,0,0);const d=x.getImageData(0,0,c.width,c.height).data;let green=0,orange=0,white=0,total=c.width*c.height;for(let i=0;i<d.length;i+=4){const r=d[i],g=d[i+1],b=d[i+2];if(g>200&&r<90&&b<90)green++;else if(r>200&&g>110&&g<200&&b<60)orange++;else if(r>235&&g>235&&b>235)white++}return JSON.stringify({green,orange,white,total})})()`).then(JSON.parse);
  const dims = await canvasDims();
  check("4-5 3Dのcanvasが実際に表示領域を持つ(高さ0でない・領域と同程度)", dims.length >= 1 && dims.every((d) => d.cw >= 300 && d.ch >= 300), JSON.stringify(dims));
  const shotA = await stageShot();
  const stats0 = await pixelStats(shotA);
  check("4-5 実際の描画結果に緑(U面)と橙(R面)が描かれている(スクリーンショットのピクセル)", stats0.green > 1500 && stats0.orange > 800, JSON.stringify(stats0));
  check("4-5 3D描画の外側(キューブ周囲)が全面白一色ではない", stats0.white < stats0.total * 0.97, JSON.stringify(stats0));

  // 3Dキューブの基本表示・初期方向
  const registeredStart0 = await registeredStartState("tmp-a1");
  check("4-5 再生画面の既定は登録初期状態で、実3Dへ反映し先頭停止", registeredStart0.setupOk && registeredStart0.method === "registered" && registeredStart0.patternMatches && registeredStart0.atStart && !registeredStart0.playing, registeredStart0);
  const registeredPlayback = await ev(`(async()=>{const p=document.querySelector('twisty-player');const {parseCommand}=await import('/src/core/notation.js');const parsed=parseCommand(document.querySelector('[data-role=command]').textContent);const m=p.experimentalModel;const [indexer,pattern,playing,timeline]=await Promise.all([m.indexer.get(),m.currentPattern.get(),m.playingInfo.get(),m.detailedTimelineInfo.get()]);return JSON.stringify({parsed:parsed.ok,playbackAlg:parsed.playbackAlg,moveCount:parsed.moveCount,playerMoves:indexer.numAnimatedLeaves(),leaves:Array.from({length:indexer.numAnimatedLeaves()},(_,i)=>indexer.getAnimLeaf(i).toString()),atStart:timeline.atStart,playing:playing.playing,initialMatches:pattern.isIdentical(window.__registeredExpectedPattern)})})()`).then(JSON.parse);
  check("4-5 保存コマンドは解析形・手数を維持し、TwistyPlayerは登録初期状態から開始", registeredPlayback.parsed && registeredPlayback.playbackAlg === "R U R' U R U2 R'"
    && registeredPlayback.moveCount === 7 && registeredPlayback.playerMoves === 7 && registeredPlayback.leaves.join(" ") === registeredPlayback.playbackAlg
    && registeredPlayback.atStart && !registeredPlayback.playing && registeredPlayback.initialMatches, registeredPlayback);
  await sleep(1500);
  const stableRegisteredStart = await registeredStartState("tmp-a1");
  check("4-5 1.5秒後も登録初期状態・位置・停止を維持(自動再生しない)", (await text("[data-role=position]")) === "現在位置: 0 / 7 手" && stableRegisteredStart.patternMatches && stableRegisteredStart.atStart && !stableRegisteredStart.playing, stableRegisteredStart);

  // 視点変更・視点リセット
  check("4-5 視点リセットは3D準備完了後に有効", await ev(`!document.querySelector('[data-role=reset-view]').disabled`));
  const orb0 = await orbit();
  // マウスによる実ドラッグ(以前はcanvasの高さが0だったため届かなかった。修正後は実際に視点が変わる)
  const dragBox = await ev(`(()=>{const r=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x, y: dragBox.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragBox.x, y: dragBox.y, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 10; i++) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x + i * 8, y: dragBox.y + i * 4, button: "left", buttons: 1 });
    await sleep(20);
  }
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dragBox.x + 80, y: dragBox.y + 40, button: "left", buttons: 0, clickCount: 1 });
  await sleep(500);
  const orbDrag = await orbit();
  check("4-5 マウスドラッグで視点が変わる(実入力)", !eq(orb0, orbDrag), `${JSON.stringify(orb0)} -> ${JSON.stringify(orbDrag)}`);
  check("4-5 ドラッグ後は描画結果が変化し、キューブは描画されたまま", (await stageShot()) !== shotA && (await pixelStats(await stageShot())).green > 300);
  await click("[data-role=reset-view]");
  await sleep(500);
  check("4-5 ドラッグ後に視点リセットで初期視点に戻る", eq(await orbit(), orb0));
  // プログラムからの視点リクエスト変更も併せて確認する
  await ev(`document.querySelector('twisty-player').experimentalModel.twistySceneModel.orbitCoordinatesRequest.set({latitude:10,longitude:-40,distance:6})`);
  await sleep(300);
  const orb1 = await orbit();
  check("4-5 視点リクエスト変更で視点が変わる", !eq(orb0, orb1), `${JSON.stringify(orb0)} -> ${JSON.stringify(orb1)}`);
  const afterViewChange = await registeredStartState("tmp-a1");
  check("4-5 視点変更後も登録初期状態・手数・位置は不変", afterViewChange.patternMatches && (await text("[data-role=position]")) === "現在位置: 0 / 7 手", afterViewChange);
  await click("[data-role=reset-view]");
  await sleep(500);
  const orb2 = await orbit();
  check("4-5 視点リセットで初期視点に戻る", eq(orb0, orb2), `${JSON.stringify(orb0)} / ${JSON.stringify(orb2)}`);
  await click("[data-role=reset-view]");
  await sleep(200);
  check("4-5 視点リセットを連続して押しても初期視点のまま", eq(await orbit(), orb0));

  // 再生操作UI（7-B/STEP 8）
  const ctrl = await ev(`JSON.stringify([...document.querySelectorAll('.play-controls button')].map(b=>({role:b.dataset.role,label:b.querySelector('.play-label').textContent,aria:b.getAttribute('aria-label'),disabled:b.disabled,h:Math.round(b.getBoundingClientRect().height),w:Math.round(b.getBoundingClientRect().width)})))`).then(JSON.parse);
  check("4-5 再生操作ボタンは4つを横一列(1手戻る/再生/1手進む/リセット)", eq(ctrl.map((c) => c.label), ["1手戻る", "再生", "1手進む", "リセット"]) && (await ev(`(()=>{const t=[...document.querySelectorAll('.play-controls button')].map(b=>Math.round(b.getBoundingClientRect().top));return t.every(x=>x===t[0])})()`)), JSON.stringify(ctrl));
  check("4-5 再生操作ボタンの高さ26px以上・幅44px以上・aria-label付き", ctrl.every((c) => c.h >= 25.5 && c.w >= 44 && c.aria.includes(c.label.replace("1手", "1手"))), JSON.stringify(ctrl));
  check("4-5 3D準備完了後は4つの再生操作が有効で、未実装表示を残さない", ctrl.every((c) => !c.disabled && !c.aria.includes("未実装")) && !(await text("[data-role=start-method-note]")).includes("STEP 8"));
  check("4-5 再生と一時停止は同じボタン(再生表示・data-playing=false)", ctrl[1].role === "play-pause" && (await ev(`document.querySelector('[data-role=play-pause]').dataset.playing`)) === "false" && (await ev(`document.querySelectorAll('[data-role=pause]').length`)) === 0);
  const playbackRunning = () => ev(`(async()=>(await document.querySelector('twisty-player').experimentalModel.playingInfo.get()).playing)()`);
  await click("[data-role=play-pause]");
  const playbackStarted = await waitUntil(playbackRunning, Boolean, "4-5 再生開始");
  await click("[data-role=play-pause]");
  const playbackPaused = (await waitUntil(playbackRunning, (playing) => !playing, "4-5 一時停止")) === false;
  await click("[data-role=step-forward]");
  const steppedOnce = await waitUntil(() => text("[data-role=position]"), (position) => position === "現在位置: 1 / 7 手", "4-5 1手進む完了");
  await click("[data-role=play-reset]");
  const resetPosition = await waitUntil(() => text("[data-role=position]"), (position) => position === "現在位置: 0 / 7 手", "4-5 リセット完了");
  const resetStart = await registeredStartState("tmp-a1");
  const playbackSync = playbackStarted && playbackPaused && steppedOnce
    && resetPosition === "現在位置: 0 / 7 手" && resetStart.patternMatches && resetStart.atStart && !resetStart.playing;
  check("4-5 再生・一時停止・1手進む・リセットが状態を同期", playbackSync,
    JSON.stringify({ playbackStarted, playbackPaused, steppedOnce, resetPosition, resetStart }));

  // 再生速度
  const speedTexts = await ev(`JSON.stringify([...document.querySelectorAll('.speed-btn')].map(b=>b.textContent))`).then(JSON.parse);
  const pressed = () => ev(`JSON.stringify([...document.querySelectorAll('.speed-btn')].filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.textContent))`).then(JSON.parse);
  check("4-5 再生速度は5種類(0.25/0.5/1/1.5/2倍)", eq(speedTexts, ["0.25倍", "0.5倍", "1倍", "1.5倍", "2倍"]), JSON.stringify(speedTexts));
  check("4-5 再生速度の初期値は1倍", eq(await pressed(), ["1倍"]));
  let speedOk = true;
  for (const v of ["0.25", "0.5", "1.5", "2", "1"]) {
    await click(`[data-role="speed-${v}"]`);
    if (!eq(await pressed(), [`${v}倍`])) speedOk = false;
  }
  check("4-5 再生速度を選択でき常に1つだけ選択状態", speedOk);
  check("4-5 再生速度ボタンの高さ26px以上", await ev(`[...document.querySelectorAll('.speed-btn')].every(b=>b.getBoundingClientRect().height>=25.5&&b.getBoundingClientRect().width>=40)`));

  // 繰り返し再生・逆手順再生
  const sw = (r) => ev(`document.querySelector('[data-role=${r}]').getAttribute('aria-checked')`);
  await ev(`(()=>{const button=document.querySelector('[data-role=reverse]');window.__reverseToggleTrace=[];button.addEventListener('click',()=>window.__reverseToggleTrace.push({checked:button.getAttribute('aria-checked'),disabled:button.disabled,time:performance.now()}));new MutationObserver(()=>window.__reverseToggleTrace.push({checked:button.getAttribute('aria-checked'),disabled:button.disabled,time:performance.now(),source:'mutation'})).observe(button,{attributes:true,attributeFilter:['aria-checked','disabled']});return true})()`);
  const playbackUiState = () => ev(`(async()=>{const p=document.querySelector('twisty-player');const model=p?.experimentalModel;const [playing,timeline]=model?await Promise.all([model.playingInfo.get(),model.detailedTimelineInfo.get()]):[null,null];return {cubeStatus:document.querySelector('[data-role=cube-status]')?.dataset.state??null,playerCount:document.querySelectorAll('twisty-player').length,loop:document.querySelector('[data-role=loop]')?.getAttribute('aria-checked')??null,reverse:document.querySelector('[data-role=reverse]')?.getAttribute('aria-checked')??null,reverseText:document.querySelector('[data-role=reverse]')?.textContent??null,reverseTrace:window.__reverseToggleTrace??[],startMethods:[...document.querySelectorAll('input[name=start-method]')].map(input=>({value:input.value,disabled:input.disabled,checked:input.checked})),controls:[...document.querySelectorAll('.play-controls button')].map(button=>({role:button.dataset.role,disabled:button.disabled})),note:document.querySelector('[data-role=start-method-note]')?.textContent??null,position:document.querySelector('[data-role=position]')?.textContent??null,enginePlaying:playing?.playing??null,atStart:timeline?.atStart??null,logs:window.__checkUiTrace?.pageErrors??[]}})()`);
  const waitForReverseReload = async (expected, label) => {
    await waitUntil(playbackUiState, (state) => state.startMethods.length === 3 && state.startMethods.some((input) => input.disabled), `${label} reload中の操作ロック`);
    return waitUntil(playbackUiState, (state) => state.reverse === expected && state.startMethods.length === 3
      && state.startMethods.every((input) => !input.disabled) && state.controls.every((control) => !control.disabled), `${label} reload完了`);
  };
  check("4-5 繰り返し再生・逆手順再生の初期値はOFF", (await sw("loop")) === "false" && (await sw("reverse")) === "false" && (await text("[data-role=loop]")) === "繰り返し再生: OFF" && (await text("[data-role=reverse]")) === "逆手順再生: OFF");
  await click("[data-role=loop]");
  await click("[data-role=reverse]");
  const reverseOnState = await waitForReverseReload("true", "逆再生ON");
  check("4-5 繰り返し再生・逆手順再生をONにできる", (await sw("loop")) === "true" && reverseOnState.reverse === "true" && (await text("[data-role=reverse]")) === "逆手順再生: ON");
  check("4-5 逆手順再生ONでもコマンド原文・保存データ・手数は不変", (await text("[data-role=command]")) === "R U R' U R U2 R'" && (await sm((m) => m.getAlgorithm("tmp-a1").command)) === "R U R' U R U2 R'" && (await text("[data-role=move-count]")) === "7手");
  await click("[data-role=loop]");
  await click("[data-role=reverse]");
  const reverseOffState = await waitForReverseReload("false", "逆再生OFF");
  check("4-5 繰り返し再生・逆手順再生をOFFへ戻せる", (await sw("loop")) === "false" && reverseOffState.reverse === "false" && (await text("[data-role=reverse]")) === "逆手順再生: OFF");
  check("4-5 ON/OFFボタンの高さ26px以上", await ev(`['loop','reverse'].every(r=>document.querySelector('[data-role='+r+']').getBoundingClientRect().height>=25.5)`));

  // 開始方法
  const startLabels = await ev(`JSON.stringify([...document.querySelectorAll('.start-option')].map(l=>l.textContent))`).then(JSON.parse);
  check("4-5 開始方法の3選択肢(完成状態から開始/完成状態で終了/登録済みの初期状態から開始)", startLabels.length === 3 && startLabels[0] === "完成状態から開始" && startLabels[1] === "完成状態で終了" && startLabels[2].startsWith("登録済みの初期状態から開始"), JSON.stringify(startLabels));
  const checkedStart = () => ev(`document.querySelector('input[name=start-method]:checked')?.value ?? null`);
  check("4-5 初期化後は登録初期状態が選択され開始方法3つを選べる", startLabels[2].includes("自動生成")
    && (await checkedStart()) === "registered" && await ev(`[...document.querySelectorAll('input[name=start-method]')].every(input=>!input.disabled)`), startLabels[2]);
  const waitStartSelection = (method, note) => waitUntil(
    () => ev(`(()=>({checked:document.querySelector('input[name=start-method]:checked')?.value,note:document.querySelector('[data-role=start-method-note]')?.textContent,enabled:[...document.querySelectorAll('input[name=start-method]')].every(input=>!input.disabled)}))()`),
    (state) => state.checked === method && state.note.includes(note) && state.enabled,
    `${method}開始方式の反映`,
  );
  await click("[data-role=start-solved-end]");
  await waitStartSelection("solved-end", "実際に再生する手順");
  const s1 = await checkedStart();
  await click("[data-role=start-solved-start]");
  await waitStartSelection("solved-start", "設定した初期方向");
  const s2 = await checkedStart();
  await click("[data-role=start-registered]");
  await waitStartSelection("registered", "登録済みの初期状態");
  const selectedRegisteredState = await registeredStartState("tmp-a1");
  check("4-5 開始方法を切り替えると停止して0手位置へ戻る", s1 === "solved-end" && s2 === "solved-start" && (await checkedStart()) === "registered"
    && (await text("[data-role=position]")) === "現在位置: 0 / 7 手" && selectedRegisteredState.patternMatches && selectedRegisteredState.atStart && !selectedRegisteredState.playing, selectedRegisteredState);
  check("4-5 開始方法の選択肢の高さ26px以上", await ev(`[...document.querySelectorAll('.start-option')].every(l=>l.getBoundingClientRect().height>=25.5)`));

  // 習得状況の変更と他画面への反映
  await ev(`(async()=>{window.__statusPatternBefore=await document.querySelector('twisty-player').experimentalModel.currentPattern.get();return true})()`);
  const statusPositionBefore = await text("[data-role=position]");
  const statusPlayerCountBefore = await twistyCount();
  const stSeq5 = [];
  for (let i = 0; i < 3; i++) {
    await click("[data-role=status]");
    stSeq5.push(await text("[data-role=status]"));
  }
  check("4-5 習得状況は未習→練習中→習得済→未習の循環(習得済から開始して3回)", eq(stSeq5, ["未習", "練習中", "習得済"]), JSON.stringify(stSeq5));
  await click("[data-role=status]");
  check("4-5 習得状況の色クラスが状態に追従", await ev(`document.querySelector('[data-role=status]').classList.contains('status-none')`));
  check("4-5 習得状況の変更は仮データ本体に即時反映", (await sm((m) => m.getAlgorithm("tmp-a1").status)) === 0);
  const statusPlaybackAfter = await ev(`(async()=>{const p=document.querySelector('twisty-player');return {patternUnchanged:window.__statusPatternBefore.isIdentical(await p.experimentalModel.currentPattern.get()),position:document.querySelector('[data-role=position]').textContent,playerCount:document.querySelectorAll('twisty-player').length}})()`);
  check("4-5 習得状況の変更後も3D・位置は不変", statusPlaybackAfter.patternUnchanged
    && statusPlaybackAfter.position === statusPositionBefore && statusPlaybackAfter.playerCount === statusPlayerCountBefore && statusPlaybackAfter.playerCount === 1, JSON.stringify({ statusPositionBefore, statusPlayerCountBefore, ...statusPlaybackAfter }));
  await click("[data-role=back]");
  await wait();
  check("4-5 習得状況の変更が全手順一覧に反映", (await algos()).find((a) => a.id === "tmp-a1")?.status === "未習");
  await go("#/group/tmp-g1");
  check("4-5 習得状況の変更がグループ別一覧に反映", (await algos()).find((a) => a.id === "tmp-a1")?.status === "未習");
  await click(`${rowSel("tmp-a1")} [data-role=status]`);
  await go("#/play/tmp-a1?from=%2Fgroup%2Ftmp-g1");
  check("4-5 一覧側の変更が3D再生画面に反映", (await text("[data-role=status]")) === "練習中");

  // 画面離脱時の3D関連リソース
  check("4-5 3D再生画面を開いている間はtwisty-playerが1つ", await waitCube().then(async (ok) => ok && (await twistyCount()) === 1));
  await click("[data-role=back]");
  await wait();
  check("4-5 画面を離れるとtwisty-playerが残らない", (await twistyCount()) === 0 && !(await exists("[data-role=cube-stage]")) && (await state()).title === "OLL");
  let repeatOk = true;
  const repeatLog = [];
  for (let i = 0; i < 4; i++) {
    await go(`#/play/tmp-a${(i % 3) + 1}?from=%2Fall`);
    const ok = await waitCube();
    const n = await twistyCount();
    await go("#/all");
    const m = await twistyCount();
    repeatLog.push(`${ok}/${n}/${m}`);
    if (!ok || n !== 1 || m !== 0) repeatOk = false;
  }
  check("4-5 3D再生画面への繰り返し遷移でtwisty-playerが重複・残留しない(4回)", repeatOk, repeatLog.join(","));
  await go("#/play/tmp-a2?from=%2Fall");
  await waitCube();
  await go("#/play/tmp-a3?from=%2Fall");
  await waitCube();
  const nextAlgorithmStart = await registeredStartState("tmp-a3");
  check("4-5 別手順の再生へ直接遷移しても登録初期状態を適用しplayerは1つ", (await twistyCount()) === 1 && (await state()).title === "PLL Ua" && (await text("[data-role=command]")) === "R U' R U R U R U' R' U' R2" && nextAlgorithmStart.setupOk && nextAlgorithmStart.method === "registered" && nextAlgorithmStart.patternMatches && nextAlgorithmStart.atStart && !nextAlgorithmStart.playing, nextAlgorithmStart);
  // 読み込み完了前に画面を離れても、3Dが残らず、エラーも出ない
  const logsBeforeRace = logs.length;
  await ev(`location.hash='#/play/tmp-a4?from=%2Fall'; true`);
  await go("#/all");
  await sleep(3000);
  check("4-5 3D読み込み完了前に画面を離れても3Dが残らずエラーも出ない", (await twistyCount()) === 0 && logs.length === logsBeforeRace, logs.slice(logsBeforeRace).join(" | "));
  await go("#/play/tmp-a4?from=%2Fall");
  check("4-5 離脱直後に同じ画面へ戻っても正常に表示される", (await waitCube()) && (await twistyCount()) === 1);
  await send("Page.reload");
  await sleep(700);
  check("4-5 再読み込み後も同じ画面・3D表示を復元", (await waitCube()) && (await state()).title === "F2L 1" && (await twistyCount()) === 1);

  // 他の画面で3Dを初期化しない
  const resourcesOf = (needle) => ev(`performance.getEntriesByType('resource').filter(e=>e.name.includes(${JSON.stringify(needle)})).length`);
  let noTwistyOnOthers = true;
  const otherScreenResources = [];
  for (const [title, h] of [["全手順", "#/all"], ["OLL", "#/group/tmp-g1"], ["手順の新規登録", "#/new"], ["手順の編集", "#/edit/tmp-a1"], ["設定", "#/settings"], ["ホーム", "#/"]]) {
    await open(h);
    const route = await waitUntil(state, (current) => current.hash === h && current.title === title, `cubing未読込確認画面 ${h}`);
    const resourceCount = await resourcesOf("cubing");
    const players = await twistyCount();
    if (resourceCount !== 0 || players !== 0) {
      noTwistyOnOthers = false;
      const resources = await ev("JSON.stringify(performance.getEntriesByType('resource').map(e=>e.name).filter(name=>name.toLowerCase().includes('cubing')))");
      otherScreenResources.push({ hash: h, title: route.title, resourceCount, players, resources });
    }
  }
  check("4-5 3D再生画面以外ではcubing.jsを読み込まず、3Dを初期化しない", noTwistyOnOthers, JSON.stringify(otherScreenResources));
  await open("#/edit/tmp-a1?from=%2Fall");
  await click("[data-role=initial-link]");
  const initialPreviewReady = await waitUntil(
    () => ev(`JSON.stringify({state:document.querySelector('[data-role=preview-status]')?.dataset.state,text:document.querySelector('[data-role=preview-status]')?.textContent,hash:location.hash,players:document.querySelectorAll('twisty-player').length,cubingResources:performance.getEntriesByType('resource').map(e=>e.name).filter(name=>name.toLowerCase().includes('cubing'))})`).then(JSON.parse),
    (value) => value.state === "ready",
    "初期状態画面のプレビュー準備",
  );
  check("4-5 初期状態画面だけはcubing.jsで3Dプレビューを表示", initialPreviewReady.state === "ready" && (await resourcesOf("cubing")) > 0 && (await twistyCount()) === 1);
  await go("#/settings");
  const previewPlayersAfterLeave = await waitUntil(twistyCount, (count) => count === 0, "初期状態画面離脱後のplayer破棄");
  check("4-5 初期状態画面を離れるとプレビューplayerを破棄", previewPlayersAfterLeave === 0);
  await go("#/play/tmp-a1");
  await waitCube();
  check("4-5 3D再生画面を開いたときにだけcubing.jsを読み込む", (await resourcesOf("cubing")) > 0);

  // 手順名・コマンド・手数・原文保持
  for (const [id, name, command, count] of [
    ["tmp-a5", "OLL 手順C 空白なし", "RUR'URU2R'", 7],
    ["tmp-a6", "PLL Ub（改行あり）", "R2 U R U R' U'\nR' U' R' U R'", 11],
    ["tmp-a12", "全角空白・曲線アポストロフィ", "R\u3000U\u3000R\u2019\u3000U\u2019", 4],
    ["tmp-a7", "F2L 2（全体回転あり）", "y' U' L' U L", 5],
    ["tmp-a8", "全体回転の確認", "x y z x' y' z' x2 y2 z2", 9],
    ["tmp-a9", "PLL H", "M2 U M2 U2 M2 U M2", 7],
  ]) {
    await go(`#/play/${id}`);
    const shown = await text("[data-role=command]");
    const tokens = await ev(`JSON.stringify([...document.querySelectorAll('.move-token')].map(s=>s.textContent))`).then(JSON.parse);
    const idx = await ev(`JSON.stringify([...document.querySelectorAll('.move-token')].map(s=>s.dataset.sourceIndex))`).then(JSON.parse);
    check(
      `4-5 ${name}: 原文(空白・改行・全角を含む)を保持し手数${count}・強調用の手の構造`,
      (await state()).title === name && shown === command && (await text("[data-role=move-count]")) === `${count}手` && (await text("[data-role=position]")) === `現在位置: 0 / ${count} 手` && tokens.length === count && eq(idx, tokens.map((_, i) => String(i))) && tokens.join("") === command.replace(/[\s\u3000]/g, ""),
      JSON.stringify({ shown, tokens }),
    );
  }
  await go("#/play/tmp-a6");
  check("4-5 改行を含むコマンドはpre-wrapで原文どおり表示", (await ev(`getComputedStyle(document.querySelector('[data-role=command]')).whiteSpace`)) === "pre-wrap");
  check("4-5 グループ名の表示(PLL)", (await text("[data-role=group-name]")) === "PLL");
  check("4-5 コマンドと保存データの原文が一致(表示用に変更しない)", (await sm((m) => m.getAlgorithm("tmp-a6").command)) === (await text("[data-role=command]")));
  await waitCube();

  // 長い手順名・長いコマンド
  await go("#/play/tmp-a11?from=%2Fall");
  await waitCube();
  check("4-5 長い手順名・空白なし長大コマンド(60手)でも横スクロールなし・全要素が画面内", (await noOverflow()) && (await allInside()) && (await text("[data-role=move-count]")) === "60手");
  check("4-5 長い手順名がタイトルで折り返され画面内", await ev(`document.querySelector('[data-role=title]').getBoundingClientRect().right<=document.documentElement.clientWidth+0.5`));
  const small5 = await ev(`[...document.querySelectorAll('[data-role=screen] .btn,[data-role=screen] .start-option')].filter(b=>b.getBoundingClientRect().height<25.5).length`);
  check("4-5 3D再生画面の全ボタンの高さが26px以上", small5 === 0, String(small5));
  const shot6 = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(tmpdir(), "app-play-long.png"), Buffer.from(shot6.result.data, "base64"));

  // 存在しない手順ID・削除済み
  await go("#/play/nonexistent");
  s = await state();
  check("4-5 存在しない手順ID: 案内表示・全手順へのリンク・3D/操作UIなし", s.title === "手順が見つかりません" && (await exists("[data-role=to-all]")) && (await twistyCount()) === 0 && !(await exists("[data-role=cube-stage]")) && !(await exists(".play-controls")), JSON.stringify(s));
  check("4-5 存在しない手順IDでも戻る先は既定(全手順)で横スクロールなし", (await backHref()) === "#/all" && (await noOverflow()));
  await click("[data-role=to-all]");
  await wait();
  check("4-5 案内から全手順へ戻れる", (await state()).title === "全手順");
  await sm((m) => (m.deleteAlgorithm("tmp-a2"), 1));
  await go("#/play/tmp-a2?from=%2Fall");
  check("4-5 削除済みの手順IDの3D再生は案内表示", (await state()).title === "手順が見つかりません" && (await twistyCount()) === 0);
  await go("#/play/%E0%A4%A");
  check("4-5 不正なエンコードのURLでも安全(画面が見つかりません)", (await state()).title === "画面が見つかりません" && (await twistyCount()) === 0);
  await open("#/play/%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E");
  check("4-5 手順IDにHTMLを含んでも解釈されない", (await state()).title === "手順が見つかりません" && !(await exists("img")));

  // 初期状態の設定方式の表示(開始方法の併記)
  await open("#/play/tmp-a3");
  await sm((m) => {
    const a = m.getAlgorithm("tmp-a3");
    m.updateAlgorithm("tmp-a3", { ...a, initial: { mode: "manual", command: "", colors: null } });
    return 1;
  });
  await go("#/all");
  await go("#/play/tmp-a3");
  check("4-5 登録済みの初期状態の設定方式(手動色指定)を開始方法に併記", (await ev(`document.querySelectorAll('.start-option')[2].textContent`)).includes("手動色指定"));

  // 3D読み込み失敗時の表示
  const logsBeforeBlock = logs.length;
  await send("Network.enable");
  await send("Network.setBlockedURLs", { urls: ["*cubing_twisty*", "*cubing/twisty*", "*twisty*"] });
  await fresh();
  await go("#/play/tmp-a1?from=%2Fall");
  const failed = await waitCube("error", 15000);
  const failureMessage = await text("[data-role=cube-status]");
  check("4-5 3D読み込み失敗時はエラー状態・案内を表示しplayerを残さない", failed
    && await ev(`!document.querySelector('[data-role=cube-status]').hidden`)
    && failureMessage.includes("初期化できませんでした") && failureMessage.includes("再読み込み")
    && (await twistyCount()) === 0, failureMessage);
  check("4-5 3D読み込み失敗時も手順情報・操作UI・戻るは使える", (await state()).title === "OLL 手順A" && (await text("[data-role=command]")) === "R U R' U R U2 R'" && (await exists(".play-controls")) && (await ev(`document.querySelector('[data-role=reset-view]').disabled`)) === true && (await noOverflow()));
  await click("[data-role=status]");
  check("4-5 3D読み込み失敗時も習得状況を変更できる", (await text("[data-role=status]")) === "未習");
  await send("Network.setBlockedURLs", { urls: [] });
  logs.length = logsBeforeBlock; // 通信遮断による意図したエラー表示（ブラウザのネットワークエラー）は除外する
  await fresh();
  await go("#/play/tmp-a1?from=%2Fall");
  check("4-5 遮断解除後は再び3D表示できる", await waitCube());

  // 回帰: 4-4 の保存・編集・削除が3D再生画面の追加後も動く
  await open("#/new?group=tmp-g1&from=%2Fall");
  await setField("[data-role=name]", "5回帰用");
  await key("R");
  await key("U");
  await key("prime");
  await click("[data-role=save]");
  await wait();
  const reg = (await algos()).find((a) => a.name === "5回帰用");
  check("4-5 回帰: 手順の新規登録→一覧→3D再生へ遷移できる", !!reg && reg.command === "R U'" && reg.moves === "2手");
  await click(`${rowSel(reg.id)} [data-role=algo-name]`);
  await wait();
  check("4-5 回帰: 登録した手順を3D再生で表示(手順名・手数・原文)", (await state()).title === "5回帰用" && (await text("[data-role=move-count]")) === "2手" && (await text("[data-role=command]")) === "R U'" && (await waitCube()));
  await click("[data-role=back]");
  await wait();
  await click(`${rowSel(reg.id)} [data-role=edit]`);
  await wait();
  await setField("[data-role=command]", "R U' F2");
  await click("[data-role=save]");
  await wait();
  await click(`${rowSel(reg.id)} [data-role=algo-name]`);
  await wait();
  check("4-5 回帰: 編集内容(コマンド・手数)が3D再生画面に反映", (await text("[data-role=command]")) === "R U' F2" && (await text("[data-role=move-count]")) === "3手");
  await click("[data-role=back]");
  await wait();
  await click(`${rowSel(reg.id)} [data-role=edit]`);
  await wait();
  await click("[data-role=delete]");
  await click("[data-role=confirm-delete]");
  await wait();
  await go(`#/play/${reg.id}`);
  check("4-5 回帰: 削除した手順の3D再生は案内表示", (await state()).title === "手順が見つかりません");
  check("4-5 localStorageは保存データの1キーのみ(旧: 未使用)", await lsOnlyProd());

  if (step45Only) {
    check("4-5 ブラウザーのコンソール/ページ例外なし", logs.length === 0, logs);
    break testSuites;
  }
  // ===== STEP 4-6: 初期状態設定画面 =====
  const HEXES = ["#ffffff", "#ffcb00", "#00ff00", "#ff0000", "#66aaff", "#ffff00"];
  const SOLVED6 = Array.from({ length: 54 }, (_, i) => [2, 3, 0, 1, 5, 4][Math.floor(i / 9)]);
  const netColors = () =>
    ev(`(()=>{const H=${JSON.stringify(HEXES)};const rgb=h=>'rgb('+parseInt(h.slice(1,3),16)+', '+parseInt(h.slice(3,5),16)+', '+parseInt(h.slice(5,7),16)+')';return JSON.stringify([...document.querySelectorAll('[data-role=net-cell]')].map(e=>H.map(rgb).indexOf(getComputedStyle(e).backgroundColor)))})()`).then(JSON.parse);
  const zoomColors = () =>
    ev(`(()=>{const H=${JSON.stringify(HEXES)};const rgb=h=>'rgb('+parseInt(h.slice(1,3),16)+', '+parseInt(h.slice(3,5),16)+', '+parseInt(h.slice(5,7),16)+')';return JSON.stringify([...document.querySelectorAll('[data-role=zoom-cell]')].map(e=>H.map(rgb).indexOf(getComputedStyle(e).backgroundColor)))})()`).then(JSON.parse);
  const setMode = (m) => click(`input[data-role=mode][value=${m}]`);
  const modeNow = () => ev(`document.querySelector('input[data-role=mode]:checked')?.value`);
  const cell = (i) => `[data-role=net-cell][data-index="${i}"]`;
  const pal = (c) => `[data-role=palette-color][data-color="${c}"]`;
  const applyDisabled = () => ev(`document.querySelector('[data-role=apply]').disabled`);
  const formModeText = () => text("[data-role=initial-mode]");
  const openInitialNew = async (name = "初期テスト") => {
    await open("#/new?from=%2Fall");
    if (name) await setField("[data-role=name]", name);
    await click("[data-role=initial-link]");
    await wait();
  };
  const openInitialEdit = async (id = "tmp-a1") => {
    await open(`#/edit/${id}?from=%2Fall`);
    await click("[data-role=initial-link]");
    await wait();
  };

  // 画面構成・初期値
  await openInitialNew();
  s = await state();
  check("4-6 新規登録フォームから初期状態設定へ遷移(タイトル・戻るあり・横スクロールなし)", s.title === "初期状態設定" && s.hash.startsWith("#/initial/new?ret=") && !s.backHidden && s.sw <= s.cw, JSON.stringify(s));
  check("4-6 戻る先=元の新規登録フォーム", (await backHref()) === "#/new?from=%2Fall", await backHref());
  check(
    "4-6 画面の順序(タイトル→手順名→設定方式→内容→3Dプレビュー→反映/キャンセル)",
    await inOrder(["[data-role=title]", "[data-role=target-name]", "[data-role=mode-set]", "[data-role=panel-auto]", "[data-role=preview]", "[data-role=apply]", "[data-role=cancel]"]),
  );
  check("4-6 対象の手順名を表示", (await text("[data-role=target-name]")) === "対象の手順: 初期テスト", await text("[data-role=target-name]"));
  const modeLabels = await ev(`JSON.stringify([...document.querySelectorAll('.mode-option')].map(l=>l.textContent))`).then(JSON.parse);
  check("4-6 設定方式は3つのラジオ(自動生成/コマンド指定/手動色指定)", eq(modeLabels, ["自動生成", "コマンド指定", "手動色指定"]) && (await ev(`document.querySelectorAll('input[data-role=mode][type=radio]').length`)) === 3, JSON.stringify(modeLabels));
  check("4-6 新規登録の初期値は自動生成・自動生成の説明のみ表示(他の内容は非表示)", (await modeNow()) === "auto" && (await visible("[data-role=panel-auto]")) && !(await ev(`!document.querySelector('[data-role=panel-command]').hidden`)) && !(await ev(`!document.querySelector('[data-role=panel-manual]').hidden`)) && (await text("[data-role=panel-auto]")).includes("完成状態になる初期状態"));
  check("4-6 自動生成では内部の生成コマンドを表示しない・入力欄もない", (await ev(`document.querySelector('[data-role=panel-auto]').querySelectorAll('textarea,input,button').length`)) === 0);
  check("4-6 反映ボタンは自動生成で有効", !(await applyDisabled()));
  const previewState = () => ev(`JSON.stringify({state:document.querySelector('[data-role=preview-status]')?.dataset.state,text:document.querySelector('[data-role=preview-status]')?.textContent,mode:document.querySelector('input[name=initial-mode]:checked')?.value,command:document.querySelector('[data-role=command]')?.value??null,previewPlayers:document.querySelectorAll('.initial-preview-stage twisty-player').length})`).then(JSON.parse);
  const readyPreview = await waitUntil(previewState, (value) => value.state === "ready", "初期状態3D preview");
  check("4-6 初期状態を検証し、寸法のある3Dプレビューを表示", readyPreview.state === "ready"
    && await ev(`(()=>{const s=document.querySelector('.initial-preview-stage').getBoundingClientRect();const p=document.querySelector('.initial-preview-stage twisty-player')?.getBoundingClientRect();return !!p&&s.width>0&&s.height>0&&p.width>0&&p.height>0})()`));
  check("4-6 設定方式の高さ26px以上", await ev(`[...document.querySelectorAll('.mode-option')].every(l=>l.getBoundingClientRect().height>=25.5)`));
  const initialShot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(tmpdir(), "app-initial-auto.png"), Buffer.from(initialShot.result.data, "base64"));

  // コマンド指定
  await setMode("command");
  check("4-6 コマンド指定に切り替えると該当内容のみ表示", (await modeNow()) === "command" && (await visible("[data-role=panel-command]")) && (await ev(`document.querySelector('[data-role=panel-auto]').hidden`)) && (await ev(`document.querySelector('[data-role=panel-manual]').hidden`)));
  check("4-6 コマンド指定の初期表示: 空欄=完成状態・手数0手・反映可", (await checkText()).startsWith("手数 0手") && (await checkState()) === "empty" && !(await applyDisabled()), await checkText());
  check("4-6 コマンド指定の画面順(コマンド→手数/チェック→キーボード→プレビュー→反映)", await inOrder(["[data-role=initial-command]", "[data-role=check]", "[data-role=keyboard]", "[data-role=preview]", "[data-role=apply]"]));
  const keyLabels = await ev(`JSON.stringify([...document.querySelectorAll('[data-role=panel-command] [data-role=key]')].map(b=>b.textContent))`).then(JSON.parse);
  check("4-6 専用キーボードは22ボタン(R L F U D B / r l f u d b / M E S x y z / ' 2 改行 削除)", eq(keyLabels, ["R", "L", "F", "U", "D", "B", "r", "l", "f", "u", "d", "b", "M", "E", "S", "x", "y", "z", "'", "2", "改行", "削除"]), JSON.stringify(keyLabels));
  check("4-6 キーボードのタップ領域(高さ26px以上・幅40px以上)", await ev(`[...document.querySelectorAll('[data-role=panel-command] .kbd-btn')].every(b=>b.getBoundingClientRect().height>=25.5&&b.getBoundingClientRect().width>=40)`));
  check("4-6 空欄では修飾キー(' と 2)が無効", await ev(`['prime','2'].every(k=>document.querySelector('[data-key='+JSON.stringify(k)+']').disabled)`));
  await key("R");
  await key("prime");
  await key("U");
  await key("2");
  await key("newline");
  await key("F");
  check("4-6 キーボード入力: R ' U 2 改行 F → \"R' U2\\nF\"(区切りの空白・改行)", (await val("[data-role=initial-command]")) === "R' U2\nF" && (await checkText()).includes("3手") && (await checkState()) === "ok", await val("[data-role=initial-command]"));
  await key("delete");
  await key("delete");
  const afterFinalMove = await val("[data-role=initial-command]");
  await ev(`(()=>{const e=document.querySelector('[data-role=initial-command]');e.focus({preventScroll:true});const p=e.value.indexOf('\\n');e.setSelectionRange(p,p);return true})()`);
  await key("delete");
  check("6-3 caretが改行後なら越えず、改行前なら同じ行の1手だけ削除", afterFinalMove === "R' U2\n" && (await val("[data-role=initial-command]")) === "R'\n", JSON.stringify({ afterFinalMove, afterPreviousMove: await val("[data-role=initial-command]") }));
  await setField("[data-role=initial-command]", "R\u3000U\u3000R\u2019\u3000U\u2019\nF2");
  check("4-6 全角空白・曲線アポストロフィ・改行を含む原文を受理(5手)し原文を変更しない", (await checkText()).includes("5手") && (await checkState()) === "ok" && (await val("[data-role=initial-command]")) === "R\u3000U\u3000R\u2019\u3000U\u2019\nF2" && !(await applyDisabled()), await checkText());
  await setField("[data-role=initial-command]", "R X U");
  check("4-6 不正なコマンド: エラー表示・反映ボタン無効・理由を表示", (await checkState()) === "error" && (await checkText()).includes("「X」") && (await applyDisabled()) && (await shown("[data-role=apply-error]")), await checkText());
  await click("[data-role=apply]");
  await wait();
  check("4-6 無効な反映ボタンを押しても遷移しない", (await state()).title === "初期状態設定");
  await setField("[data-role=initial-command]", "");
  check("4-6 空のコマンドは完成状態として反映可能", !(await applyDisabled()) && !(await shown("[data-role=apply-error]")));
  await setField("[data-role=initial-command]", "R U R' U'");

  // 手動色指定
  await setMode("manual");
  check("4-6 手動色指定に切り替えると該当内容のみ表示", (await visible("[data-role=panel-manual]")) && (await ev(`document.querySelector('[data-role=panel-command]').hidden`)) && (await ev(`document.querySelector('[data-role=panel-auto]').hidden`)));
  check("4-6 切り替えてもコマンド入力を保持", await setMode("command").then(async () => (await val("[data-role=initial-command]")) === "R U R' U'" && (await checkText()).includes("4手")));
  await setMode("manual");
  check("4-6 手動色指定の画面順(パレット→展開図→枚数→拡大編集→プレビュー→反映)", await inOrder(["[data-role=palette]", "[data-role=net]", "[data-role=counts]", "[data-role=zoom-tabs]", "[data-role=zoom]", "[data-role=preview]", "[data-role=apply]"]));
  check("4-6 展開図は54マス・編集可能48・センター固定6", (await ev(`document.querySelectorAll('[data-role=net-cell]').length`)) === 54 && (await ev(`document.querySelectorAll('[data-role=net-cell]:not(:disabled)').length`)) === 48 && eq(await ev(`JSON.stringify([...document.querySelectorAll('[data-role=net-cell]')].map((b,i)=>b.disabled?i:null).filter(v=>v!==null))`).then(JSON.parse), [4, 13, 22, 31, 40, 49]));
  const nc0 = await netColors();
  check("4-6 初期の色配置は完成状態(U緑・L赤・F白・R橙・B黄・D青)で面ごとに単色", eq(nc0, SOLVED6), JSON.stringify(nc0));
  check("4-6 初期方向の各面の色が3D(4-5)で検証済みの初期方向と一致", eq([2, 3, 0, 1, 5, 4].map((c) => HEXES[c]), [EXPECTED_FACES.U, EXPECTED_FACES.L, EXPECTED_FACES.F, EXPECTED_FACES.R, EXPECTED_FACES.B, EXPECTED_FACES.D]));
  const geo = await ev(`JSON.stringify([...document.querySelectorAll('[data-role=net-cell]')].map(b=>{const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]}))`).then(JSON.parse);
  const cx = (i) => geo[i][0];
  const cy = (i) => geo[i][1];
  const faceOf = { U: 4, L: 13, F: 22, R: 31, B: 40, D: 49 };
  check("4-6 展開図の配置(上段U・中段 L F R B・下段D。F の上がU、下がD)", Math.abs(cx(faceOf.U) - cx(faceOf.F)) < 2 && cy(faceOf.U) < cy(faceOf.F) - 20 && Math.abs(cx(faceOf.D) - cx(faceOf.F)) < 2 && cy(faceOf.D) > cy(faceOf.F) + 20 && cx(faceOf.L) < cx(faceOf.F) && cx(faceOf.F) < cx(faceOf.R) && cx(faceOf.R) < cx(faceOf.B) && [faceOf.L, faceOf.R, faceOf.B].every((i) => Math.abs(cy(i) - cy(faceOf.F)) < 2));
  let inFace = true;
  for (let f = 0; f < 6; f++) {
    for (let c = 0; c < 9; c++) {
      const i = f * 9 + c;
      const c4 = f * 9 + 4;
      if (Math.sign(Math.round(cx(i) - cx(c4))) !== (c % 3) - 1 || Math.sign(Math.round(cy(i) - cy(c4))) !== Math.floor(c / 3) - 1) inFace = false;
    }
  }
  check("4-6 各面の中のマス順は行*3+列(左上→右→下)で、面順は U L F R B D の内部配列順", inFace && eq(await ev(`JSON.stringify([...document.querySelectorAll('[data-role=net-cell]')].map(b=>b.dataset.index))`).then(JSON.parse), Array.from({ length: 54 }, (_, i) => String(i))));
  const centerLabels = await ev(`JSON.stringify([4,13,22,31,40,49].map(i=>document.querySelector('[data-role=net-cell][data-index="'+i+'"]').textContent))`).then(JSON.parse);
  check("4-6 センター表示は面の文字(U L F R B D)", eq(centerLabels, ["U", "L", "F", "R", "B", "D"]), JSON.stringify(centerLabels));
  check("4-6 パレットは6色・初期選択あり・選択中の色を表示", (await ev(`document.querySelectorAll('[data-role=palette-color]').length`)) === 6 && (await text("[data-role=selected-color]")) === "選択中の色: 白" && (await ev(`document.querySelectorAll('[data-role=palette-color][aria-pressed=true]').length`)) === 1);
  await click(pal(5));
  check("4-6 パレットの色を選ぶと選択中の色が変わる", (await text("[data-role=selected-color]")) === "選択中の色: 黄" && (await ev(`document.querySelector('[data-role=palette-color][data-color="5"]').getAttribute('aria-pressed')`)) === "true");
  check("4-6 パレットの高さ26px以上・幅40px以上", await ev(`[...document.querySelectorAll('[data-role=palette-color],[data-role=zoom-tab],[data-role=reset]')].every(b=>b.getBoundingClientRect().height>=25.5&&b.getBoundingClientRect().width>=40)`));
  const countsText = () => ev(`JSON.stringify([...document.querySelectorAll('[data-role=counts] li')].map(l=>l.textContent))`).then(JSON.parse);
  const countState = () => ev(`document.querySelector('[data-role=count-status]').dataset.state`);
  check("4-6 色ごとの枚数表示(初期はすべて9/9)", eq(await countsText(), ["白 9/9 ○", "橙 9/9 ○", "緑 9/9 ○", "赤 9/9 ○", "青 9/9 ○", "黄 9/9 ○"]), JSON.stringify(await countsText()));
  await waitUntil(countState, (value) => value === "ok", "手動色配置の物理検証");
  check("4-6 完成状態の色枚数と物理検証が正常なら反映可", !(await applyDisabled()) && (await text("[data-role=count-status]")).includes("物理的に成立する"));
  await click(cell(0)); // U1 を黄に
  const nc1 = await netColors();
  check("4-6 展開図のマスをタップして色を設定(U1=黄・他は不変)", nc1[0] === 5 && eq(nc1.slice(1), SOLVED6.slice(1)));
  check("4-6 枚数が変わる(緑8/9・黄10/9)・9枚でないと反映不可", eq((await countsText()).slice(2, 3).concat((await countsText()).slice(5)), ["緑 8/9 ×", "黄 10/9 ×"]) && (await applyDisabled()) && (await shown("[data-role=apply-error]")) && (await ev(`document.querySelector('[data-role=count-status]').dataset.state`)) === "error");
  check("4-6 拡大編集の対象面(U)に展開図の変更が同期", (await zoomColors())[0] === 5 && eq((await zoomColors()).slice(1), [2, 2, 2, 2, 2, 2, 2, 2]), JSON.stringify(await zoomColors()));
  await click(pal(0));
  await click('[data-role=zoom-cell][data-cell="1"]'); // 拡大編集で U2 を白に
  const nc2 = await netColors();
  check("4-6 拡大編集の変更が展開図へ同期(U2=白)", nc2[1] === 0 && (await zoomColors())[1] === 0);
  await click('[data-role=zoom-cell][data-cell="4"]'); // センター(無効)
  await click(cell(4));
  const nc3 = await netColors();
  check("4-6 センターは展開図・拡大編集のどちらでも変更できない", nc3[4] === 2 && (await ev(`document.querySelector('[data-role=zoom-cell][data-cell="4"]').disabled`)) && (await ev(`document.querySelector('[data-role=net-cell][data-index="4"]').disabled`)));
  await click('[data-role=zoom-tab][data-face="2"]'); // F面
  await click(pal(3));
  await click('[data-role=zoom-cell][data-cell="8"]'); // F9 を赤に
  const nc4 = await netColors();
  check("4-6 拡大編集の面切替(F)・F9=赤へ同期・展開図の他マスは不変", nc4[26] === 3 && (await zoomColors())[8] === 3 && nc4[0] === 5 && nc4[1] === 0 && (await ev(`document.querySelector('[data-role=zoom-tab][data-face="2"]').getAttribute('aria-pressed')`)) === "true");
  check("4-6 拡大編集のタップ領域は大きい(各マス44px以上)", await ev(`[...document.querySelectorAll('[data-role=zoom-cell]')].every(b=>b.getBoundingClientRect().height>=43.5&&b.getBoundingClientRect().width>=43.5)`));
  check("4-6 展開図のマス幅(小さいため拡大編集を併用)", (await ev(`document.querySelector('[data-role=net-cell]').getBoundingClientRect().width`)) >= 24);
  // 切替での保持
  await setMode("auto");
  check("4-6 色配置が不正でも使われていない設定方式(自動生成)なら反映可", !(await applyDisabled()));
  await setMode("command");
  await setMode("manual");
  const nc5 = await netColors();
  check("4-6 モード切替で手動色(編集済み)を保持", eq(nc5, nc4));
  check("4-6 手動色指定で枚数不一致のときは反映不可", await applyDisabled());
  await click("[data-role=reset]");
  await waitUntil(countState, (value) => value === "ok", "完成状態への復元後の物理検証");
  check("4-6 完成状態に戻すで初期の色配置・枚数に戻り反映可", eq(await netColors(), SOLVED6) && !(await applyDisabled()));
  const manualShot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(tmpdir(), "app-initial-manual.png"), Buffer.from(manualShot.result.data, "base64"));
  check("4-6 手動色指定の画面で横スクロールなし・全要素が画面内", (await noOverflow()) && (await allInside()));

  // 反映と下書き
  await setMode("command");
  await setField("[data-role=initial-command]", "R U");
  check("4-6 反映前は仮データ本体・件数に影響しない", (await sm("m=>m.countAlgorithms()")) === 12);
  await click("[data-role=apply]");
  await wait();
  check("4-6 設定を反映→元の新規登録フォームへ戻る・設定方式が更新される", (await hashNow()) === "#/new?from=%2Fall" && (await formModeText()) === "コマンド指定", `${await hashNow()}/${await formModeText()}`);
  check("4-6 反映後も手順の下書き(手順名)を保持し、仮データ本体は未変更", (await val("[data-role=name]")) === "初期テスト" && (await sm("m=>m.countAlgorithms()")) === 12);
  await click("[data-role=initial-link]");
  await wait();
  check("4-6 反映後に再度開くと反映済みの設定(コマンド指定・R U)を読み込む", (await modeNow()) === "command" && (await val("[data-role=initial-command]")) === "R U");
  await click("[data-role=back]");
  await wait();
  await setField("[data-role=group]", "tmp-g1");
  await setField("[data-role=command]", "R U R' U'");
  await click("[data-role=save]");
  await wait();
  const newId6 = (await algos()).find((a) => a.name === "初期テスト")?.id;
  const st6 = await sm(`m=>m.getAlgorithm(${JSON.stringify(newId6)}).initial`);
  check("4-6 手順の保存で初期状態(方式・コマンド・色=null)も保存される", eq(st6, { mode: "command", command: "R U", colors: null }), JSON.stringify(st6));
  await click(`${rowSel(newId6)} [data-role=edit]`);
  await wait();
  check("4-6 保存済み手順の編集画面に初期状態の方式が表示される", (await formModeText()) === "コマンド指定");
  await click("[data-role=initial-link]");
  await wait();
  check("4-6 保存済みの初期状態を初期状態設定画面へ読み込む(新規登録・編集どちらでも)", (await modeNow()) === "command" && (await val("[data-role=initial-command]")) === "R U" && (await visible("[data-role=panel-command]")) && (await text("[data-role=target-name]")) === "対象の手順: 初期テスト");
  check("4-6 編集中の戻る先は元の編集画面(IDと遷移元を保持)", (await backHref()) === `#/edit/${newId6}?from=%2Fall`, await backHref());

  // 手動色の保存・再読み込み
  await openInitialEdit("tmp-a2");
  await setMode("manual");
  await click(pal(0));
  await click(cell(0)); // U1=白
  await click(pal(2));
  await click(cell(18)); // F1=緑
  check("4-6 手動色: 色数が9枚ずつでも物理的に不正なら反映不可", (await countsText()).every((t) => t.includes("9/9")) && await applyDisabled()
    && (await text("[data-role=count-status]")).includes("物理的に不正"));
  await click("[data-role=reset]");
  await waitUntil(async () => !(await applyDisabled()), Boolean, "完成状態の物理検証");
  await click("[data-role=apply]");
  await wait();
  check("4-6 編集画面へ戻り手動色指定になる・保存までは仮データ本体を変更しない", (await formModeText()) === "手動色指定" && (await sm("m=>m.getAlgorithm('tmp-a2').initial.mode")) === "auto");
  await click("[data-role=save]");
  await wait();
  const manual6 = await sm("m=>m.getAlgorithm('tmp-a2').initial");
  const expManual = SOLVED6.slice();
  check("4-6 手動方式の既定完成状態はnullとして保存し、コマンドは空のまま", manual6.mode === "manual" && manual6.command === "" && manual6.colors === null, JSON.stringify(manual6));
  await go("#/edit/tmp-a2?from=%2Fall");
  await click("[data-role=initial-link]");
  await wait();
  check("4-6 保存済みの手動色を読み込む(方式・色配置・枚数)", (await modeNow()) === "manual" && eq(await netColors(), expManual) && (await countsText()).every((t) => t.includes("9/9")));
  // 保持: 手動色を持つ手順でコマンド指定へ切替・入力しても手動色を失わない
  await setMode("command");
  await setField("[data-role=initial-command]", "F");
  await setMode("manual");
  check("4-6 モードを切り替えても既定手動色とコマンドの両方を保持", eq(await netColors(), expManual) && (await ev(`document.querySelector('[data-role=initial-command]').value`)) === "F");
  await click("[data-role=cancel]");
  await click("[data-role=discard]");
  await wait();

  // キャンセル・破棄・未保存確認
  await openInitialEdit("tmp-a1");
  check("4-6 変更なしのキャンセルは確認なしで戻る", await click("[data-role=cancel]").then(async () => { await wait(); return (await hashNow()) === "#/edit/tmp-a1?from=%2Fall" && !(await visible("[data-role=leave-confirm]")); }));
  await click("[data-role=initial-link]");
  await wait();
  await setMode("command");
  await setField("[data-role=initial-command]", "R U R'");
  await click("[data-role=cancel]");
  check("4-6 変更ありのキャンセルは確認を表示(遷移しない)", (await visible("[data-role=leave-confirm]")) && (await state()).title === "初期状態設定" && (await text("[data-role=leave-text]")).includes("手順の入力内容は保持"), await text("[data-role=leave-text]"));
  await click("[data-role=keep-editing]");
  check("4-6 「編集を続ける」で入力を保持", !(await visible("[data-role=leave-confirm]")) && (await val("[data-role=initial-command]")) === "R U R'");
  await click("[data-role=cancel]");
  await click("[data-role=discard]");
  await wait();
  check("4-6 破棄して戻ると元の設定のまま(自動生成)・仮データ未変更", (await hashNow()) === "#/edit/tmp-a1?from=%2Fall" && (await formModeText()) === "自動生成" && (await sm("m=>m.getAlgorithm('tmp-a1').initial.mode")) === "auto");
  check("4-6 初期状態の破棄では手順の下書き全体は破棄されず、フォームは未変更扱い", !(await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`)));
  // 手順の下書きを保持した上での離脱確認
  await setField("[data-role=name]", "下書き保持確認");
  await click("[data-role=initial-link]");
  await wait();
  await setMode("manual");
  await click("[data-role=back]");
  await wait();
  check("4-6 ヘッダーの戻る(未反映の変更あり)で確認を表示し、フォームへ戻る旨を示す", (await visible("[data-role=leave-confirm]")) && (await state()).title === "初期状態設定" && (await text("[data-role=leave-text]")).includes("登録・編集画面へ戻ります"), await text("[data-role=leave-text]"));
  await click("[data-role=keep-editing]");
  await click(".app-name");
  await wait();
  check("4-6 ホームへ移動しようとすると、手順の下書きも破棄される旨の確認を表示", (await visible("[data-role=leave-confirm]")) && (await text("[data-role=leave-text]")).includes("手順の入力内容と、初期状態の未反映の変更が破棄"), await text("[data-role=leave-text]"));
  await click("[data-role=keep-editing]");
  check("4-6 未反映の変更ありではbeforeunload警告を出す", await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`));
  await ev("history.back(); true");
  await sleep(400);
  s = await state();
  check("4-6 ブラウザの戻るでも確認を表示し画面・入力を保持", s.title === "初期状態設定" && (await visible("[data-role=leave-confirm]")) && (await modeNow()) === "manual", JSON.stringify(s));
  await click("[data-role=discard]");
  await wait();
  check("4-6 ブラウザ戻る→確認→破棄でフォームへ戻り、手順の下書きは保持", (await hashNow()).startsWith("#/edit/tmp-a1") && (await val("[data-role=name]")) === "下書き保持確認" && (await formModeText()) === "自動生成", `${await hashNow()} ${await val("[data-role=name]")}`);
  // 反映後に手順編集をキャンセルすると仮データは変わらない
  await click("[data-role=initial-link]");
  await wait();
  await setMode("command");
  await setField("[data-role=initial-command]", "R");
  await click("[data-role=apply]");
  await wait();
  check("4-6 反映後はフォームに戻り未保存の変更として扱われる", (await formModeText()) === "コマンド指定" && (await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`)));
  await click("[data-role=cancel]");
  await click("[data-role=discard]");
  await wait();
  check("4-6 手順編集のキャンセル(破棄)で初期状態の変更も破棄され仮データ未変更", (await sm("m=>m.getAlgorithm('tmp-a1')")) .initial.mode === "auto" && (await sm("m=>m.getAlgorithm('tmp-a1').name")) === "OLL 手順A");
  // 手順名未入力
  await openInitialNew("");
  check("4-6 手順名が未入力のときは案内を表示", (await text("[data-role=target-name]")).includes("未入力"), await text("[data-role=target-name]"));
  // 反映してもフォームの変更なしなら未変更のまま
  await click("[data-role=apply]");
  await wait();
  check("4-6 変更せずに反映しても手順の下書きは変更なし扱い", !(await ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`)) && (await formModeText()) === "自動生成");

  // 不正なID・ret・直接URL・再読み込み
  await open("#/initial/tmp-a1?ret=http%3A%2F%2Fevil.example");
  check("4-6 不正なretは既定の戻り先(全手順)・下書きなしの案内を表示", (await backHref()) === "#/all" && (await exists("[data-role=no-session]")) && !(await exists("[data-role=apply]")) && (await text("[data-role=no-session]")).includes("見つかりません"));
  await open("#/initial/new");
  check("4-6 直接URL(new)は下書きなしの案内で安全", (await state()).title === "初期状態設定" && (await exists("[data-role=no-session]")) && (await backHref()) === "#/all");
  await open("#/initial/nonexistent?ret=%2Fedit%2Fnonexistent");
  check("4-6 存在しない手順IDでも安全(案内表示・戻るリンク)", (await exists("[data-role=no-session]")) && (await ev(`document.querySelector('[data-role=to-form]').getAttribute('href')`)) === "#/edit/nonexistent");
  await open("#/initial/%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E");
  check("4-6 手順IDにHTMLを含んでも解釈されない", (await exists("[data-role=no-session]")) && !(await exists("img")));
  await open("#/initial/%E0%A4%A");
  check("4-6 不正なエンコードのURLでも安全", (await state()).title === "画面が見つかりません");
  await openInitialEdit("tmp-a1");
  await go("#/initial/tmp-a1?ret=%2Fnew");
  check("4-6 retが対象IDと一致しない場合は既定の戻り先", (await backHref()) === "#/all");
  await openInitialEdit("tmp-a1");
  const keepHash = await hashNow();
  await send("Page.reload");
  await sleep(700);
  check("4-6 初期状態設定画面で再読み込みすると下書きは失われ、案内を表示(戻るリンクは元フォーム)", (await hashNow()) === keepHash && (await exists("[data-role=no-session]")) && (await ev(`document.querySelector('[data-role=to-form]').getAttribute('href')`)) === "#/edit/tmp-a1?from=%2Fall");
  await click("[data-role=to-form]");
  await wait();
  check("4-6 案内の戻るリンクで編集画面へ戻れる", (await state()).title === "手順の編集" && (await val("[data-role=name]")) === "OLL 手順A");

  // ストア側の検証(保存データの保護)
  check(
    "4-6 ストアはコマンド指定の不正なコマンドを保存させない",
    (await sm(`m=>{const a=m.getAlgorithm('tmp-a1');return !!m.validateAlgorithm({...a,initial:{mode:'command',command:'R X',colors:null}},'tmp-a1').errors.initial}`)) === true,
  );
  check(
    "4-6 ストアは各色9マスでない手動色・長さ不正・センター変更の配列を保存させない",
    (await sm(`m=>{const a=m.getAlgorithm('tmp-a1');const bad=Array.from({length:54},(_, i)=>[2,3,0,1,5,4][Math.floor(i/9)]);const c1=[...bad];c1[0]=5;const c2=bad.slice(0,53);const c3=[...bad];c3[4]=0;return [c1,c2,c3].map(c=>!!m.validateAlgorithm({...a,initial:{mode:'manual',command:'',colors:c}},'tmp-a1').errors.initial)}`)).every(Boolean),
  );
  check("4-6 ストアは正しい手動色・完成状態(null)・空のコマンド指定を受理", (await sm(`m=>{const a=m.getAlgorithm('tmp-a1');return [{mode:'manual',command:'',colors:null},{mode:'command',command:'',colors:null},{mode:'auto',command:'ここは検証しない',colors:null}].map(i=>m.validateAlgorithm({...a,initial:i},'tmp-a1').ok)}`)).every(Boolean));

  // 長い入力・360px
  await openInitialEdit("tmp-a1");
  await setMode("command");
  await setField("[data-role=initial-command]", "RUR'U'".repeat(60));
  check("4-6 長い空白なしコマンド(240手)でも手数を正確に表示・横スクロールなし・全要素が画面内", (await checkText()).includes("240手") && (await noOverflow()) && (await allInside()), await checkText());
  const small6 = await ev(`[...document.querySelectorAll('[data-role=screen] .btn,[data-role=screen] .text-input,[data-role=screen] .mode-option')].filter(b=>b.offsetParent!==null&&b.getBoundingClientRect().height<(b.classList.contains('text-input')?43.5:25.5)).length`);
  check("4-6 コマンド指定画面の全ボタン26px以上・入力欄44px以上のタップ領域", small6 === 0, String(small6));
  await openInitialNew("あ".repeat(120) + "A".repeat(80));
  check("4-6 長い手順名でも折り返され横スクロールなし", (await noOverflow()) && (await allInside()));

  // 検証済みの色配置定義との一致
  const defOf = (file, re) => readFileSync(new URL(file, import.meta.url), "utf8").match(re)?.[0].replace(/\r/g, "");
  const vp = "../../verification/cubing-basic-view/src/cubestate.js";
  const ap = "../src/core/cube-colors.js";
  const reFaces = /export const FACES = \[[^\]]*\];/;
  const reNet = /export const NET_LAYOUT = \{[^}]*\};/;
  const reColors = /export const COLOR_INFO = \[[\s\S]*?\n\];/;
  check(
    "4-6 色配置の定義(面の並び・展開図配置・色IDと色)が検証済みcubestate.jsと同一",
    !!defOf(ap, reFaces) && defOf(ap, reFaces) === defOf(vp, reFaces) && !!defOf(ap, reNet) && defOf(ap, reNet) === defOf(vp, reNet) && !!defOf(ap, reColors) && defOf(ap, reColors) === defOf(vp, reColors),
  );
  check("4-6 localStorageは保存データの1キーのみ(旧: 未使用)", await lsOnlyProd());

  // ===== STEP 4-7: 設定画面 =====
  const FACE_KEYS = ["U", "L", "F", "R", "B", "D"];
  const OPP = { 0: 5, 5: 0, 1: 3, 3: 1, 2: 4, 4: 2 }; // 白-黄 橙-赤 緑-青
  const rgbOf = (h) => `rgb(${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)})`;
  const topSel = (c) => `[data-role=top-color][data-color="${c}"]`;
  const frontSel = (c) => `[data-role=front-color][data-color="${c}"]`;
  const curColor = (role) => ev(`(()=>{const b=document.querySelectorAll('[data-role=${role}-color][aria-pressed=true]');return b.length===1?Number(b[0].dataset.color):-1})()`);
  const enabledFronts = () => ev(`JSON.stringify([...document.querySelectorAll('[data-role=front-color]:not(:disabled)')].map(b=>Number(b.dataset.color)))`).then(JSON.parse);
  const faceIds = () =>
    ev(`JSON.stringify([...document.querySelectorAll('[data-role=face-colors] li')].map(li=>getComputedStyle(li.querySelector('.face-swatch')).backgroundColor))`)
      .then(JSON.parse)
      .then((a) => a.map((c) => HEXES.map(rgbOf).indexOf(c)));
  const svgFills = () => ev(`JSON.stringify(Object.fromEntries([...document.querySelectorAll('.orientation-svg polygon')].map(p=>[p.dataset.face,p.getAttribute('fill')])))`).then(JSON.parse);
  const settingsNow = () => sm("m=>m.getSettings()");
  const dirtyWarn = () => ev(`(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`);
  const pick = async (t, f) => {
    await click(topSel(t));
    if (f !== undefined) await click(frontSel(f));
  };

  // 独立した方向の基準: 標準配色の完成状態(U白 L橙 F緑 R赤 B青 D黄)を全体回転 x / y / z で動かして得られる24通り
  const rx = (f) => ({ U: f.F, F: f.D, D: f.B, B: f.U, L: f.L, R: f.R });
  const ry = (f) => ({ U: f.U, D: f.D, L: f.F, F: f.R, R: f.B, B: f.L });
  const rz = (f) => ({ U: f.L, L: f.D, D: f.R, R: f.U, F: f.F, B: f.B });
  const keyOf = (f) => FACE_KEYS.map((k) => f[k]).join(",");
  const homeO = { U: 0, L: 1, F: 2, R: 3, B: 4, D: 5 };
  const oracle = new Map([[keyOf(homeO), homeO]]);
  for (const queue = [homeO]; queue.length; ) {
    const cur = queue.shift();
    for (const next of [rx(cur), ry(cur), rz(cur)]) {
      if (!oracle.has(keyOf(next))) {
        oracle.set(keyOf(next), next);
        queue.push(next);
      }
    }
  }
  const oracleByUF = new Map([...oracle.values()].map((f) => [`${f.U}-${f.F}`, FACE_KEYS.map((k) => f[k])]));

  // 画面遷移
  await fresh();
  await click("[data-role=settings]");
  await wait();
  s = await state();
  check("4-7 ホームのヘッダー設定ボタンから設定画面へ遷移(戻るあり・設定ボタン非表示・横スクロールなし)", s.title === "設定" && s.hash === "#/settings" && !s.backHidden && s.settingsHidden && s.sw <= s.cw, JSON.stringify(s));
  check("4-7 ホームから開いた場合の戻り先=ホーム", (await backHref()) === "#/");
  await click("[data-role=back]");
  await wait();
  check("4-7 戻るでホームへ戻る(確認なし)", (await state()).title === "ホーム" && !(await visible("[data-role=leave-confirm]")));
  await go("#/all");
  check("4-7 全手順一覧のヘッダー設定ボタンは遷移元を引き継ぐ", (await ev(`document.querySelector('[data-role=settings]').getAttribute('href')`)) === "#/settings?from=%2Fall");
  await click("[data-role=settings]");
  await wait();
  check("4-7 全手順一覧から開いた場合の戻り先=全手順一覧", (await state()).title === "設定" && (await backHref()) === "#/all", await backHref());
  await click("[data-role=back]");
  await wait();
  check("4-7 戻るで全手順一覧へ戻る", (await state()).title === "全手順");
  await go("#/group/tmp-g1");
  await click("[data-role=settings]");
  await wait();
  check("4-7 グループ別一覧から開いた場合の戻り先=そのグループ", (await backHref()) === "#/group/tmp-g1", await backHref());
  await click("[data-role=back]");
  await wait();
  check("4-7 戻るでグループ別一覧へ戻る", (await state()).title === "OLL");
  for (const [label, hash] of [
    ["直接URL", "#/settings"],
    ["外部URLのfrom", "#/settings?from=http%3A%2F%2Fevil.example"],
    ["新規登録画面のfrom(戻り先として不正)", "#/settings?from=%2Fnew"],
    ["編集画面のfrom(戻り先として不正)", "#/settings?from=%2Fedit%2Ftmp-a1"],
    ["//で始まるfrom", "#/settings?from=%2F%2Fevil.example"],
    ["空のfrom", "#/settings?from="],
  ]) {
    await open(hash);
    check(`4-7 ${label}はホームを戻り先にする`, (await state()).title === "設定" && (await backHref()) === "#/", await backHref());
  }

  // 画面構成
  await open("#/settings");
  check(
    "4-7 画面の順序(タイトル→初期方向→上面→正面→プレビュー→6面の色→初期設定に戻す→保存/キャンセル→バックアップ3ボタン)",
    await inOrder(["title", "orientation-section", "top", "front", "orientation-preview", "face-colors", "reset-settings", "save", "cancel", "backup-section", "backup-export", "backup-import", "backup-text", "app-info-section"].map((r) => `[data-role=${r}]`)),
  );
  check("4-7 保存とキャンセルが同じ行", await ev(`(()=>{const r=n=>document.querySelector('[data-role='+n+']').getBoundingClientRect();return Math.abs(r('save').top-r('cancel').top)<2})()`));

  // 既定の初期方向
  check("4-7 既定の初期方向: 上面=緑・正面=白", (await curColor("top")) === 2 && (await curColor("front")) === 0);
  check("4-7 既定の6面の色(U緑 L赤 F白 R橙 B黄 D青)がcube-colors.jsの初期方向と一致", eq(await faceIds(), [2, 3, 0, 1, 5, 4]));
  check("4-7 既定の6面の色がSTEP 3-2の検証済み初期方向(x y2)と一致", eq((await faceIds()).map((id) => HEXES[id]), FACE_KEYS.map((k) => EXPECTED_FACES[k])));
  check("4-7 6面の色を文字と色見本で表示(U..Dの順・面名・色名)", eq(await ev(`JSON.stringify([...document.querySelectorAll('[data-role=face-colors] li')].map(li=>li.textContent))`).then(JSON.parse), ["U（上）: 緑", "L（左）: 赤", "F（正面）: 白", "R（右）: 橙", "B（背面）: 黄", "D（下）: 青"]));
  check("4-7 方向の要約表示(上面・正面・右面)", (await text("[data-role=orientation-summary]")) === "上面: 緑 / 正面: 白 / 右面: 橙", await text("[data-role=orientation-summary]"));
  const fills0 = await svgFills();
  check("4-7 プレビュー(U・F・R)の色と文字", fills0.U === "#00ff00" && fills0.F === "#ffffff" && fills0.R === "#ffcb00" && (await ev(`[...document.querySelectorAll('.orientation-svg text')].map(t=>t.textContent).join('|')`)) === "U 緑|F 白|R 橙", JSON.stringify(fills0));
  check("4-7 保存済みの設定データは既定値", eq(await settingsNow(), { orientation: { top: 2, front: 0 } }));

  // 上面・正面の選択肢
  check("4-7 上面は6色すべて選択可能・選択中が1つ", (await ev(`document.querySelectorAll('[data-role=top-color]').length`)) === 6 && (await ev(`document.querySelectorAll('[data-role=top-color]:not(:disabled)').length`)) === 6 && (await ev(`document.querySelectorAll('[data-role=top-color][aria-pressed=true]').length`)) === 1);
  check("4-7 選択中の色を表示(「選択中: 緑」「選択中: 白」・ボタンに✓)", (await text("[data-role=top-current]")) === "選択中: 緑" && (await text("[data-role=front-current]")) === "選択中: 白" && (await text(topSel(2))) === "緑✓" && (await text(frontSel(0))) === "白✓");
  check("4-7 正面の選択可能は4色(上面=緑のとき 白・橙・赤・黄。同色の緑と反対色の青は無効)", eq(await enabledFronts(), [0, 1, 3, 5]) && (await ev(`document.querySelector('[data-role=front-color][data-color="2"]').disabled&&document.querySelector('[data-role=front-color][data-color="4"]').disabled`)));
  await click(frontSel(2));
  await click(frontSel(4));
  check("4-7 同色・反対色の正面は選択できない(選択中が変わらない)", (await curColor("front")) === 0);
  check("4-7 色選択のタップ領域(高さ26px以上・幅40px以上)", await ev(`[...document.querySelectorAll('[data-role=top-color],[data-role=front-color]')].every(b=>b.getBoundingClientRect().height>=25.5&&b.getBoundingClientRect().width>=40)`));
  let frontOk = true;
  for (let t = 0; t < 6; t++) {
    await click(topSel(t));
    const want = [0, 1, 2, 3, 4, 5].filter((c) => c !== t && c !== OPP[t]);
    const got = await enabledFronts();
    if (got.length !== 4 || !eq(got, want)) frontOk = false;
  }
  check("4-7 すべての上面の色で、正面の選択可能色が同色・反対色を除く4色", frontOk);

  // 上面変更時の正面
  await open("#/settings");
  await click(topSel(3)); // 赤: 現在の正面(白)は引き続き選択可能
  check("4-7 上面を変えても現在の正面が選択可能なら維持(上面=赤・正面=白)", (await curColor("top")) === 3 && (await curColor("front")) === 0);
  await click(topSel(5)); // 黄: 白は反対色
  check("4-7 現在の正面が選択不可になったら選択可能な最小の色IDへ自動変更(上面=黄・正面=橙)", (await curColor("top")) === 5 && (await curColor("front")) === 1 && eq(await enabledFronts(), [1, 2, 3, 4]));
  await open("#/settings");
  await click(topSel(0)); // 白: 現在の正面(白)は同色
  check("4-7 現在の正面が上面と同色になった場合も自動変更(上面=白・正面=橙)", (await curColor("top")) === 0 && (await curColor("front")) === 1);
  await click(frontSel(4));
  await click(topSel(2)); // 緑: 青は反対色
  check("4-7 正面=青で上面を緑にすると正面は選択可能な最小の色ID(白)へ自動変更", (await curColor("top")) === 2 && (await curColor("front")) === 0);
  await click(topSel(1)); // 橙: 現在の正面(橙以外)
  check("4-7 自動変更の後も常に有効な組み合わせ", (await enabledFronts()).includes(await curColor("front")));

  // 24通りの方向
  await open("#/settings");
  const seenKeys = [];
  let allMatch = true;
  let handed = true;
  for (let t = 0; t < 6; t++) {
    await click(topSel(t));
    for (const f of await enabledFronts()) {
      await click(frontSel(f));
      const ids = await faceIds();
      seenKeys.push(ids.join(","));
      if (!eq(ids, oracleByUF.get(`${t}-${f}`) ?? null)) allMatch = false;
      const fills = await svgFills();
      if (fills.U !== HEXES[ids[0]] || fills.F !== HEXES[ids[2]] || fills.R !== HEXES[ids[3]]) allMatch = false;
      if (ids[0] !== t || ids[2] !== f || OPP[ids[0]] !== ids[5] || OPP[ids[2]] !== ids[4] || OPP[ids[3]] !== ids[1]) handed = false;
    }
  }
  check("4-7 基準(標準配色を全体回転 x y z で動かした集合)は24通り", oracle.size === 24);
  check("4-7 基準: x y2 の結果がSTEP 3-2の初期方向(U緑 L赤 F白 R橙 B黄 D青)", eq(FACE_KEYS.map((k) => ry(ry(rx(homeO)))[k]), [2, 3, 0, 1, 5, 4]));
  check("4-7 設定できる方向は24通りで重複がない", seenKeys.length === 24 && new Set(seenKeys).size === 24, String(seenKeys.length));
  check("4-7 24通りすべてが基準と一致(6面の色・プレビューのU/F/R)", allMatch);
  check("4-7 24通りすべてで上面・正面が選択どおり、反対面が反対色", handed);
  const mirror = { U: 2, L: 1, F: 0, R: 3, B: 5, D: 4 }; // 既定の左右(L/R)だけを入れ替えた鏡像(物理的に不正)
  check("4-7 鏡像となる方向を生成しない(基準にも設定画面にも存在しない)", !oracle.has(keyOf(mirror)) && !seenKeys.includes(keyOf(mirror)));
  check("4-7 すべての方向で6面の色は6色すべてが1回ずつ", seenKeys.every((k) => new Set(k.split(",")).size === 6));

  // プレビューの更新
  await open("#/settings");
  await pick(0, 3); // 上面=白・正面=赤
  const exp03 = oracleByUF.get("0-3");
  check("4-7 選択に応じてリアルタイムに6面の色・要約・プレビューが更新(上面=白・正面=赤)", eq(await faceIds(), exp03) && (await text("[data-role=orientation-summary]")) === `上面: 白 / 正面: 赤 / 右面: ${["白", "橙", "緑", "赤", "青", "黄"][exp03[3]]}` && (await svgFills()).U === "#ffffff" && (await svgFills()).F === "#ff0000");
  check("4-7 プレビューは簡易表示でTwistyPlayer・canvasを使わず、cubing.jsも読み込まない", (await ev(`document.querySelectorAll('twisty-player,canvas').length`)) === 0 && (await resourcesOf("cubing")) === 0);

  // 初期設定に戻す・保存
  const before47 = await sm("m=>m.listAlgorithms().map(a=>m.getAlgorithm(a.id))");
  await click("[data-role=reset-settings]");
  check("4-7 初期設定に戻す→上面=緑・正面=白(6面も既定へ)", (await curColor("top")) === 2 && (await curColor("front")) === 0 && eq(await faceIds(), [2, 3, 0, 1, 5, 4]));
  check("4-7 初期設定に戻すだけでは保存されない", eq(await settingsNow(), { orientation: { top: 2, front: 0 } }) && (await state()).title === "設定");
  await pick(0, 3);
  check("4-7 保存前は設定データが変更されない", eq(await settingsNow(), { orientation: { top: 2, front: 0 } }));
  await click("[data-role=save]");
  await wait();
  check("4-7 保存でホーム(遷移元)へ戻る・確認なし", (await state()).title === "ホーム" && !(await visible("[data-role=leave-confirm]")));
  check("4-7 保存後に設定データが更新される", eq(await settingsNow(), { orientation: { top: 0, front: 3 } }));
  await go("#/settings");
  check("4-7 設定画面を再度開くと保存済みの設定を読み込む(上面=白・正面=赤)", (await curColor("top")) === 0 && (await curColor("front")) === 3 && eq(await faceIds(), exp03));
  await go("#/all");
  await click("[data-role=settings]");
  await wait();
  check("4-7 他の画面へ移動して再度開いても保存済みの設定を保持", (await curColor("top")) === 0 && (await curColor("front")) === 3);
  check("4-7 保存済みと同じ状態では離脱確認を表示しない(戻る)", await click("[data-role=back]").then(async () => { await wait(); return (await state()).title === "全手順" && !(await dirtyWarn()); }));

  // 初期設定に戻した後に保存
  await go("#/settings");
  await click("[data-role=reset-settings]");
  check("4-7 保存済みが既定でない場合、初期設定に戻しても保存済みは変わらない", eq(await settingsNow(), { orientation: { top: 0, front: 3 } }) && (await curColor("top")) === 2);
  await click("[data-role=cancel]");
  check("4-7 初期設定に戻した状態は未保存の変更として離脱確認を表示", await visible("[data-role=leave-confirm]"));
  await click("[data-role=keep-editing]");
  await click("[data-role=save]");
  await wait();
  check("4-7 初期設定に戻して保存すると既定値が保存される", eq(await settingsNow(), { orientation: { top: 2, front: 0 } }));

  // キャンセル・未保存変更
  await go("#/all");
  await click("[data-role=settings]");
  await wait();
  check("4-7 変更なしのキャンセルは確認なしで遷移元へ戻る", await click("[data-role=cancel]").then(async () => { await wait(); return (await state()).title === "全手順" && !(await visible("[data-role=leave-confirm]")); }));
  await click("[data-role=settings]");
  await wait();
  await pick(4, 0);
  check("4-7 変更ありのbeforeunload警告", await dirtyWarn());
  await click("[data-role=cancel]");
  check("4-7 変更ありのキャンセルは破棄確認を表示(遷移しない)", (await visible("[data-role=leave-confirm]")) && (await state()).title === "設定");
  await click("[data-role=keep-editing]");
  check("4-7 「編集を続ける」で入力を保持", !(await visible("[data-role=leave-confirm]")) && (await curColor("top")) === 4 && (await curColor("front")) === 0);
  await click("[data-role=back]");
  check("4-7 ヘッダーの戻るでも破棄確認を表示", (await visible("[data-role=leave-confirm]")) && (await state()).title === "設定");
  await click("[data-role=keep-editing]");
  await click(".app-name");
  check("4-7 アプリ名リンク(ホーム)でも破棄確認を表示", (await visible("[data-role=leave-confirm]")) && (await state()).title === "設定");
  await click("[data-role=keep-editing]");
  await ev("history.back(); true");
  await sleep(400);
  check("4-7 ブラウザの戻るでも確認を表示し画面・入力を保持", (await state()).title === "設定" && (await visible("[data-role=leave-confirm]")) && (await curColor("top")) === 4);
  await click("[data-role=keep-editing]");
  await click("[data-role=cancel]");
  await click("[data-role=discard]");
  await wait();
  check("4-7 破棄して遷移元(全手順一覧)へ戻る・設定データは未変更", (await state()).title === "全手順" && eq(await settingsNow(), { orientation: { top: 2, front: 0 } }));
  await click("[data-role=settings]");
  await wait();
  check("4-7 キャンセルで破棄した変更は再度開いても反映されない", (await curColor("top")) === 2 && (await curColor("front")) === 0);
  await pick(4, 0);
  await pick(2, 0);
  check("4-7 変更して保存済みと同じ状態に戻せば確認なしで戻れる", !(await dirtyWarn()) && (await click("[data-role=cancel]").then(async () => { await wait(); return (await state()).title === "全手順"; })));

  // バックアップ
  await open("#/settings");
  const bk = await ev(`JSON.stringify(['backup-export','backup-import','backup-text'].map(r=>{const b=document.querySelector('[data-role='+r+']');return [b.textContent,b.disabled]}))`).then(JSON.parse);
  check("4-7 バックアップの3操作(JSON出力・JSON復元・テキスト出力)が有効", eq(bk, [["JSONバックアップ出力", false], ["JSONバックアップ復元", false], ["テキスト出力", false]]), JSON.stringify(bk));
  const backupInput = await ev(`JSON.stringify({accept:document.querySelector('[data-role=backup-file]').accept,panelHidden:document.querySelector('[data-role=backup-restore-panel]').hidden,restoreDisabled:document.querySelector('[data-role=backup-restore-confirm]').disabled})`).then(JSON.parse);
  check("4-7 復元は閉じた初期状態でJSONファイルを受け付け、未検証中は確定不可", backupInput.accept.includes(".json") && backupInput.panelHidden && backupInput.restoreDisabled, JSON.stringify(backupInput));
  check("4-7 バックアップUI確認後も設定は未変更", (await state()).title === "設定" && !(await dirtyWarn()));
  check("4-7 初期方向は3D再生と初期状態へ適用され、登録手動色は全体回転すると明示", (await text("[data-role=apply-note]")).includes("3D再生と初期状態設定")
    && (await text("[data-role=apply-note]")).includes("全体回転で新しい方向へ合わせ"));

  // 登録済みデータ・3D再生は変更しない
  await open("#/all");
  const algosBefore = await sm("m=>m.listAlgorithms().map(a=>m.getAlgorithm(a.id))");
  await go("#/settings");
  await pick(1, 2);
  await click("[data-role=save]");
  await wait();
  check("4-7 初期方向保存後も手順原文・既定初期状態・登録数を維持", eq(await settingsNow(), { orientation: { top: 1, front: 2 } }) && eq(await sm("m=>m.listAlgorithms().map(a=>m.getAlgorithm(a.id))"), algosBefore) && eq(before47.length, algosBefore.length));
  await go("#/play/tmp-a1?from=%2Fall");
  const ready47 = await waitCube();
  const faces47 = await faceColors();
  const EXPECTED_FACES47 = { U: "#ffcb00", D: "#ff0000", F: "#00ff00", B: "#66aaff", R: "#ffffff", L: "#ffff00" };
  check("4-7 保存した初期方向(上面橙・正面緑)が3D再生へ反映", ready47 && eq(faces47, EXPECTED_FACES47), JSON.stringify(faces47));
  await go("#/settings");
  check("4-7 3D再生画面を経由しても保存済みの設定を保持", (await curColor("top")) === 1 && (await curColor("front")) === 2);

  // 設定データの検証(保存データの保護)
  check(
    "4-7 設定データは不正な方向(同色・反対色・範囲外・欠落)を保存させない",
    (await sm(`m=>{const bad=[{top:2,front:2},{top:2,front:4},{top:0,front:5},{top:6,front:0},{top:2,front:-1},{top:1.5,front:0},{top:2},null];return bad.map(o=>{const r=m.updateSettings({orientation:o});return r.ok})}`)).every((v) => v === false) && eq(await settingsNow(), { orientation: { top: 1, front: 2 } }),
  );
  check("4-7 設定データは24通りの正しい方向をすべて受理", (await sm(`m=>{let n=0;for(let t=0;t<6;t++)for(let f=0;f<6;f++){if(m.validateSettings({orientation:{top:t,front:f}}).ok)n++}return n}`)) === 24);
  check("4-7 設定データの取得は複製を返す(外部からの変更が混入しない)", (await sm(`m=>{const a=m.getSettings();a.orientation.top=5;return m.getSettings().orientation.top}`)) === 1);

  // 幅360px・他画面への影響
  await open("#/settings");
  check("4-7 幅360pxで横スクロールなし・全要素が画面内", (await noOverflow()) && (await allInside()));
  check("4-7 設定画面のボタンのタップ領域(通常ボタン高さ26px以上)", await ev(`[...document.querySelectorAll('[data-role=screen] .btn')].filter(b=>b.getBoundingClientRect().width>0).every(b=>b.getBoundingClientRect().height>=25.5&&b.getBoundingClientRect().width>=40)`));
  // アプリ情報(設定画面の最下部)。バージョンは package.json と一致すること
  const pkgVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  check("4-7 アプリ情報欄が設定画面の最下部にある", await ev(`(()=>{const s=document.querySelector('[data-role=app-info-section]');return !!s&&s.parentElement.lastElementChild===s&&s.querySelector('h2').textContent==='アプリ情報'})()`));
  check("4-7 アプリ名が「Cube アルゴリズム」と表示される", (await text("[data-role=app-info-name]")) === "Cube アルゴリズム");
  check("4-7 バージョン情報がpackage.jsonのversionと一致", (await text("[data-role=app-info-version]")) === pkgVersion && /^\d+\.\d+\.\d+/.test(pkgVersion), pkgVersion);
  check("4-7 登録済みコマンドは変更せず手動色配置だけ全体回転すると明示", (await text("[data-role=apply-note]")).includes("登録済みコマンドは変更しません") && (await text("[data-role=apply-note]")).includes("登録済みの手動色配置は全体回転"));
  const shot47 = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(tmpdir(), "app-settings.png"), Buffer.from(shot47.result.data, "base64"));
  await pick(0, 3);
  check("4-7 方向を変更した状態でも横スクロールなし", (await noOverflow()) && (await allInside()));
  await click("[data-role=cancel]");
  check("4-7 設定画面でcubing.jsを読み込まず3Dを初期化しない・localStorageは保存データの1キーのみ(旧: 未使用)", (await resourcesOf("cubing")) === 0 && (await twistyCount()) === 0 && (await lsOnlyProd()));
  await open("#/new?from=%2Fall");
  await setField("[data-role=name]", "設定画面の確認");
  await click("[data-role=initial-link]");
  await wait();
  check("4-7 手順登録・初期状態設定の下書き管理は従来どおり(設定画面追加後も初期状態設定へ遷移・保持)", (await state()).title === "初期状態設定" && (await hashNow()).startsWith("#/initial/new?ret="));
  await click("[data-role=back]");
  await wait();
  check("4-7 初期状態設定から戻っても手順の下書きを保持", (await val("[data-role=name]")) === "設定画面の確認");

  if (step46Through47Only) break testSuites;

  // ===== STEP 4-8: 画面遷移・スマートフォン表示の総合確認 =====
  const hashIs = async (h) => (await hashNow()) === h;
  const nav8 = async (sel) => {
    await click(sel);
    await wait();
  };
  const row8 = (id) => `.algo-row[data-id=${id}]`;

  // --- 全画面の画面遷移(実クリック) ---
  await fresh();
  const flow = {};
  flow.home = (await state()).title === "ホーム" && (await hashNow()) === "";
  await nav8("[data-role=link-all]");
  flow.all = (await hashIs("#/all")) && (await state()).title === "全手順";
  await clickIn(row8("tmp-a1"), "[data-role=algo-name]");
  await wait();
  flow.play = await hashIs("#/play/tmp-a1?from=%2Fall");
  await waitCube();
  await nav8("[data-role=back]");
  flow.playBack = (await hashIs("#/all")) && (await twistyCount()) === 0;
  await clickIn(row8("tmp-a1"), "[data-role=edit]");
  await wait();
  flow.edit = (await hashIs("#/edit/tmp-a1?from=%2Fall")) && (await state()).title === "手順の編集";
  await nav8("[data-role=initial-link]");
  flow.initial = (await state()).title === "初期状態設定" && (await hashNow()).startsWith("#/initial/tmp-a1?ret=");
  await nav8("[data-role=back]");
  flow.initialBack = await hashIs("#/edit/tmp-a1?from=%2Fall");
  await nav8("[data-role=back]");
  flow.editBack = await hashIs("#/all");
  await nav8("[data-role=settings]");
  flow.settings = (await hashIs("#/settings?from=%2Fall")) && (await state()).title === "設定" && (await state()).settingsHidden;
  await nav8("[data-role=back]");
  flow.settingsBack = await hashIs("#/all");
  await nav8("[data-role=add-algorithm]");
  flow.newFromAll = (await state()).title === "手順の新規登録" && (await backHref()) === "#/all";
  await nav8("[data-role=back]");
  await nav8(".app-name");
  flow.homeByName = (await hashNow()) === "#/" || (await hashNow()) === "";
  await nav8(".group-link");
  flow.group = (await hashNow()).startsWith("#/group/tmp-g1");
  await clickIn(row8("tmp-a2"), "[data-role=algo-name]");
  await wait();
  flow.playFromGroup = await hashIs("#/play/tmp-a2?from=%2Fgroup%2Ftmp-g1");
  await waitCube();
  await nav8("[data-role=back]");
  flow.playBackGroup = await hashIs("#/group/tmp-g1");
  await nav8("[data-role=settings]");
  flow.settingsFromGroup = await hashIs("#/settings?from=%2Fgroup%2Ftmp-g1");
  await nav8("[data-role=back]");
  flow.settingsBackGroup = await hashIs("#/group/tmp-g1");
  check("4-8 全画面の画面遷移(ホーム/全手順/グループ/3D再生/編集/初期状態/設定/新規登録の往復と戻り先)", Object.values(flow).every(Boolean), JSON.stringify(flow));
  // ブラウザの戻る・進む
  // ブラウザの戻る・進む(利用者操作を伴わないクリックは履歴に積まれないため、実マウス入力でクリックする)
  const realClick = async (sel, rowSelector) => {
    const p = await ev(`(()=>{const e=${rowSelector ? `document.querySelector(${q(rowSelector)})?.querySelector(${q(sel)})` : `document.querySelector(${q(sel)})`};if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", buttons: 0, clickCount: 1 });
    await wait();
  };
  await realClick(".app-name");
  const hb0 = await ev("location.hash+'|'+document.querySelector('.app-name').getAttribute('href')+'|'+history.length");
  await realClick("[data-role=link-all]");
  await realClick("[data-role=algo-name]", row8("tmp-a4"));
  await wait();
  await waitCube();
  const hbEntries = await ev("JSON.stringify(navigation.entries().slice(-5).map(e=>e.url.split('/').pop()))");
  await ev("history.back(); true");
  await sleep(300);
  const hb1 = (await hashNow()) === "#/all" && (await twistyCount()) === 0;
  await ev("history.back(); true");
  await sleep(300);
  const hb2href = await ev("location.href");
  const hb2 = (await ev("document.querySelector('[data-role=title]')?.textContent")) === "ホーム";
  await ev("history.forward(); true");
  await sleep(300);
  const hb3 = (await hashNow()) === "#/all";
  check("4-8 ブラウザの戻る・進むで画面が正しく切り替わり、3Dが残らない", hb1 && hb2 && hb3, `${hb1}/${hb2}/${hb3} ${hb2href} ${hb0} ${hbEntries}`);
  // 存在しない画面・不正URL
  await go("#/nothing");
  check("4-8 存在しない画面は案内表示でホームへ戻れる", (await state()).title === "画面が見つかりません" && (await exists("a[href='#/']")));

  // --- 仮データの整合性 ---
  await fresh();
  const di = await sm(`m=>{const g=m.listGroups();const a=m.listAlgorithms();const ids=a.map(x=>x.id);return {dup:new Set(ids).size!==ids.length,orphan:a.filter(x=>!g.some(y=>y.id===x.groupId)).length,sum:g.reduce((n,y)=>n+y.count,0),total:m.countAlgorithms(),len:a.length,invalid:a.filter(x=>!m.validateAlgorithm(x,x.id).ok).map(x=>x.id),statusBad:a.filter(x=>![0,1,2].includes(x.status)).length,groups:g.map(y=>[y.id,y.name,y.count])}}`);
  check("4-8 仮データ: ID重複なし・所属グループが存在・件数の合計が一致・全コマンドが有効・習得状況が範囲内", !di.dup && di.orphan === 0 && di.sum === di.total && di.total === di.len && di.invalid.length === 0 && di.statusBad === 0, JSON.stringify(di));
  const homeCounts8 = await ev(`JSON.stringify([...document.querySelectorAll('.group-row')].map(r=>[r.dataset.id,r.querySelector('.group-name').textContent,r.querySelector('.group-count').textContent]))`).then(JSON.parse);
  check("4-8 仮データ: ホームのグループ名・件数が仮データと一致", eq(homeCounts8, di.groups.map(([i, n, c]) => [i, n, `手順 ${c}件`])), JSON.stringify(homeCounts8));
  await go("#/all");
  const allRows = await algos();
  check("4-8 仮データ: 全手順一覧の件数・手順名・コマンドが仮データと一致", allRows.length === di.total && eq(allRows.map((a) => a.id), await sm(`m=>m.listAlgorithms().map(a=>a.id)`)) && eq(allRows.map((a) => a.command), await sm(`m=>m.listAlgorithms().map(a=>a.command)`)));
  let groupOk = true;
  for (const [gid, , cnt] of di.groups) {
    await go(`#/group/${gid}`);
    const rows = await algos();
    if (rows.length !== cnt || !eq(rows.map((a) => a.id), await sm(`m=>m.listAlgorithms({groupId:${JSON.stringify(gid)}}).map(a=>a.id)`))) groupOk = false;
  }
  check("4-8 仮データ: 各グループ別一覧の件数・内容が仮データと一致", groupOk);
  check("4-8 localStorageは保存データの1キーのみ(全画面を巡回後。旧: 未使用)", await lsOnlyProd());

  // --- 入力途中の下書き保持と未保存変更の離脱確認 ---
  await open("#/new?from=%2Fall");
  await setField("[data-role=name]", "総合確認用");
  await setField("[data-role=group]", "tmp-g2");
  await setField("[data-role=command]", "R U R' U'");
  await setField("[data-role=comment]", "総合確認のコメント");
  await nav8("[data-role=initial-link]");
  const onInit = (await state()).title === "初期状態設定";
  await nav8("[data-role=back]");
  check(
    "4-8 入力途中の下書き(手順名・グループ・コマンド・コメント)が初期状態設定との往復で保持される",
    onInit && (await val("[data-role=name]")) === "総合確認用" && (await val("[data-role=group]")) === "tmp-g2" && (await val("[data-role=command]")) === "R U R' U'" && (await val("[data-role=comment]")) === "総合確認のコメント",
  );
  check("4-8 入力途中でページ離脱(再読み込み・閉じる)すると警告が出る", await dirtyWarn());
  await nav8("[data-role=settings]");
  check("4-8 入力途中でヘッダーの設定へ移動しようとすると確認が表示され、画面・入力は維持される", (await visible("[data-role=leave-confirm]")) && (await hashNow()).startsWith("#/new") && (await val("[data-role=name]")) === "総合確認用");
  await nav8("[data-role=keep-editing]");
  check("4-8 「編集を続ける」で確認が閉じ、入力が保持される", !(await visible("[data-role=leave-confirm]")) && (await val("[data-role=command]")) === "R U R' U'");
  await nav8("[data-role=back]");
  check("4-8 入力途中で戻るを押しても確認が表示される", (await visible("[data-role=leave-confirm]")) && (await hashNow()).startsWith("#/new"));
  await nav8("[data-role=keep-editing]");
  await nav8("[data-role=save]");
  const saved8 = (await algos()).find((a) => a.name === "総合確認用");
  check("4-8 保存で全手順一覧へ戻り、入力内容(グループ・コマンド・手数)が一覧に反映される", (await hashNow()) === "#/all" && !!saved8 && saved8.group === "PLL" && saved8.command === "R U R' U'" && saved8.moves === "4手", JSON.stringify(saved8));
  check("4-8 保存後は離脱しても警告が出ない", !(await dirtyWarn()));
  // 保存した手順を3D再生
  await clickIn(row8(saved8.id), "[data-role=algo-name]");
  await wait();
  const ready8 = await waitCube();
  check("4-8 新規登録した手順を3D再生でき、コマンド原文・手数が表示される", ready8 && (await text("[data-role=command]")) === "R U R' U'" && (await text("[data-role=move-count]")) === "4手" && (await twistyCount()) === 1);
  // 変更なしでは確認なし
  await open("#/edit/tmp-a2?from=%2Fall");
  await nav8("[data-role=back]");
  check("4-8 編集画面を変更せず戻る場合は確認なしで移動", (await hashNow()) === "#/all");
  // 設定画面の離脱確認
  await open("#/settings?from=%2Fall");
  await pick(0, 3);
  await nav8("[data-role=back]");
  const sc1 = (await visible("[data-role=leave-confirm]")) && (await hashNow()).startsWith("#/settings");
  await nav8("[data-role=keep-editing]");
  const sc2 = !(await visible("[data-role=leave-confirm]")) && (await curColor("top")) === 0 && (await curColor("front")) === 3;
  await nav8(".app-name");
  const sc3 = (await visible("[data-role=leave-confirm]")) && (await hashNow()).startsWith("#/settings");
  await nav8("[data-role=discard]");
  const sc4 = (await state()).title === "ホーム" && eq(await settingsNow(), { orientation: { top: 2, front: 0 } });
  check("4-8 設定画面: 変更中は戻る・ヘッダー移動で確認、続ける/破棄が正しく動作し破棄では保存されない", sc1 && sc2 && sc3 && sc4, `${sc1}/${sc2}/${sc3}/${sc4}`);

  // --- スマートフォン向けレイアウト(幅320/360/412・横向き) ---
  const routes8 = ["#/", "#/all", "#/group/tmp-g1", "#/new?from=%2Fall", "#/edit/tmp-a1?from=%2Fall", "#/play/tmp-a1?from=%2Fall", "#/initial/tmp-a1", "#/settings", "#/nothing"];
  const layoutNg = [];
  for (const [w, h] of [[320, 640], [360, 740], [412, 915], [740, 360]]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    await fresh();
    for (const r of routes8) {
      await go(r);
      if (r.startsWith("#/play")) await waitCube();
      const m = await ev(`JSON.stringify({over:document.documentElement.scrollWidth>document.documentElement.clientWidth,out:[...document.querySelectorAll('.app-header, [data-role=screen], [data-role=title]')].some(e=>e.getBoundingClientRect().right>document.documentElement.clientWidth+0.5),small:[...document.querySelectorAll('a.btn, button.btn')].filter(e=>e.offsetParent!==null&&!e.closest('[data-role=net]')&&!e.classList.contains('palette-btn')).filter(e=>{const b=e.getBoundingClientRect();return b.height<25.5||b.width<40}).map(e=>e.textContent.slice(0,8))})`).then(JSON.parse);
      if (m.over || m.out || m.small.length) layoutNg.push(`${w}x${h} ${r} ${JSON.stringify(m)}`);
    }
  }
  check("4-8 全画面で幅320/360/412・横向きでも横スクロールなし・はみ出しなし・主要ボタンのタップ領域確保", layoutNg.length === 0, layoutNg.join(" | "));
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
  await fresh();

  // --- 3Dキューブの実描画・ドラッグ・視点リセット・画面離脱後の再表示 ---
  const shotsOk = [];
  for (let round = 1; round <= 3; round++) {
    await go("#/play/tmp-a1?from=%2Fall");
    const rd = await waitCube();
    await sleep(1500);
    const st = await pixelStats(await stageShot());
    const fc = await faceColors();
    const repeatedStart = await registeredStartState("tmp-a1");
    const o0 = await orbit();
    const bx = await ev(`(()=>{const r=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bx.x, y: bx.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: bx.x, y: bx.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bx.x + i * 8, y: bx.y + i * 4, button: "left", buttons: 1 });
      await sleep(20);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bx.x + 80, y: bx.y + 40, button: "left", buttons: 0, clickCount: 1 });
    await sleep(400);
    const o1 = await orbit();
    await click("[data-role=reset-view]");
    let o2 = await orbit();
    const tReset = Date.now();
    while (!eq(o2, o0) && Date.now() - tReset < 6000) {
      await sleep(200);
      await stageShot();
      o2 = await orbit();
    }
    const resetMs = Date.now() - tReset;
    shotsOk.push(rd && (await twistyCount()) === 1 && st.green > 1500 && st.orange > 800 && repeatedStart.patternMatches && repeatedStart.atStart && !repeatedStart.playing && !eq(o0, o1) && eq(o0, o2) ? "ok" : `NG${round}:${rd},${JSON.stringify(st)},${JSON.stringify(repeatedStart)},${JSON.stringify([o0, o1, o2])},${resetMs}ms`);
    // 設定画面・一覧など他画面を経由して離脱し、戻って再表示
    await go(round === 1 ? "#/settings?from=%2Fall" : round === 2 ? "#/all" : "#/");
    if ((await twistyCount()) !== 0) shotsOk.push(`残留${round}`);
  }
  check("4-8 3D再生: 画面離脱→再表示を3回繰り返しても毎回、実描画(緑・橙)・登録初期状態・マウスドラッグでの視点変更・視点リセットが正常", shotsOk.length === 3 && shotsOk.every((v) => v === "ok"), shotsOk.join(" | "));
  check("4-8 3D再生以外の画面ではtwisty-playerが残らない", (await twistyCount()) === 0);
  // ===== STEP 4-9: 手順一覧の表示モード(簡易表示/詳細表示) =====
  // 以降は既定(簡易表示)を検証する。4-8までの既存検証は詳細表示に切り替えたうえで実施済み。
  await useDetail(false);
  const rows9 = () =>
    ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>{const b=e=>{const x=e.getBoundingClientRect();return {l:x.left,r:x.right,t:x.top,b:x.bottom,w:x.width,h:x.height}};const cs=e=>getComputedStyle(e);const n=r.querySelector('[data-role=algo-name]'),s=r.querySelector('[data-role=status]'),ed=r.querySelector('[data-role=edit]');return {id:r.dataset.id,row:b(r),n:b(n),s:b(s),e:b(ed),nameFs:cs(n).fontSize,stFs:cs(s).fontSize,edFs:cs(ed).fontSize,kids:r.children.length,pt:cs(r).paddingTop,pb:cs(r).paddingBottom,bb:cs(r).borderBottomWidth,clipped:n.scrollWidth>n.clientWidth,ov:cs(n).textOverflow,ws:cs(n).whiteSpace,text:r.textContent,name:n.textContent,st:s.textContent}}))`).then(JSON.parse);
  const hit9 = (x, y) => ev(`document.elementFromPoint(${x},${y})?.closest('[data-role]')?.dataset.role ?? null`);
  const near = (a, b, t = 0.6) => Math.abs(a - b) <= t;
  const modeIs = async () => ({
    compact: await ev(`!!document.querySelector('.algo-list.compact')`),
    cp: await ev(`document.querySelector('[data-role=mode-compact]').getAttribute('aria-pressed')`),
    dp: await ev(`document.querySelector('[data-role=mode-detail]').getAttribute('aria-pressed')`),
  });

  await fresh();
  await go("#/all");
  let md = await modeIs();
  check("4-9 既定は簡易表示(全手順一覧)で、簡易表示ボタンが選択状態", md.compact && md.cp === "true" && md.dp === "false", JSON.stringify(md));
  await go("#/group/tmp-g1");
  md = await modeIs();
  check("4-9 既定は簡易表示(グループ別手順一覧)", md.compact && md.cp === "true" && md.dp === "false", JSON.stringify(md));
  check("4-9 簡易表示/詳細表示の切り替えUIが一覧上部(件数・新規登録・並び順の並び)にある", await ev(`(()=>{const c=[...document.querySelector('[data-role=screen]').children].map(e=>e.dataset.role||e.className);return c[0]==='summary'&&c[1]==='controls'&&c.includes('mode-bar')&&c.indexOf('mode-bar')<c.indexOf('algo-list')})()`));

  await go("#/all");
  const dataBefore = await sm("m=>JSON.stringify(m.listAlgorithms().map(a=>m.getAlgorithm(a.id)))");
  const settingsBefore = await settingsNow();
  const c9 = await rows9();
  check("4-9 簡易表示: 全12件が表示され、各行は手順名・習得状況・編集の3項目だけ", c9.length === 12 && c9.every((r) => r.kids === 3 && r.text === `${r.name}${r.st}編集`), JSON.stringify(c9.filter((r) => r.kids !== 3)));
  check("4-9 簡易表示: コマンド・手数・所属グループ名は表示しない", (await ev(`document.querySelectorAll('.algo-command,.algo-moves,.algo-group').length`)) === 0);
  check("4-9 簡易表示: 1手順の高さは36px(全行)", c9.every((r) => near(r.row.h, 36)), JSON.stringify(c9.map((r) => r.row.h)));
  check("4-9 簡易表示: 手順行の上下の余白なし・区切り線1px", c9.every((r) => r.pt === "0px" && r.pb === "0px" && r.bb === "1px"));
  check("4-9 簡易表示: 編集ボタンの表示高さ26px・文字12px・幅は44px未満", c9.every((r) => near(r.e.h, 26) && r.edFs === "12px" && r.e.w < 44), JSON.stringify(c9[0].e));
  check("4-9 簡易表示: 習得状況の文字12px・表示高さ26px", c9.every((r) => r.stFs === "12px" && near(r.s.h, 26)));
  check("4-9 簡易表示: 手順名の文字14px・1行表示(nowrap+省略記号)", c9.every((r) => r.nameFs === "14px" && r.ws === "nowrap" && r.ov === "ellipsis"));
  check("4-9 簡易表示: 習得状況と編集ボタンの位置(左右)が全行で揃う", c9.every((r) => near(r.s.l, c9[0].s.l, 0.5) && near(r.e.l, c9[0].e.l, 0.5) && near(r.s.w, c9[0].s.w, 0.5) && near(r.e.w, c9[0].e.w, 0.5)));
  check("4-9 簡易表示: 習得状況・編集ボタンの上下位置が行の中央に揃う", c9.every((r) => near((r.s.t + r.s.b) / 2, r.row.t + 17.5, 1) && near((r.e.t + r.e.b) / 2, r.row.t + 17.5, 1)));
  check("4-9 簡易表示: 手順名→習得状況→編集の順に横1行で、互いに重ならず画面内に収まる", c9.every((r) => r.n.r <= r.s.l && r.s.r <= r.e.l && r.e.r <= 360) && (await noOverflow()));
  const long9 = c9.find((r) => r.id === "tmp-a11");
  check("4-9 簡易表示: 長い手順名は1行で省略表示され、行の高さ・右側の位置は変わらない", long9.clipped && near(long9.row.h, 36) && near(long9.s.l, c9[0].s.l, 0.5) && near(long9.e.l, c9[0].e.l, 0.5));
  const r0 = c9[0];
  const midY = r0.row.t + 18;
  check(
    "4-9 簡易表示のタップ領域: 編集は表示高さ26pxのまま縦36px(行の高さ)まで反応し、上下の隣の行・左右の他の項目とは重ならない",
    (await hit9((r0.e.l + r0.e.r) / 2, r0.e.t - 3)) === "edit" && (await hit9((r0.e.l + r0.e.r) / 2, r0.e.b + 3)) === "edit" && (await hit9((r0.s.l + r0.s.r) / 2, r0.s.t - 3)) === "status" && (await hit9((r0.s.l + r0.s.r) / 2, r0.s.b + 3)) === "status" && (await hit9(r0.n.l + 20, midY)) === "algo-name" && (await hit9(r0.n.l + 20, r0.row.t + 2)) === "algo-name" && (await hit9((r0.s.r + r0.e.l) / 2, midY)) !== "status" && (await hit9((r0.s.r + r0.e.l) / 2, midY)) !== "edit",
  );
  check("4-9 簡易表示の編集ボタンの実際のタップ領域は縦36px×横40px", await ev(`(()=>{const e=document.querySelector('.algo-row [data-role=edit]');const a=getComputedStyle(e,'::after');return Math.round(e.getBoundingClientRect().height+parseFloat(a.top)*-1+parseFloat(a.bottom)*-1)===36&&Math.round(e.getBoundingClientRect().width)===40})()`));

  // 詳細表示への切り替えと比較
  await click("[data-role=mode-detail]");
  await wait();
  md = await modeIs();
  const d9 = await rows9().catch(() => []);
  const detailRows = await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>({h:r.getBoundingClientRect().height,cmd:!!r.querySelector('[data-role=algo-command]'),mv:!!r.querySelector('[data-role=algo-moves]'),grp:!!r.querySelector('[data-role=algo-group]'),edit:r.querySelector('[data-role=edit]').getBoundingClientRect().height,st:r.querySelector('[data-role=status]').getBoundingClientRect().height,name:r.querySelector('[data-role=algo-name]').getBoundingClientRect().height})))`).then(JSON.parse);
  check("4-9 詳細表示へ切り替えられ、選択状態が入れ替わる", !md.compact && md.cp === "false" && md.dp === "true", JSON.stringify(md));
  check("4-9 詳細表示: 手順名・コマンド・手数・習得状況・編集・所属グループ名(全手順のみ)を表示", detailRows.length === 12 && detailRows.every((r) => r.cmd && r.mv && r.grp));
  check("4-9 詳細表示: ボタンは26px以上・手順名のタップ領域は従来どおり44px以上", detailRows.every((r) => r.edit >= 25.5 && r.st >= 25.5 && r.name >= 43.5));
  const avgDetail = detailRows.reduce((n, r) => n + r.h, 0) / detailRows.length;
  const avgCompact = c9.reduce((n, r) => n + r.row.h, 0) / c9.length;
  console.log(`INFO 平均行高 簡易${avgCompact.toFixed(1)}px / 詳細${avgDetail.toFixed(1)}px`);
  check("4-9 簡易表示は詳細表示より1手順あたりの高さが小さい", avgCompact < avgDetail * 0.5, `簡易${avgCompact.toFixed(1)}px / 詳細${avgDetail.toFixed(1)}px`);
  const longDetail = await ev(`(()=>{const r=document.querySelector('.algo-row[data-id=tmp-a11]');const n=r.querySelector('[data-role=algo-name]');const c=r.querySelector('[data-role=algo-command]');return JSON.stringify({nameWraps:n.getBoundingClientRect().height>60&&n.scrollWidth<=n.clientWidth+1,cmdWraps:c.getBoundingClientRect().height>40&&c.scrollWidth<=c.clientWidth+1,inside:r.getBoundingClientRect().right<=document.documentElement.clientWidth})})()`).then(JSON.parse);
  check("4-9 詳細表示: 長い手順名・長いコマンドは折り返して全文表示され、はみ出さない", longDetail.nameWraps && longDetail.cmdWraps && longDetail.inside && (await noOverflow()), JSON.stringify(longDetail));
  check("4-9 詳細表示: 改行を含むコマンドの改行を維持", await ev(`document.querySelector('.algo-row[data-id=tmp-a6] [data-role=algo-command]').textContent.includes('\\n')&&getComputedStyle(document.querySelector('.algo-row[data-id=tmp-a6] [data-role=algo-command]')).whiteSpace==='pre-wrap'`));
  check("4-9 詳細表示: 3項目以外の既存表示(コマンド・手数)の内容が登録データと一致", eq(await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>r.querySelector('[data-role=algo-command]').textContent))`).then(JSON.parse), await sm("m=>m.listAlgorithms().map(a=>a.command)")));
  const gDetail = async () => {
    await go("#/group/tmp-g1");
    return modeIs();
  };
  md = await gDetail();
  check("4-9 表示モードは全手順一覧とグループ別一覧で共有される(詳細)", !md.compact && md.dp === "true" && (await ev(`document.querySelectorAll('.algo-group').length`)) === 0);
  await click("[data-role=mode-compact]");
  await wait();
  await go("#/all");
  md = await modeIs();
  check("4-9 グループ別一覧で変更した簡易表示が全手順一覧にも反映される", md.compact && md.cp === "true");

  // 画面遷移後も保持
  await click("[data-role=mode-detail]");
  await wait();
  const keeps = [];
  await clickIn(rowSel("tmp-a1"), "[data-role=algo-name]");
  await wait();
  await waitCube();
  await click("[data-role=back]");
  await wait();
  keeps.push(["3D再生から戻る", (await modeIs()).dp === "true"]);
  await clickIn(rowSel("tmp-a1"), "[data-role=edit]");
  await wait();
  await click("[data-role=back]");
  await wait();
  keeps.push(["編集から戻る", (await modeIs()).dp === "true"]);
  await click("[data-role=add-algorithm]");
  await wait();
  await click("[data-role=back]");
  await wait();
  keeps.push(["新規登録から戻る", (await modeIs()).dp === "true"]);
  await click("[data-role=settings]");
  await wait();
  await click("[data-role=back]");
  await wait();
  keeps.push(["設定から戻る", (await modeIs()).dp === "true"]);
  await go("#/");
  await go("#/all");
  keeps.push(["ホーム経由", (await modeIs()).dp === "true"]);
  check("4-9 画面遷移後も表示モードを保持(3D再生・編集・新規登録・設定・ホーム経由)", keeps.every(([, ok]) => ok), JSON.stringify(keeps));
  await click("[data-role=mode-compact]");
  await wait();
  await clickIn(rowSel("tmp-a2"), "[data-role=edit]");
  await wait();
  await click("[data-role=cancel]");
  await wait();
  check("4-9 簡易表示のまま編集画面から戻っても簡易表示を保持", (await hashNow()) === "#/all" && (await modeIs()).compact);

  // データ・設定への影響なし
  check("4-9 表示モードの切り替えで登録済みデータ・並び順・初期方向設定が変化しない", (await sm("m=>JSON.stringify(m.listAlgorithms().map(a=>m.getAlgorithm(a.id)))")) === dataBefore && eq(await settingsNow(), settingsBefore) && eq(settingsBefore, { orientation: { top: 2, front: 0 } }));
  const orderC = await ids();
  await click("[data-role=mode-detail]");
  await wait();
  const orderD = await ids();
  check("4-9 表示モードを切り替えても一覧の並び順が同じ", eq(orderC, orderD) && eq(orderC, await sm("m=>m.listAlgorithms().map(a=>a.id)")));
  check("4-9 localStorageは保存データの1キーのみ(旧: 未使用)", await lsOnlyProd());

  // 再読み込みで簡易表示に戻る(表示モードの永続保存はSTEP 5-6。現段階では保存されない)
  await setSeedMode("off");
  await send("Page.reload");
  await sleep(700);
  md = await modeIs();
  check("4-9 再読み込み後も保存済みの詳細表示を復元", !md.compact && md.cp === "false" && md.dp === "true", JSON.stringify(md));

  // 簡易表示での各操作
  await click("[data-role=mode-compact]");
  await wait();
  await go("#/all");
  const before9 = (await algos()).find((a) => a.id === "tmp-a1");
  await clickIn(rowSel("tmp-a1"), "[data-role=status]");
  await wait();
  const after9 = (await algos()).find((a) => a.id === "tmp-a1");
  check("4-9 簡易表示で習得状況を切り替えられる(習得済→未習)・簡易表示のまま", before9.status === "習得済" && after9.status === "未習" && (await modeIs()).compact && (await ev(`document.querySelectorAll('.algo-row').length`)) === 12, `${before9.status}→${after9.status}`);
  await clickIn(rowSel("tmp-a1"), "[data-role=status]");
  await clickIn(rowSel("tmp-a1"), "[data-role=status]");
  await wait();
  check("4-9 簡易表示で習得状況を3回で一巡する(習得済に戻る)", (await algos()).find((a) => a.id === "tmp-a1").status === "習得済");
  await clickIn(rowSel("tmp-a3"), "[data-role=edit]");
  await wait();
  check("4-9 簡易表示から編集画面へ移動できる(遷移元付き)", (await state()).title === "手順の編集" && (await hashNow()) === "#/edit/tmp-a3?from=%2Fall");
  await click("[data-role=back]");
  await wait();
  await clickIn(rowSel("tmp-a3"), "[data-role=algo-name]");
  await wait();
  check("4-9 簡易表示から3D再生画面へ移動できる", (await hashNow()) === "#/play/tmp-a3?from=%2Fall" && (await waitCube()));
  await click("[data-role=back]");
  await wait();
  await click("[data-role=add-algorithm]");
  await wait();
  await setField("[data-role=name]", "簡易表示から登録");
  await setField("[data-role=group]", "tmp-g2");
  await setField("[data-role=command]", "R U R' U'");
  await click("[data-role=save]");
  await wait();
  const added9 = (await algos()).find((a) => a.name === "簡易表示から登録");
  check("4-9 簡易表示から新規登録でき、保存後も簡易表示で13件", !!added9 && (await modeIs()).compact && (await ev(`document.querySelectorAll('.algo-row').length`)) === 13 && (await ev(`document.querySelector('.algo-row:last-child').getBoundingClientRect().height`)) < 36.6);
  // 並び順の切り替え
  await click("[data-role=sort-name]");
  await wait();
  const byName9 = await ids();
  check("4-9 簡易表示で名前順に切り替えられ、行の高さは36pxのまま", !eq(byName9, await sm("m=>m.listAlgorithms().map(a=>a.id)")) && (await rows9()).every((r) => near(r.row.h, 36)));
  await click("[data-role=sort-status]");
  await wait();
  check("4-9 簡易表示で習得状況順に切り替えられる(未習→練習中→習得済)", await ev(`(()=>{const o={未習:0,練習中:1,習得済:2};const v=[...document.querySelectorAll('.algo-row [data-role=status]')].map(e=>o[e.textContent]);return v.every((x,i)=>i===0||v[i-1]<=x)})()`));
  await click("[data-role=sort-free]");
  await wait();
  const freeBefore = await ids();
  // 並び替え(↑↓)
  await click("[data-role=reorder-toggle]");
  await wait();
  const rr = await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>({h:r.getBoundingClientRect().height,up:!!r.querySelector('[data-role=move-up]'),down:!!r.querySelector('[data-role=move-down]'),edit:!!r.querySelector('[data-role=edit]'),uh:r.querySelector('[data-role=move-up]').getBoundingClientRect().height,right:r.getBoundingClientRect().right,btnRight:r.querySelector('[data-role=move-down]').getBoundingClientRect().right,nameW:r.querySelector('[data-role=algo-name]').getBoundingClientRect().width})))`).then(JSON.parse);
  check("4-9 簡易表示の並び替えモード: 各行に↑↓を表示(26px以上)・行の高さを確保・画面内に収まる・手順名の幅が残る", rr.length === 13 && rr.every((r) => r.up && r.down && r.uh >= 25.5 && r.h >= 35.5 && r.btnRight <= 360 && r.nameW >= 40) && (await noOverflow()), JSON.stringify(rr[0]));
  await click("[data-role=algo-list] .algo-row[data-id=tmp-a1] [data-role=move-down]");
  await wait();
  const reordered = await ids();
  check("4-9 簡易表示の並び替えで順序が変わる(先頭を1つ下へ)", reordered[1] === "tmp-a1" && reordered[0] === freeBefore[1] && eq(reordered, await sm("m=>m.listAlgorithms().map(a=>a.id)")));
  await click("[data-role=reorder-toggle]");
  await wait();
  check("4-9 並び替え終了後は簡易表示の行の高さ(36px)・編集ボタン(26px)に戻る", (await rows9()).every((r) => near(r.row.h, 36) && near(r.e.h, 26)));
  await click("[data-role=mode-detail]");
  await wait();
  check("4-9 簡易表示で並び替えた順序が詳細表示にも反映される", eq(await ids(), reordered));
  await click("[data-role=reorder-toggle]");
  await wait();
  const dr = await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(r=>({u:r.querySelector('[data-role=move-up]').getBoundingClientRect().height,d:r.querySelector('[data-role=move-down]').getBoundingClientRect().height})))`).then(JSON.parse);
  check("4-9 詳細表示の並び替え(従来)も動作し、↑↓は26px以上", dr.every((r) => r.u >= 25.5 && r.d >= 25.5));
  await click("[data-role=reorder-toggle]");
  await wait();

  // 画面幅・向き別の検証(簡易/詳細)
  const ngLayout = [];
  const mkLayout = (w, h) =>
    ev(`JSON.stringify({over:document.documentElement.scrollWidth>document.documentElement.clientWidth,rows:[...document.querySelectorAll('.algo-row')].map(r=>{const b=r.getBoundingClientRect();const e=r.querySelector('[data-role=edit]').getBoundingClientRect();const s=r.querySelector('[data-role=status]').getBoundingClientRect();const n=r.querySelector('[data-role=algo-name]').getBoundingClientRect();return {h:b.height,eh:e.height,er:e.right,sr:s.right,ns:n.right<=s.left+0.5&&s.right<=e.left+0.5,nw:n.width}}),cw:document.documentElement.clientWidth,bigBtn:[...document.querySelectorAll('.algo-row')].length&&[...document.querySelectorAll('[data-role=screen] .btn, [data-role=screen] button')].filter(e=>e.offsetParent!==null&&!e.closest('.algo-row')).filter(e=>e.getBoundingClientRect().height<25.5).map(e=>e.textContent.slice(0,6))})`).then(JSON.parse);
  for (const [w, h] of [[320, 640], [360, 740], [390, 844], [412, 915], [740, 360], [844, 390]]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    for (const route of ["#/all", "#/group/tmp-g1"]) {
      for (const mode of ["compact", "detail"]) {
        await fresh();
        await go(route);
        if (mode === "detail") {
          await click("[data-role=mode-detail]");
          await wait();
        }
        const m = await mkLayout(w, h);
        const bad = [];
        if (m.over) bad.push("横スクロール");
        if (m.bigBtn.length) bad.push(`小さいボタン${m.bigBtn}`);
        if (mode === "compact") {
          if (!m.rows.every((r) => near(r.h, 36) && near(r.eh, 26) && r.ns && r.er <= m.cw && r.nw >= 60)) bad.push(`簡易行${JSON.stringify(m.rows.find((r) => !(near(r.h, 36) && near(r.eh, 26) && r.ns && r.er <= m.cw && r.nw >= 60)))}`);
        } else if (!m.rows.every((r) => r.er <= m.cw && r.h > 60)) bad.push("詳細行");
        if (bad.length) ngLayout.push(`${w}x${h} ${route} ${mode}: ${bad.join(",")}`);
      }
    }
  }
  check("4-9 幅320/360/390/412・縦横向きの簡易/詳細表示(全手順・グループ別)で横スクロールなし・行の高さ・重なりなし・一覧外のボタンは26px以上", ngLayout.length === 0, ngLayout.join(" | "));
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
  // 簡易表示でも一覧以外の画面のボタンサイズは従来どおり
  await fresh();
  const bigNg = [];
  for (const r of ["#/", "#/new?from=%2Fall", "#/edit/tmp-a1?from=%2Fall", "#/settings", "#/play/tmp-a1?from=%2Fall"]) {
    await go(r);
    if (r.startsWith("#/play")) await waitCube();
    const small = await ev(`JSON.stringify([...document.querySelectorAll('[data-role=screen] a.btn, [data-role=screen] button.btn')].filter(e=>e.offsetParent!==null&&!e.closest('[data-role=net]')&&!e.classList.contains('palette-btn')).filter(e=>e.getBoundingClientRect().height<25.5).map(e=>e.textContent.slice(0,8)))`).then(JSON.parse);
    if (small.length) bigNg.push(`${r}: ${small}`);
  }
  check("4-9 簡易表示を既定にしても、一覧以外の画面(ホーム・新規・編集・設定・3D再生)のボタンは26px以上のまま", bigNg.length === 0, bigNg.join(" | "));
  await go("#/all");
  check("4-9 簡易表示の一覧画面でも一覧外のボタン(新規登録・並び替え・並び順・表示モード・戻る)は26px以上", await ev(`[...document.querySelectorAll('[data-role=screen] .btn, [data-role=back], [data-role=settings]')].filter(e=>e.offsetParent!==null&&!e.closest('.algo-row')).every(e=>e.getBoundingClientRect().height>=25.5)`));

  // ===== STEP 4-10: 全画面のボタン小型化 =====
  await useDetail(true);
  const measure10 = () =>
    ev(`JSON.stringify((()=>{const bs=[...document.querySelectorAll('[data-role=screen] a.btn,[data-role=screen] button.btn,.app-header .btn')].filter(e=>e.offsetParent!==null&&!e.closest('[data-role=net]'));const boxes=bs.map(e=>{const r=e.getBoundingClientRect();const a=getComputedStyle(e,'::after');return {l:r.left,r:r.right,t:r.top+(parseFloat(a.top)||0),b:r.bottom-(parseFloat(a.bottom)||0),h:r.height,w:r.width,tx:e.textContent.slice(0,6),ov:(()=>{const g=document.createRange();g.selectNodeContents(e);const t=g.getBoundingClientRect();return t.width>0&&(t.left<r.left-0.5||t.right>r.right+0.5||t.top<r.top-0.5||t.bottom>r.bottom+0.5)})()}});const overlap=[];for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const p=boxes[i],q=boxes[j];if(Math.min(p.r,q.r)-Math.max(p.l,q.l)>0.5&&Math.min(p.b,q.b)-Math.max(p.t,q.t)>0.5)overlap.push(p.tx+'/'+q.tx)}const hs=boxes.map(b=>b.h);return {n:bs.length,min:Math.min(...hs),max:Math.max(...hs),avg:hs.reduce((a,b)=>a+b,0)/(hs.length||1),docH:document.documentElement.scrollHeight,over:document.documentElement.scrollWidth>document.documentElement.clientWidth,tall:boxes.filter(b=>b.h>32).map(b=>b.tx+':'+b.h.toFixed(0)),small:boxes.filter(b=>b.h<25.5).map(b=>b.tx),overflow:boxes.filter(b=>b.ov).map(b=>b.tx),overlap,narrow:boxes.filter(b=>b.r>document.documentElement.clientWidth+0.5).map(b=>b.tx)}})())`).then(JSON.parse);
  const screens10 = [
    ["ホーム", async () => go("#/")],
    ["ホーム(並び替え)", async () => { await go("#/"); await click("[data-role=sort-toggle]"); await wait(); }],
    ["ホーム(操作メニュー)", async () => { await go("#/"); await click("[data-role=row-menu]"); await wait(); }],
    ["ホーム(名前変更)", async () => { await go("#/"); await click("[data-role=row-menu]"); await wait(); await click("[data-role=rename]"); await wait(); }],
    ["ホーム(削除確認)", async () => { await go("#/"); await click("[data-role=row-menu]"); await wait(); await click("[data-role=delete]"); await wait(); }],
    ["ホーム(グループ追加)", async () => { await go("#/"); await click("[data-role=add-group]"); await wait(); }],
    ["グループ一覧(簡易)", async () => { await go("#/group/tmp-g1"); await click("[data-role=mode-compact]"); await wait(); }],
    ["グループ一覧(詳細)", async () => { await go("#/group/tmp-g1"); await click("[data-role=mode-detail]"); await wait(); }],
    ["全手順一覧(簡易)", async () => { await go("#/all"); await click("[data-role=mode-compact]"); await wait(); }],
    ["全手順一覧(詳細)", async () => { await go("#/all"); await click("[data-role=mode-detail]"); await wait(); }],
    ["全手順一覧(簡易・並び替え)", async () => { await go("#/all"); await click("[data-role=mode-compact]"); await wait(); await click("[data-role=reorder-toggle]"); await wait(); }],
    ["新規登録", async () => go("#/new?from=%2Fall")],
    ["編集", async () => go("#/edit/tmp-a1?from=%2Fall")],
    ["3D再生", async () => { await go("#/play/tmp-a1?from=%2Fall"); await waitCube(); }],
    ["初期状態設定(自動)", async () => go("#/initial/tmp-a1?ret=%2Fnew")],
    ["初期状態設定(コマンド)", async () => { await go("#/initial/tmp-a1?ret=%2Fnew"); await click("input[data-role=mode][value=command]"); await wait(); }],
    ["初期状態設定(手動色)", async () => { await go("#/initial/tmp-a1?ret=%2Fnew"); await click("input[data-role=mode][value=manual]"); await wait(); }],
    ["設定", async () => go("#/settings")],
  ];
  const ng10 = [];
  const info10 = [];
  for (const [w, h] of [[320, 640], [360, 740], [390, 844], [412, 915], [740, 360], [844, 390]]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    for (const [name, setup] of screens10) {
      await fresh();
      await setup();
      const m = await measure10();
      if (w === 360) info10.push(`${name}: ボタン${m.n}個 高さ${m.min.toFixed(1)}〜${m.max.toFixed(1)} 平均${m.avg.toFixed(1)} 画面高${m.docH}`);
      const bad = [];
      if (m.over) bad.push("横スクロール");
      if (m.narrow.length) bad.push(`画面外${m.narrow}`);
      if (m.small.length) bad.push(`小さすぎ${m.small}`);
      if (m.tall.length) bad.push(`26px超${m.tall}`);
      if (m.overflow.length) bad.push(`はみ出し${m.overflow}`);
      if (m.overlap.length) bad.push(`タップ領域重なり${m.overlap}`);
      if (bad.length) ng10.push(`${w}x${h} ${name}: ${bad.join(",")}`);
    }
  }
  for (const l of info10) console.log(`INFO 4-10 ${l}`);
  check("4-10 全画面・幅320/360/390/412・縦横向きで、通常ボタンは約26px(25.5〜32px)・はみ出しなし・横スクロールなし・タップ領域の重なりなし", ng10.length === 0, ng10.join(" | "));
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });

  // 5-1: 実際のブラウザの localStorage でデータ管理層が動作する(検証用キーのみ使用し、終了後に削除。本番キーには触れない)
  await fresh();
  await go("#/");
  await sleep(300);
  const r51 = await ev(`import('/src/data/storage.js').then(async (s) => {
    const k = 'test.check-ui.cubeAlgorithm.data';
    const [sc, thumb] = await Promise.all([import('/src/data/schema.js'), import('/src/core/thumbnail.js')]);
    const st = s.createStorage({ key: k, appVersion: 't' });
    const first = st.load();
    const d = sc.createEmptyData();
    d.groups.push({ id: 'g1', name: 'テスト', thumbnail: thumb.createDefaultThumbnailSettings() });
    d.algorithms.push({ id: 'a1', groupId: 'g1', name: "手順'1", command: "R U\\nR'", comment: '', status: 1, initial: { mode: 'auto', command: '', colors: null }, thumbnail: null });
    const w = st.save(d);
    const back = s.createStorage({ key: k }).load();
    const prodKeyUsed = localStorage.getItem('cubeAlgorithm.data') !== null;
    localStorage.setItem(k, '{broken');
    const broken = s.createStorage({ key: k }).load();
    const kept = localStorage.getItem(k) === '{broken';
    localStorage.removeItem(k);
    return JSON.stringify({ firstEmpty: first.ok && first.empty, w: w.ok, same: JSON.stringify(back.data) === JSON.stringify(d), schemaVersion: back.schemaVersion, prodKeyUsed, brokenCode: broken.error?.code, kept, left: localStorage.length });
  })`);
  const o51 = JSON.parse(r51);
  check("5-1 実際のlocalStorageで保存・読み込み・破損検出が動作し、既存データを壊さない(検証用キーのみ使用・後始末済み)", o51.firstEmpty && o51.w && o51.same && o51.schemaVersion === SCHEMA_VERSION && o51.brokenCode === "INVALID_JSON" && o51.kept && o51.left === 1 && o51.prodKeyUsed, r51);
  check("5-1 検証用キーの操作は本番の保存キーの内容を変更しない", (await ev(`localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})`)) === seedEnvelopeText({ listMode: detailForExisting ? "detail" : "compact" }));

  // ===== STEP 5-2: グループのデータ管理(追加・名前変更・削除・並び替えの永続保存) =====
  const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((kk) => [kk, x[kk]])) : x));
  const seedText52 = () => seedEnvelopeText({ listMode: detailForExisting ? "detail" : "compact" });
  const seedGroups52 = seedData({ listMode: "detail" });
  const countOf52 = (gid) => seedGroups52.algorithms.filter((a) => a.groupId === gid).length;
  const rawKey = () => ev(`localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})`);
  const pGroups = async () => (await persisted()).data.groups;
  const reloadKeep = async () => {
    await setSeedMode("off");
    await send("Page.reload");
    await sleep(700);
  };
  const begin52 = async (mode) => {
    seedMode = mode;
    await fresh();
    await go("#/");
    await wait();
  };
  const openMenu = async (gid, role) => {
    await clickIn(`.group-row[data-id="${gid}"]`, "[data-role=row-menu]");
    await wait();
    await clickIn(`.group-row[data-id="${gid}"]`, `[data-role=${role}]`);
    await wait();
  };
  const addUi = async (name) => {
    await click("[data-role=add-group]");
    await wait();
    await setValue("[data-role=name-input]", name);
    await submit();
    await wait();
  };
  const breakSave = () => ev("(()=>{Storage.prototype.__s=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw new DOMException('quota','QuotaExceededError')};return true})()");
  const fixSave = () => ev("(()=>{Storage.prototype.setItem=Storage.prototype.__s;return true})()");

  // 初回起動(保存データなし): 0件で正常に表示・操作できる
  await begin52("empty");
  check("5-2 初回起動: グループ0件でも空表示になり、手順は0件", (await exists("[data-role=empty]")) && (await names()).length === 0 && (await text("[data-role=all-count]")) === "0件 ›");
  check("5-2 初回起動: 画面表示だけでは保存データを作らない", (await rawKey()) === null);
  let okScreens = true;
  for (const h of ["#/all", "#/new", "#/settings", "#/"]) {
    await go(h);
    await wait();
    const s = await state();
    if (!s.title || !(await noOverflow())) okScreens = false;
  }
  check("5-2 初回起動: 全手順一覧・新規登録・設定・ホームがグループ0件で表示できる(横スクロールなし)", okScreens);

  // 追加: 空・日本語・複数・再読み込み後の保持
  await addUi("");
  check("5-2 追加: 空の名前は保存されずエラー表示・フォームは開いたまま", (await exists("[data-role=add-form] [data-role=form-error]")) && (await rawKey()) === null);
  await click("[data-role=add-form] [data-role=cancel]");
  await wait();
  await addUi("新規A");
  await addUi("日本語のグループ 名");
  await addUi("新規B");
  const ids52 = (await pGroups()).map((g) => g.id);
  check("5-2 追加: 画面に表示され、保存データにも順序どおり保存される(一意のID)", JSON.stringify(await names()) === JSON.stringify(["新規A", "日本語のグループ 名", "新規B"]) && JSON.stringify((await pGroups()).map((g) => g.name)) === JSON.stringify(["新規A", "日本語のグループ 名", "新規B"]) && new Set(ids52).size === 3 && ids52.every((i) => /^g-[A-Za-z0-9-]+$/.test(i)), ids52.join());
  await addUi("新規A");
  check("5-2 追加: 重複名は保存されずエラー表示(保存データ不変)", (await exists("[data-role=add-form] [data-role=form-error]")) && (await pGroups()).length === 3);
  await click("[data-role=add-form] [data-role=cancel]");
  await reloadKeep();
  check("5-2 追加: 再読み込み後もグループが保持される", JSON.stringify(await names()) === JSON.stringify(["新規A", "日本語のグループ 名", "新規B"]), JSON.stringify(await names()));
  check(`5-2 追加: 再読み込み後も保存データの形式が正しく(schemaVersion ${SCHEMA_VERSION})、手順・設定は初期値のまま`, (await persisted()).schemaVersion === SCHEMA_VERSION && (await persisted()).data.algorithms.length === 0);

  // 名前変更
  await begin52("seed");
  await openMenu("tmp-g2", "rename");
  check("5-2 名前変更: 現在の名前が入力欄に入る", (await ev("document.querySelector('[data-role=name-input]').value")) === "PLL");
  await setValue("[data-role=name-input]", "");
  await submit();
  await wait();
  check("5-2 名前変更: 空の名前は保存されずエラー表示・入力欄は開いたまま・保存データ不変", (await exists("[data-role=rename-form] [data-role=form-error]")) && (await rawKey()) === seedText52());
  await setValue("[data-role=name-input]", "OLL");
  await submit();
  await wait();
  check("5-2 名前変更: 他グループと重複する名前は保存されない・保存データ不変", (await exists("[data-role=rename-form] [data-role=form-error]")) && (await rawKey()) === seedText52());
  await setValue("[data-role=name-input]", "PLL 改名");
  await submit();
  await wait();
  const pg = await pGroups();
  check("5-2 名前変更: 保存され、ID・並び順・手順の所属数は変わらない", JSON.stringify(pg.map((g) => g.id)) === JSON.stringify(["tmp-g1", "tmp-g2", "tmp-g3", "tmp-g4"]) && pg[1].name === "PLL 改名" && (await persisted()).data.algorithms.length === seedGroups52.algorithms.length && (await ev(`document.querySelector('.group-row[data-id="tmp-g2"] .group-count').textContent`)) === `手順 ${countOf52("tmp-g2")}件`);
  await reloadKeep();
  check("5-2 名前変更: 再読み込み後も保持される", (await names())[1] === "PLL 改名", JSON.stringify(await names()));

  // 削除
  await begin52("seed");
  await openMenu("tmp-g1", "delete");
  const ct = await text("[data-role=delete-confirm] .confirm-text");
  check("5-2 削除: 確認にグループ名と所属手順の件数が表示される", ct.includes("「OLL」") && ct.includes(`（${countOf52("tmp-g1")}件）`), ct);
  await click("[data-role=delete-confirm] [data-role=cancel]");
  await wait();
  check("5-2 削除: キャンセルでは何も変わらない(保存データ不変)", (await rawKey()) === seedText52() && (await names()).length === 4);
  await openMenu("tmp-g1", "delete");
  await click("[data-role=confirm-delete]");
  await wait();
  const pd = await persisted();
  check("5-2 削除: グループと所属する手順だけが削除され、他は変わらない(1回の保存)", JSON.stringify(pd.data.groups.map((g) => g.id)) === JSON.stringify(["tmp-g2", "tmp-g3", "tmp-g4"]) && pd.data.algorithms.length === seedGroups52.algorithms.length - countOf52("tmp-g1") && pd.data.algorithms.every((a) => a.groupId !== "tmp-g1") && canon(pd.data.algorithms) === canon(seedGroups52.algorithms.filter((a) => a.groupId !== "tmp-g1")));
  check("5-2 削除: 画面の一覧・手順件数が更新される", JSON.stringify(await names()) === JSON.stringify(["PLL", "F2L", "その他"]) && (await text("[data-role=all-count]")) === `${pd.data.algorithms.length}件 ›`);
  await reloadKeep();
  check("5-2 削除: 再読み込み後も削除が保持される", JSON.stringify(await names()) === JSON.stringify(["PLL", "F2L", "その他"]));

  // 並び替え
  await begin52("seed");
  await click("[data-role=sort-toggle]");
  await wait();
  await clickIn('.group-row[data-id="tmp-g1"]', "[data-role=move-down]");
  await wait();
  check("5-2 並び替え: 下へ移動が保存される", JSON.stringify((await pGroups()).map((g) => g.id)) === JSON.stringify(["tmp-g2", "tmp-g1", "tmp-g3", "tmp-g4"]));
  await clickIn('.group-row[data-id="tmp-g4"]', "[data-role=move-up]");
  await wait();
  check("5-2 並び替え: 上へ移動が保存される", JSON.stringify((await pGroups()).map((g) => g.id)) === JSON.stringify(["tmp-g2", "tmp-g1", "tmp-g4", "tmp-g3"]));
  const beforeSort = await rawKey();
  check("5-2 並び替え: 先頭の↑・末尾の↓は押せず保存もされない", (await ev(`document.querySelector('.group-row:first-child [data-role=move-up]').disabled && document.querySelector('.group-row:last-child [data-role=move-down]').disabled`)) && (await rawKey()) === beforeSort);
  await reloadKeep();
  check("5-2 並び替え: 再読み込み後も順序が保持される", JSON.stringify(await names()) === JSON.stringify(["PLL", "OLL", "その他", "F2L"]), JSON.stringify(await names()));

  // 保存失敗(容量超過等): 画面とデータを変更せず、入力を残し、復旧後に再試行できる
  await begin52("seed");
  await click("[data-role=add-group]");
  await wait();
  await setValue("[data-role=name-input]", "失敗テスト");
  await breakSave();
  await submit();
  await wait();
  const em = (await text("[data-role=form-error]")) ?? "";
  check("5-2 保存失敗(追加): 失敗を明示し、入力を残し、画面・保存データは変わらない", em.includes("保存できませんでした") && (await ev("document.querySelector('[data-role=name-input]').value")) === "失敗テスト" && (await names()).length === 4 && (await rawKey()) === seedText52(), em);
  await fixSave();
  await submit();
  await wait();
  check("5-2 保存失敗(追加): 復旧後に同じ入力で再試行すると保存される", (await names()).includes("失敗テスト") && (await pGroups()).some((g) => g.name === "失敗テスト"));

  await begin52("seed");
  await openMenu("tmp-g3", "rename");
  await setValue("[data-role=name-input]", "F2L失敗");
  await breakSave();
  await submit();
  await wait();
  check("5-2 保存失敗(名前変更): 失敗を明示し、入力を残し、名前・保存データは変わらない", (await text("[data-role=form-error]"))?.includes("保存できませんでした") && (await ev("document.querySelector('[data-role=name-input]').value")) === "F2L失敗" && (await rawKey()) === seedText52());
  await fixSave();
  await submit();
  await wait();
  check("5-2 保存失敗(名前変更): 復旧後の再試行で保存される", (await names())[2] === "F2L失敗" && (await pGroups())[2].name === "F2L失敗");

  await begin52("seed");
  await openMenu("tmp-g4", "delete");
  await breakSave();
  await click("[data-role=confirm-delete]");
  await wait();
  check("5-2 保存失敗(削除): 失敗を明示し、確認表示を残し、グループ・手順は削除されない", (await text("[data-role=delete-confirm] [data-role=form-error]"))?.includes("保存できませんでした") && (await names()).length === 4 && (await rawKey()) === seedText52());
  await fixSave();
  await click("[data-role=confirm-delete]");
  await wait();
  check("5-2 保存失敗(削除): 復旧後の再試行で削除される", (await names()).length === 3 && (await pGroups()).length === 3);

  await begin52("seed");
  await click("[data-role=sort-toggle]");
  await wait();
  await breakSave();
  await clickIn('.group-row[data-id="tmp-g1"]', "[data-role=move-down]");
  await wait();
  check("5-2 保存失敗(並び替え): 失敗を明示し、順序・保存データは変わらない", (await text("[data-role=store-error]"))?.includes("保存できませんでした") && JSON.stringify(await names()) === JSON.stringify(["OLL", "PLL", "F2L", "その他"]) && (await rawKey()) === seedText52());
  await fixSave();
  await clickIn('.group-row[data-id="tmp-g1"]', "[data-role=move-down]");
  await wait();
  check("5-2 保存失敗(並び替え): 復旧後の再試行で保存される", JSON.stringify((await pGroups()).map((g) => g.id)) === JSON.stringify(["tmp-g2", "tmp-g1", "tmp-g3", "tmp-g4"]) && !(await exists("[data-role=store-error]")));

  // 手順・設定の未保存の変更(5-3/5-6の範囲)は、グループ操作で永続保存データに混入しない
  await begin52("seed");
  const statusChange52 = await sm("m=>m.cycleStatus('tmp-a1')");
  await sm("m=>{m.setListMode('compact');return 1}");
  await go("#/");
  await addUi("混入確認");
  const pm = await persisted();
  const expectedStatus52 = structuredClone(seedGroups52.algorithms);
  expectedStatus52.find((a) => a.id === "tmp-a1").status = (expectedStatus52.find((a) => a.id === "tmp-a1").status + 1) % 3;
  check("5-4/5-6 statusと表示モードは即時保存し、後続グループ保存でも設定を維持", statusChange52.ok && pm.data.groups.length === 5 && canon(pm.data.algorithms) === canon(expectedStatus52) && canon(pm.data.settings) === canon({ orientation: { top: 2, front: 0 }, listMode: "compact" }), JSON.stringify(pm.data.settings));

  // 読み込みエラー: 保存データに触れず、操作を無効化し、復旧後に再試行できる
  const goodText = seedEnvelopeText({ listMode: "detail" });
  const badCases = [
    ["壊れたJSON", "{bad"],
    ["構造不正", JSON.stringify({ format: "cube-algorithm-data", schemaVersion: 1, appVersion: "x", data: { groups: "x" } })],
    ["未来のschemaVersion", JSON.stringify({ format: "cube-algorithm-data", schemaVersion: 99, appVersion: "x", data: { groups: [], algorithms: [], settings: {} } })],
  ];
  for (const [label, bad] of badCases) {
    seedMode = "off";
    await setSeedMode("off");
    await fresh();
    await ev(`localStorage.setItem(${JSON.stringify(SEED_STORAGE_KEY)}, ${JSON.stringify(bad)})`);
    await send("Page.reload");
    await sleep(700);
    const lm = (await text("[data-role=load-error]")) ?? "";
    check(`5-2 読み込みエラー(${label}): エラー画面を表示し、グループ操作を提供せず、保存データを変更しない`, lm.length > 0 && !(await exists("[data-role=add-group]")) && (await exists("[data-role=retry-load]")) && (await exists("[data-role=reload-page]")) && (await rawKey()) === bad, lm);
    check(`5-2 読み込みエラー(${label}): 他画面へ移動しても同じエラーで、データを書き込まない`, (await (async () => { await go("#/all"); await wait(); return (await exists("[data-role=load-error]")) && (await rawKey()) === bad; })()));
    await ev(`localStorage.setItem(${JSON.stringify(SEED_STORAGE_KEY)}, ${JSON.stringify(goodText)})`);
    await click("[data-role=retry-load]");
    await wait();
    await go("#/");
    await wait();
    check(`5-2 読み込みエラー(${label}): 復旧後に再試行すると通常画面へ戻る`, !(await exists("[data-role=load-error]")) && JSON.stringify(await names()) === JSON.stringify(["OLL", "PLL", "F2L", "その他"]), JSON.stringify(await names()));
  }
  seedMode = "seed";
  await setSeedMode("seed", detailForExisting ? "detail" : "compact");

  // ===== STEP 5-3: 手順の永続管理 =====
  await begin52("seed");
  const seedText53 = seedText52();
  const command53 = "R\u3000U\nR\u2019 U\u2019";
  const initialCommand53 = "F\u3000R\u2019\nU";
  await go("#/new?group=tmp-g2&from=%2Fall");
  await setField("[data-role=name]", "  永続手順  ");
  await setField("[data-role=group]", "tmp-g2");
  await setField("[data-role=command]", command53);
  await setField("[data-role=comment]", "日本語コメント\n2行目");
  check("5-3 新規登録: 保存前は一覧・件数・永続データを変更せず、初期statusは未習", (await text("[data-role=status]")) === "未習" && (await rawKey()) === seedText53 && (await sm("m=>m.countAlgorithms()")) === 12);
  await click("[data-role=initial-link]");
  await wait();
  await click('[data-role=mode][value="command"]');
  await setField("[data-role=initial-command]", initialCommand53);
  await click('[data-role=mode][value="auto"]');
  await click('[data-role=mode][value="manual"]');
  await click('[data-role=mode][value="command"]');
  check("5-3 初期状態: 3方式切替後も入力原文を保持し、センターは編集不可", (await val("[data-role=initial-command]")) === initialCommand53 && (await ev(`document.querySelector('[data-role=net-cell][data-index="4"]').disabled`)));
  await click('[data-role=mode][value="manual"]');
  const manualTurn53 = await ev(`(()=>{const cells=[...document.querySelectorAll('[data-role=net-cell]')];const palette=[...document.querySelectorAll('[data-role=palette-color]')];const idByName=new Map(palette.map(button=>[button.textContent,Number(button.dataset.color)]));const original=cells.map(cell=>idByName.get(cell.getAttribute('aria-label').split(' ')[1].replace('（固定）','')));if(original.some(color=>!Number.isInteger(color)))return false;const next=[...original];const sideFaces=[1,2,3,4];sideFaces.forEach((face,index)=>{const sourceFace=sideFaces[(index+1)%sideFaces.length];for(let cell=0;cell<3;cell++)next[face*9+cell]=original[sourceFace*9+cell]});for(const face of sideFaces)for(let cell=0;cell<3;cell++){const index=face*9+cell;if(original[index]===next[index])continue;const button=palette.find(item=>Number(item.dataset.color)===next[index]);if(!button)return false;button.click();cells[index].click()}return true})()`);
  const manualPreview53 = await waitUntil(
    () => ev(`JSON.stringify({state:document.querySelector('[data-role=preview-status]')?.dataset.state,text:document.querySelector('[data-role=preview-status]')?.textContent})`).then(JSON.parse),
    (preview) => preview.state === "ready" || preview.state === "error",
    "5-3 手動初期状態の物理検証とpreview",
  );
  await click("[data-role=apply]");
  await wait();
  check("5-3 初期状態: 設定反映は親下書きだけを更新し、親保存までは永続データを変更しない", manualTurn53 && manualPreview53.state === "ready" && (await text("[data-role=initial-mode]")) === "手動色指定" && (await rawKey()) === seedText53, JSON.stringify({ manualTurn53, manualPreview53, mode: await text("[data-role=initial-mode]"), rawUnchanged: (await rawKey()) === seedText53 }));
  await click("[data-role=save]");
  await wait();
  let saved53 = await persisted();
  let added53 = saved53.data.algorithms.find((a) => a.name === "永続手順");
  if (!added53) throw new Error("5-3 新規登録が確定せず、保存対象の永続手順が見つかりません");
  const savedColors53 = added53.initial?.colors;
  check("5-3 新規登録: 一意ID・trim済み名前・group・comment・status初期値を保存し画面へ反映", !!added53 && /^a-[A-Za-z0-9-]+$/.test(added53.id) && added53.groupId === "tmp-g2" && added53.comment === "日本語コメント\n2行目" && added53.status === 0 && (await state()).hash === "#/all" && (await text("[data-role=summary]")) === "全手順 13件");
  check("5-3 新規登録: コマンドと初期コマンドの原文・54色・手動配置を保存", added53.command === command53 && added53.initial?.mode === "manual" && added53.initial?.command === initialCommand53 && Array.isArray(savedColors53) && savedColors53.length === 54 && savedColors53[0] !== savedColors53[9] && savedColors53.filter((c) => c === 2).length === 9, JSON.stringify({ command: added53.command, initial: added53.initial }));
  check("5-3 新規登録: 所属件数と全手順一覧の重複なし", (await sm("m=>m.getGroup('tmp-g2').count")) === 4 && (await ids()).length === 13 && new Set(await ids()).size === 13);
  await reloadKeep();
  check("5-3 新規登録: 再読み込み後も原文・日本語・所属・初期状態・色配置を復元", (await persisted()).data.algorithms.find((a) => a.id === added53.id)?.command === command53 && (await persisted()).data.algorithms.find((a) => a.id === added53.id)?.initial.colors?.length === 54 && (await ids()).includes(added53.id));

  await begin52("seed");
  await go("#/new?group=tmp-g2&from=%2Fall");
  const invalidRaw53 = await rawKey();
  await click("[data-role=save]");
  await wait();
  check("5-3 入力検証: 空名・空commandを拒否してフォームと保存データを維持", (await shown("[data-role=error-name]")) && (await shown("[data-role=error-command]")) && (await rawKey()) === invalidRaw53);
  await setField("[data-role=name]", "OLL 手順A");
  await setField("[data-role=command]", "R");
  await click("[data-role=save]");
  await wait();
  check("5-3 入力検証: 全グループの重複名を拒否", (await text("[data-role=error-name]")).includes("同じ名前") && (await rawKey()) === invalidRaw53);
  await setField("[data-role=name]", "検証手順");
  await setField("[data-role=command]", "R X");
  await click("[data-role=save]");
  await wait();
  check("5-3 入力検証: 不正文法を拒否し保存しない", (await shown("[data-role=error-command]")) && (await rawKey()) === invalidRaw53);

  await begin52("seed");
  await go("#/new?group=tmp-g2&from=%2Fall");
  await setField("[data-role=name]", "保存再試行手順");
  await setField("[data-role=command]", "R U");
  const formFailureRaw53 = await rawKey();
  await breakSave();
  await click("[data-role=save]");
  await wait();
  check("5-3 保存失敗(フォーム): 共通エラーだけを表示し入力・永続データを維持", (await shown("[data-role=store-error]")) && !(await shown("[data-role=error-name]")) && (await val("[data-role=name]")) === "保存再試行手順" && (await rawKey()) === formFailureRaw53);
  await fixSave();
  await click("[data-role=save]");
  await wait();
  check("5-3 保存失敗(フォーム): 再試行後にだけ新規手順を確定", (await persisted()).data.algorithms.some((a) => a.name === "保存再試行手順") && (await ids()).length === 13);

  await begin52("seed");
  const idsBeforeEdit53 = (await persisted()).data.algorithms.map((a) => a.id);
  await go("#/edit/tmp-a4?from=%2Fall");
  const editCommand53 = "R\u3000U\u2019\nF";
  await setField("[data-role=name]", "F2L 1 永続変更");
  await setField("[data-role=group]", "tmp-g1");
  await setField("[data-role=command]", editCommand53);
  await setField("[data-role=comment]", "編集後のコメント");
  await click("[data-role=initial-link]");
  await wait();
  await click('[data-role=mode][value="command"]');
  await setField("[data-role=initial-command]", "U\u3000R\u2019");
  await click("[data-role=apply]");
  await wait();
  await click("[data-role=save]");
  await wait();
  saved53 = await persisted();
  const edited53 = saved53.data.algorithms.find((a) => a.id === "tmp-a4");
  check("5-3 編集: ID・自由位置を維持し、名前・原文command・comment・group・初期状態を保存", edited53?.name === "F2L 1 永続変更" && edited53.command === editCommand53 && edited53.comment === "編集後のコメント" && edited53.groupId === "tmp-g1" && edited53.initial.mode === "command" && edited53.initial.command === "U\u3000R\u2019" && eq(saved53.data.algorithms.map((a) => a.id), idsBeforeEdit53));
  check("5-3 編集: 変更前後のグループ件数・一覧を更新し重複表示しない", (await sm("m=>m.getGroup('tmp-g1').count")) === 5 && (await sm("m=>m.getGroup('tmp-g3').count")) === 2 && new Set(await ids()).size === (await ids()).length);
  await reloadKeep();
  check("5-3 編集: 再読み込み後も編集内容とグループ関連を維持", (await persisted()).data.algorithms.find((a) => a.id === "tmp-a4")?.command === editCommand53 && (await persisted()).data.algorithms.find((a) => a.id === "tmp-a4")?.groupId === "tmp-g1");

  await begin52("seed");
  const deleteRaw53 = await rawKey();
  await go("#/edit/tmp-a9?from=%2Fall");
  await click("[data-role=delete]");
  check("5-3 削除: 既存確認を表示し、確認を開いただけでは変更しない", await visible("[data-role=delete-confirm]") && (await rawKey()) === deleteRaw53);
  await click("[data-role=cancel-delete]");
  check("5-3 削除: キャンセルでは保存データ・手順数を維持", !(await visible("[data-role=delete-confirm]")) && (await rawKey()) === deleteRaw53 && (await sm("m=>m.countAlgorithms()")) === 12);
  await click("[data-role=delete]");
  await breakSave();
  await click("[data-role=confirm-delete]");
  await wait();
  check("5-3 保存失敗(削除): 日本語エラーと確認を残し、対象を維持", await visible("[data-role=delete-confirm]") && (await text("[data-role=delete-error]")).includes("保存できませんでした") && !!(await sm("m=>m.getAlgorithm('tmp-a9')")) && (await rawKey()) === deleteRaw53);
  await fixSave();
  await click("[data-role=confirm-delete]");
  await wait();
  check("5-3 削除: 再試行後は対象だけ削除し一覧・件数を更新", (await state()).hash === "#/all" && (await ids()).length === 11 && !(await ids()).includes("tmp-a9") && (await persisted()).data.algorithms.length === 11);
  await reloadKeep();
  check("5-3 削除: 再読み込み後も対象の削除を維持", !(await ids()).includes("tmp-a9") && (await text("[data-role=summary]")) === "全手順 11件");

  await begin52("seed");
  const rawBeforeStatus53 = await rawKey();
  await go("#/all");
  await clickIn(rowSel("tmp-a2"), "[data-role=status]");
  await wait();
  await go("#/edit/tmp-a1?from=%2Fall");
  await setField("[data-role=comment]", "対象だけ保存");
  await click("[data-role=save]");
  await wait();
  saved53 = await persisted();
  check("5-3/5-4 保存対象分離: 別手順の確定statusを保ち、編集対象だけ更新", saved53.data.algorithms.find((a) => a.id === "tmp-a1").comment === "対象だけ保存" && saved53.data.algorithms.find((a) => a.id === "tmp-a2").status === 2 && (await sm("m=>m.getAlgorithm('tmp-a2').status")) === 2 && rawBeforeStatus53 !== await rawKey());

  await begin52("seed");
  await go("#/all");
  let statusData54 = await persisted();
  const statusBefore54 = statusData54.data.algorithms.find((a) => a.id === "tmp-a1").status;
  const rawBefore54 = await rawKey();
  await breakSave();
  await clickIn(rowSel("tmp-a1"), "[data-role=status]");
  await wait();
  check("5-4 保存失敗(詳細一覧): status表示・色・確定データを維持し、日本語エラーを表示", (await text(`${rowSel("tmp-a1")} [data-role=status]`)) === "習得済" && await ev(`document.querySelector('.algo-row[data-id=tmp-a1] [data-role=status]').classList.contains('status-mastered')`) && (await text("[data-role=store-error]")).includes("保存できませんでした") && (await rawKey()) === rawBefore54 && (await sm("m=>m.getAlgorithm('tmp-a1').status")) === statusBefore54);
  await fixSave();
  await clickIn(rowSel("tmp-a1"), "[data-role=status]");
  await wait();
  statusData54 = await persisted();
  check("5-4 保存失敗(詳細一覧): 再試行後にstatusと色を確定", (await text(`${rowSel("tmp-a1")} [data-role=status]`)) === "未習" && await ev(`document.querySelector('.algo-row[data-id=tmp-a1] [data-role=status]').classList.contains('status-none')`) && statusData54.data.algorithms.find((a) => a.id === "tmp-a1").status === 0 && !(await exists("[data-role=store-error]")));

  await begin52("seed");
  await go("#/all");
  const freeOrder54 = await ids();
  await click("[data-role=sort-status]");
  await wait();
  await clickIn(rowSel("tmp-a2"), "[data-role=status]");
  await wait();
  statusData54 = await persisted();
  const sortedIds54 = statusData54.data.algorithms.map((a, index) => ({ id: a.id, status: a.status, index })).sort((a, b) => a.status - b.status || a.index - b.index).map((a) => a.id);
  check("5-4 習得状況順での変更: 保存成功後に表示位置を更新し同一状況内の自由順を維持", eq(await ids(), sortedIds54) && statusData54.data.algorithms.find((a) => a.id === "tmp-a2").status === 2);
  check("5-4 習得状況順での変更は保存済み自由順を変更しない", eq(statusData54.data.algorithms.map((a) => a.id), freeOrder54));
  await click("[data-role=sort-free]");
  await wait();
  check("5-4 自由順へ戻しても元の配列順", eq(await ids(), freeOrder54));

  await begin52("seed");
  await go("#/all");
  await click("[data-role=mode-compact]");
  await wait();
  const compactStatusBefore54 = (await persisted()).data.algorithms.find((a) => a.id === "tmp-a3").status;
  await clickIn(rowSel("tmp-a3"), "[data-role=status]");
  await wait();
  check("5-4 簡易表示でstatusを即時保存し、簡易表示・行高を維持", (await persisted()).data.algorithms.find((a) => a.id === "tmp-a3").status === (compactStatusBefore54 + 1) % 3 && (await modeIs()).compact && await ev(`Math.abs(document.querySelector('.algo-row[data-id=tmp-a3]').getBoundingClientRect().height-36)<1`));
  await reloadKeep();
  check("5-4 再読み込み後も簡易表示で保存済みstatusを復元", (await algos()).find((a) => a.id === "tmp-a3").status === ["未習", "練習中", "習得済"][(compactStatusBefore54 + 1) % 3]);

  await begin52("seed");
  await go("#/new?group=tmp-g2&from=%2Fall");
  const newStatusRaw54 = await rawKey();
  await setField("[data-role=name]", "status下書き新規");
  await setField("[data-role=command]", "R");
  await click("[data-role=status]");
  check("5-4 新規フォームstatusは下書きで、保存までは永続データを変更しない", (await text("[data-role=status]")) === "練習中" && (await rawKey()) === newStatusRaw54 && (await sm("m=>m.countAlgorithms()")) === 12);
  await click("[data-role=save]");
  await wait();
  check("5-4 新規フォームのstatusは保存時に確定", (await persisted()).data.algorithms.find((a) => a.name === "status下書き新規")?.status === 1);

  await begin52("seed");
  await go("#/edit/tmp-a1?from=%2Fall");
  const editStatusRaw54 = await rawKey();
  await click("[data-role=status]");
  check("5-4 編集フォームでstatusだけ変更しても未保存変更として維持", (await text("[data-role=status]")) === "未習" && (await rawKey()) === editStatusRaw54);
  await click("[data-role=cancel]");
  check("5-4 statusだけの変更も離脱確認を表示", await visible("[data-role=leave-confirm]") && (await rawKey()) === editStatusRaw54);
  await click("[data-role=discard]");
  await wait();
  check("5-4 編集キャンセルでstatus下書きを破棄", (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").status === 2 && (await rawKey()) === editStatusRaw54);

  await begin52("seed");
  await go("#/edit/tmp-a1?from=%2Fall");
  await click("[data-role=status]");
  await click("[data-role=initial-link]");
  await wait();
  await click('[data-role=mode][value="command"]');
  await setField("[data-role=initial-command]", "R U");
  await click("[data-role=apply]");
  await wait();
  check("5-4 初期状態設定との往復でstatus下書きを維持し、親保存前は未確定", (await text("[data-role=status]")) === "未習" && (await rawKey()) === seedText52());
  await breakSave();
  await click("[data-role=save]");
  await wait();
  check("5-4 保存失敗(編集フォーム): status下書き・旧表示・永続データを維持しエラー表示", (await text("[data-role=status]")) === "未習" && (await text("[data-role=store-error]")).includes("保存できませんでした") && (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").status === 2 && (await rawKey()) === seedText52());
  await fixSave();
  await click("[data-role=save]");
  await wait();
  check("5-4 保存失敗(編集フォーム): 再試行後にstatusと初期状態を同時保存", (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").status === 0 && (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").initial.mode === "command");

  await begin52("seed");
  await go("#/play/tmp-a1?from=%2Fall");
  await waitCube();
  const playerStatusBefore54 = await text("[data-role=status]");
  const playerOrbitBefore54 = await orbit();
  const playerFacesBefore54 = await faceColors();
  const playerRawBefore54 = await rawKey();
  await breakSave();
  await click("[data-role=status]");
  check("5-4 保存失敗(3D): status表示を維持し、日本語エラーを出してキューブを再生成しない", (await text("[data-role=status]")) === playerStatusBefore54 && (await text("[data-role=status-error]")).includes("保存できませんでした") && (await twistyCount()) === 1 && eq(await faceColors(), playerFacesBefore54) && eq(await orbit(), playerOrbitBefore54) && (await rawKey()) === playerRawBefore54);
  await fixSave();
  await click("[data-role=status]");
  const playerStatusAfter54 = await text("[data-role=status]");
  check("5-4 3D status再試行: 成功時だけ文字・色・永続データを更新し視点・プレイヤーを維持", playerStatusAfter54 !== playerStatusBefore54 && !(await visible("[data-role=status-error]")) && (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").status === 0 && (await twistyCount()) === 1 && eq(await faceColors(), playerFacesBefore54) && eq(await orbit(), playerOrbitBefore54));
  await click("[data-role=back]");
  await wait();
  check("5-4 3D画面から一覧へ戻ってもstatusを共有", (await algos()).find((a) => a.id === "tmp-a1").status === "未習");

  await begin52("seed");
  await go("#/group/tmp-g1");
  const orderBefore53 = (await persisted()).data.algorithms.map((a) => a.id);
  const groupOrderBefore53 = orderBefore53.filter((id) => ["tmp-a1", "tmp-a2", "tmp-a5", "tmp-a10"].includes(id));
  await click("[data-role=reorder-toggle]");
  await clickIn(rowSel("tmp-a1"), "[data-role=move-down]");
  await wait();
  let orderAfter53 = (await persisted()).data.algorithms.map((a) => a.id);
  check("5-3 グループ別並び替え: 保存し、他グループの相対順を維持", eq(orderAfter53.filter((id) => ["tmp-a1", "tmp-a2", "tmp-a5", "tmp-a10"].includes(id)), [groupOrderBefore53[1], groupOrderBefore53[0], ...groupOrderBefore53.slice(2)]) && eq(orderAfter53.filter((id) => !["tmp-a1", "tmp-a2", "tmp-a5", "tmp-a10"].includes(id)), orderBefore53.filter((id) => !["tmp-a1", "tmp-a2", "tmp-a5", "tmp-a10"].includes(id))));
  await reloadKeep();
  check("5-3 グループ別並び替え: 再読み込み後も順序を維持", eq((await ids()), ["tmp-a2", "tmp-a1", "tmp-a5", "tmp-a10"]));

  await begin52("seed");
  await go("#/all");
  const allOrder53 = (await persisted()).data.algorithms.map((a) => a.id);
  await click("[data-role=reorder-toggle]");
  await clickIn(rowSel(allOrder53[0]), "[data-role=move-down]");
  await wait();
  orderAfter53 = (await persisted()).data.algorithms.map((a) => a.id);
  check("5-3 全手順並び替え: 隣接移動を永続化", orderAfter53[0] === allOrder53[1] && orderAfter53[1] === allOrder53[0]);
  const sortedOrder53 = [...orderAfter53];
  await click("[data-role=sort-name]");
  await wait();
  await click("[data-role=sort-status]");
  await wait();
  check("5-3 名前順・習得状況順: 表示ソートは自由順を永続データで変えない", eq((await persisted()).data.algorithms.map((a) => a.id), sortedOrder53));
  await click("[data-role=sort-free]");
  await click("[data-role=reorder-toggle]");
  await wait();
  const orderBeforeFailure53 = await rawKey();
  await breakSave();
  await clickIn(rowSel(orderAfter53[0]), "[data-role=move-down]");
  await wait();
  check("5-3 保存失敗(並び替え): 日本語エラーを表示し順序・保存データを維持", (await text("[data-role=store-error]")).includes("保存") && eq((await persisted()).data.algorithms.map((a) => a.id), sortedOrder53) && (await rawKey()) === orderBeforeFailure53);
  await fixSave();
  await clickIn(rowSel(orderAfter53[0]), "[data-role=move-down]");
  await wait();
  check("5-3 保存失敗(並び替え): 再試行後にだけ順序を確定", eq((await persisted()).data.algorithms.map((a) => a.id), [sortedOrder53[1], sortedOrder53[0], ...sortedOrder53.slice(2)]));

  // ===== STEP 5-5: Pointer Eventsによるドラッグ並び替え =====
  await begin52("seed");
  await go("#/");
  await click("[data-role=sort-toggle]");
  await wait();
  const homeBefore55 = (await persisted()).data.groups.map((group) => group.id);
  const homeDragBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();const l=document.querySelector('.group-row:last-child').getBoundingClientRect();const u=document.querySelector('[data-role=group-list]').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,tx:l.x+l.width/2,ty:l.y+l.height/2,top:u.top,bottom:u.bottom}})()`);
  await ev("(()=>{window.__dragWrites55=0;window.__dragSet55=Storage.prototype.setItem;Storage.prototype.setItem=function(...args){window.__dragWrites55++;return window.__dragSet55.apply(this,args)};return true})()");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: homeDragBox55.x, y: homeDragBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: homeDragBox55.x, y: homeDragBox55.y, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: homeDragBox55.x, y: homeDragBox55.y + (homeDragBox55.ty - homeDragBox55.y) * i / 8, button: "left", buttons: 1 });
  }
  const homeMidDrag55 = (await persisted()).data.groups.map((group) => group.id);
  const dragState55 = await ev(`JSON.stringify({placeholder:!!document.querySelector('[data-role=drag-placeholder]'),writes:window.__dragWrites55,active:document.documentElement.classList.contains('drag-selecting')})`).then(JSON.parse);
  check("5-5 ホームのマウスドラッグ中は仮順序だけを表示し、保存しない", dragState55.placeholder && dragState55.active && dragState55.writes === 0 && eq(homeMidDrag55, homeBefore55));
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: homeDragBox55.tx, y: homeDragBox55.ty, button: "left", buttons: 0, clickCount: 1 });
  await wait();
  const homeAfter55 = (await persisted()).data.groups.map((group) => group.id);
  const homeWrites55 = await ev("window.__dragWrites55");
  check("5-5 ホームはドロップ時に1回だけ保存し、先頭グループを末尾へ移動", eq(homeAfter55, [...homeBefore55.slice(1), homeBefore55[0]]) && homeWrites55 === 1 && eq(await ev(`JSON.stringify([...document.querySelectorAll('.group-row')].map(r=>r.dataset.id))`).then(JSON.parse), homeAfter55));
  await ev("Storage.prototype.setItem=window.__dragSet55;true");

  const sameRaw55 = await rawKey();
  const sameOrder55 = (await persisted()).data.groups.map((group) => group.id);
  await ev("(()=>{window.__sameWrites55=0;window.__sameSet55=Storage.prototype.setItem;Storage.prototype.setItem=function(...args){window.__sameWrites55++;return window.__sameSet55.apply(this,args)};return true})()");
  const sameBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2}})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: sameBox55.x, y: sameBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: sameBox55.x, y: sameBox55.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: sameBox55.x, y: sameBox55.y + 8, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: sameBox55.x, y: sameBox55.y + 8, button: "left", buttons: 0, clickCount: 1 });
  await wait();
  const sameWrites55 = await ev("window.__sameWrites55");
  await ev("Storage.prototype.setItem=window.__sameSet55;true");
  check("5-5 同じ位置へのドロップは順序・保存データを変えずlocalStorageへ書き込まない", eq((await persisted()).data.groups.map((group) => group.id), sameOrder55) && (await rawKey()) === sameRaw55 && sameWrites55 === 0);

  const failOrder55 = (await persisted()).data.groups.map((group) => group.id);
  const failRaw55 = await rawKey();
  const failBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();const l=document.querySelector('.group-row:last-child').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,ty:l.y+l.height/2}})()`);
  await breakSave();
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: failBox55.x, y: failBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: failBox55.x, y: failBox55.y, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: failBox55.x, y: failBox55.y + (failBox55.ty - failBox55.y) * i / 8, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: failBox55.x, y: failBox55.ty, button: "left", buttons: 0, clickCount: 1 });
  await wait();
  const failRestored55 = eq((await persisted()).data.groups.map((group) => group.id), failOrder55) && (await rawKey()) === failRaw55 && (await text("[data-role=store-error]")).includes("保存できませんでした");
  await fixSave();
  check("5-5 保存失敗時は元の並び順・保存データへ戻し、日本語エラーを表示", failRestored55);
  const retryBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();const l=document.querySelector('.group-row:last-child').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,ty:l.y+l.height/2}})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: retryBox55.x, y: retryBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: retryBox55.x, y: retryBox55.y, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: retryBox55.x, y: retryBox55.y + (retryBox55.ty - retryBox55.y) * i / 8, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: retryBox55.x, y: retryBox55.ty, button: "left", buttons: 0, clickCount: 1 });
  await wait();
  check("5-5 保存復旧後のドラッグ再試行で順序を確定", eq((await persisted()).data.groups.map((group) => group.id), [...failOrder55.slice(1), failOrder55[0]]) && !(await exists("[data-role=store-error]")));

  const homeCancelRaw55 = await rawKey();
  const homeCancelIds55 = (await persisted()).data.groups.map((group) => group.id);
  const cancelBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();const l=document.querySelector('.group-row:last-child').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,ty:l.y+l.height/2}})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cancelBox55.x, y: cancelBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cancelBox55.x, y: cancelBox55.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cancelBox55.x, y: cancelBox55.ty, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 4, y: 4, button: "left", buttons: 0, clickCount: 1 });
  await wait();
  check("5-5 一覧外へのドロップはキャンセルされ、表示順・保存データを復元", eq((await persisted()).data.groups.map((group) => group.id), homeCancelIds55) && (await rawKey()) === homeCancelRaw55 && !(await exists("[data-role=drag-placeholder]")));

  const multiBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2}})()`);
  const multiOrder55 = (await persisted()).data.groups.map((group) => group.id);
  const multiRaw55 = await rawKey();
  await ev("document.addEventListener('pointerdown',e=>window.__multiPointerId55=e.pointerId,{capture:true,once:true});true");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: multiBox55.x, y: multiBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: multiBox55.x, y: multiBox55.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: multiBox55.x, y: multiBox55.y + 16, button: "left", buttons: 1 });
  await ev("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',pointerId:window.__multiPointerId55+1,isPrimary:false,button:0}));true");
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: multiBox55.x, y: multiBox55.y + 16, button: "left", buttons: 0, clickCount: 1 });
  check("5-5 複数ポインター開始時は進行中ドラッグを取消し、順序・保存データを維持", eq((await persisted()).data.groups.map((group) => group.id), multiOrder55) && (await rawKey()) === multiRaw55 && !(await exists("[data-role=drag-placeholder]")) && !(await ev("document.documentElement.classList.contains('drag-selecting')")));

  const cancelPointerBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2}})()`);
  const cancelPointerOrder55 = (await persisted()).data.groups.map((group) => group.id);
  const cancelPointerRaw55 = await rawKey();
  await ev("document.addEventListener('pointerdown',e=>window.__cancelPointerId55=e.pointerId,{capture:true,once:true});true");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cancelPointerBox55.x, y: cancelPointerBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cancelPointerBox55.x, y: cancelPointerBox55.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cancelPointerBox55.x, y: cancelPointerBox55.y + 16, button: "left", buttons: 1 });
  await ev("document.querySelector('[data-role=drag-handle]').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerType:'mouse',pointerId:window.__cancelPointerId55}));true");
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cancelPointerBox55.x, y: cancelPointerBox55.y + 16, button: "left", buttons: 0, clickCount: 1 });
  check("5-5 pointercancelでドラッグを取消し、順序・保存データ・状態を復元", eq((await persisted()).data.groups.map((group) => group.id), cancelPointerOrder55) && (await rawKey()) === cancelPointerRaw55 && !(await exists("[data-role=drag-placeholder]")) && !(await ev("document.documentElement.classList.contains('drag-selecting')")));

  const cleanupBox55 = await ev(`(()=>{const h=document.querySelector('.group-row:first-child [data-role=drag-handle]').getBoundingClientRect();const l=document.querySelector('.group-row:last-child').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,ty:l.y+l.height/2}})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cleanupBox55.x, y: cleanupBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: cleanupBox55.x, y: cleanupBox55.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cleanupBox55.x, y: cleanupBox55.ty, button: "left", buttons: 1 });
  const cleanupWasDragging55 = await ev("document.documentElement.classList.contains('drag-selecting')");
  await go("#/all");
  check("5-5 画面遷移時にドラッグ状態とpointer captureをcleanup", cleanupWasDragging55 && !(await ev("document.documentElement.classList.contains('drag-selecting')")) && !(await exists("[data-role=drag-placeholder]")));

  await begin52("seed");
  await go("#/all");
  await click("[data-role=reorder-toggle]");
  await wait();
  check("5-5 全手順・詳細表示の自由順だけにドラッグハンドルを表示", (await ev(`document.querySelectorAll('[data-role=drag-handle]').length`)) === (await ids()).length && !(await exists("[data-role=edit]")));
  await click("[data-role=sort-name]");
  check("5-5 名前順では並び替え終了・ドラッグハンドル非表示", !(await exists("[data-role=drag-handle]")) && !(await exists("[data-role=move-up]")));
  await click("[data-role=sort-free]");
  await click("[data-role=mode-compact]");
  await click("[data-role=reorder-toggle]");
  await wait();
  check("5-5 全手順・簡易表示にもドラッグハンドルを表示し横はみ出しなし", (await ev(`document.querySelectorAll('[data-role=drag-handle]').length`)) === (await ids()).length && await noOverflow());
  const handleMetrics55 = await ev(`JSON.stringify([...document.querySelectorAll('[data-role=drag-handle]')].map(h=>{const s=getComputedStyle(h,'::after');return {height:h.getBoundingClientRect().height,top:s.top,bottom:s.bottom}}))`).then(JSON.parse);
  check("5-5 ハンドルは表示高さ26px・縦タップ領域44pxを確保", handleMetrics55.length > 0 && handleMetrics55.every((m) => Math.abs(m.height - 26) < 1 && m.top === "-9px" && m.bottom === "-9px"));

  await click("[data-role=mode-detail]");
  await click("[data-role=reorder-toggle]");
  await ev("window.scrollTo(0,0);true");
  await wait();
  const autoBox55 = await ev(`(()=>{const h=document.querySelector('.algo-row:first-child [data-role=drag-handle]').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,width:window.innerWidth,height:window.innerHeight,devicePixelRatio:window.devicePixelRatio,scrollHeight:document.documentElement.scrollHeight,scrollable:document.documentElement.scrollHeight>window.innerHeight+20}})()`);
  const autoOrder55 = await ids();
  const autoRaw55 = await rawKey();
  await ev(`(()=>{const trace=window.__dragTrace55=[];const log=(type,extra={})=>trace.push({type,perf:performance.now(),wall:Date.now(),scrollY:window.scrollY,...extra});const request=window.requestAnimationFrame.bind(window);window.requestAnimationFrame=(callback)=>{let frameId;frameId=request(time=>{log('raf-run',{frameId,time});callback(time)});log('raf-request',{frameId});return frameId};const cancel=window.cancelAnimationFrame.bind(window);window.cancelAnimationFrame=frameId=>{log('raf-cancel',{frameId});return cancel(frameId)};const scroll=window.scrollBy.bind(window);window.scrollBy=(...args)=>{const before=window.scrollY;log('scrollBy-before',{args,before});const result=scroll(...args);log('scrollBy-after',{before,after:window.scrollY});return result};window.addEventListener('pointermove',e=>log('pointermove-capture',{pointerId:e.pointerId,clientY:e.clientY,eventTime:e.timeStamp,target:e.target?.dataset?.role}),true);window.addEventListener('pointermove',e=>log('pointermove-handled',{pointerId:e.pointerId,clientY:e.clientY,eventTime:e.timeStamp,target:e.target?.dataset?.role}));window.addEventListener('keydown',e=>log('keydown-capture',{key:e.key,eventTime:e.timeStamp}),true);window.addEventListener('keydown',e=>log('keydown-handled',{key:e.key,eventTime:e.timeStamp}));return true})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: autoBox55.x, y: autoBox55.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: autoBox55.x, y: autoBox55.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: autoBox55.x, y: autoBox55.y + 16, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: autoBox55.x, y: autoBox55.height - 1, button: "left", buttons: 1 });
  const autoDownStart55 = await ev("performance.now()");
  await sleep(500);
  const autoDownSample55 = await ev(`(()=>{const mark={perf:performance.now(),wall:Date.now(),scrollY:window.scrollY};window.__dragTrace55.push({type:'down-sample',...mark});return mark})()`);
  const autoDownY55 = autoDownSample55.scrollY;
  const autoDownMs55 = autoDownSample55.perf - autoDownStart55;
  await ev(`window.__dragTrace55.push({type:'center-send',perf:performance.now(),wall:Date.now(),scrollY:window.scrollY})`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: autoBox55.x, y: Math.floor(autoBox55.height / 2), button: "left", buttons: 1 });
  const autoCenterAck55 = await ev(`(()=>{const mark={type:'center-ack',perf:performance.now(),wall:Date.now(),scrollY:window.scrollY};window.__dragTrace55.push(mark);return mark})()`);
  const autoCenterHandledY55 = await ev(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(window.scrollY))))`);
  const autoStoppedY55 = await ev("window.scrollY");
  const centerTrace55 = await ev(`JSON.stringify(window.__dragTrace55.filter(e=>['center-send','pointermove-capture','raf-cancel','pointermove-handled','center-ack','scrollBy-before','scrollBy-after','raf-request','raf-run'].includes(e.type)))`).then(JSON.parse);
  const centerCapture55 = centerTrace55.find((event) => event.type === "pointermove-capture" && event.clientY === Math.floor(autoBox55.height / 2));
  const centerHandled55 = centerTrace55.find((event) => event.type === "pointermove-handled" && event.clientY === Math.floor(autoBox55.height / 2));
  const centerRafCancel55 = centerTrace55.find((event) => event.type === "raf-cancel" && centerCapture55 && event.perf >= centerCapture55.perf && centerHandled55 && event.perf <= centerHandled55.perf);
  const centerLastScroll55 = centerTrace55.filter((event) => event.type === "scrollBy-before" && centerCapture55 && event.perf <= centerCapture55.perf).at(-1);
  const centerScrollAfterHandled55 = !!centerHandled55 && centerTrace55.some((event) => event.type === "scrollBy-before" && event.perf > centerHandled55.perf);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: autoBox55.x, y: 1, button: "left", buttons: 1 });
  await sleep(320);
  const autoUpY55 = await ev("window.scrollY");
  await ev(`window.__dragTrace55.push({type:'cancel-send',perf:performance.now(),wall:Date.now(),scrollY:window.scrollY})`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  const autoCancelHandledY55 = await ev(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(window.scrollY))))`);
  const autoCancelY55 = await ev("window.scrollY");
  const cancelTrace55 = await ev(`JSON.stringify(window.__dragTrace55.filter(e=>['cancel-send','keydown-capture','keydown-handled','raf-cancel','scrollBy-before','scrollBy-after','raf-request','raf-run'].includes(e.type)&&((e.type==='cancel-send')||e.perf>window.__dragTrace55.find(x=>x.type==='cancel-send').perf)))`).then(JSON.parse);
  const cancelSend55 = cancelTrace55.find((event) => event.type === "cancel-send");
  const cancelCapture55 = cancelTrace55.find((event) => event.type === "keydown-capture" && event.key === "Escape");
  const cancelHandled55 = cancelTrace55.find((event) => event.type === "keydown-handled" && event.key === "Escape");
  const cancelRafCancel55 = cancelTrace55.find((event) => event.type === "raf-cancel" && cancelCapture55 && event.perf >= cancelCapture55.perf && cancelHandled55 && event.perf <= cancelHandled55.perf);
  const cancelLastScroll55 = cancelTrace55.filter((event) => event.type === "scrollBy-before" && cancelCapture55 && event.perf <= cancelCapture55.perf).at(-1);
  const cancelScrollAfterHandled55 = !!cancelHandled55 && cancelTrace55.some((event) => event.type === "scrollBy-before" && event.perf > cancelHandled55.perf);
  const autoFinalOrder55 = await ids();
  const autoFinalRaw55 = await rawKey();
  const autoDragActive55 = await ev("document.documentElement.classList.contains('drag-selecting')");
  check("5-5 画面上下端で自動スクロールし、端を離れると停止・取消後も停止", autoBox55.scrollable && autoDownY55 > 20 && autoDownY55 * 1000 / autoDownMs55 <= 520 && centerCapture55 && centerHandled55 && centerRafCancel55 && !centerScrollAfterHandled55 && autoStoppedY55 === autoCenterHandledY55 && autoUpY55 < autoStoppedY55 && cancelSend55 && cancelCapture55 && cancelHandled55 && cancelRafCancel55 && !cancelScrollAfterHandled55 && autoCancelY55 === autoCancelHandledY55 && eq(autoFinalOrder55, autoOrder55) && autoFinalRaw55 === autoRaw55 && !autoDragActive55, JSON.stringify({ viewport: { width: autoBox55.width, height: autoBox55.height, devicePixelRatio: autoBox55.devicePixelRatio, scrollHeight: autoBox55.scrollHeight }, scrollY: { down: autoDownY55, stopped: autoStoppedY55, centerHandled: autoCenterHandledY55, up: autoUpY55, afterCancel: autoCancelY55, cancelHandled: autoCancelHandledY55 }, downMs: autoDownMs55, downSpeedPxPerSecond: autoDownY55 * 1000 / autoDownMs55, center: { send: centerTrace55.find((event) => event.type === "center-send"), capture: centerCapture55, rafCancel: centerRafCancel55, handled: centerHandled55, ack: autoCenterAck55, lastScrollByBeforeCapture: centerLastScroll55, scrollByAfterHandled: centerScrollAfterHandled55 }, cancel: { send: cancelSend55, capture: cancelCapture55, rafCancel: cancelRafCancel55, handled: cancelHandled55, lastScrollByBeforeCapture: cancelLastScroll55, scrollByAfterHandled: cancelScrollAfterHandled55 }, orderPreserved: eq(autoFinalOrder55, autoOrder55), storagePreserved: autoFinalRaw55 === autoRaw55, dragActive: autoDragActive55 }));

  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const touchBox55 = await ev(`(()=>{const h=document.querySelector('.algo-row:first-child [data-role=drag-handle]').getBoundingClientRect();const t=document.querySelector('.algo-row:nth-child(3)').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,tx:t.x+t.width/2,ty:t.y+t.height/2}})()`);
  const touchOrderBefore55 = await ids();
  const touchRawBefore55 = await rawKey();
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: touchBox55.x, y: touchBox55.y, id: 1 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: touchBox55.x, y: touchBox55.y + 16, id: 1 }] });
  const touchMid55 = await ev(`JSON.stringify({active:document.documentElement.classList.contains('drag-selecting'),placeholder:!!document.querySelector('[data-role=drag-placeholder]')})`).then(JSON.parse);
  check("5-5 Android相当のtouch pointerでドラッグ開始し、pointerup前は未保存", touchMid55.active && touchMid55.placeholder && (await rawKey()) === touchRawBefore55, JSON.stringify({ ...touchMid55, handle: touchBox55, currentOrder: await ids() }));
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: touchBox55.tx, y: touchBox55.ty, id: 1 }] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait();
  const touchOrderAfter55 = await ids();
  check("5-5 タッチのドロップ結果が永続化される", !eq(touchOrderAfter55, touchOrderBefore55) && eq((await persisted()).data.algorithms.map((algorithm) => algorithm.id).slice(0, touchOrderAfter55.length), touchOrderAfter55), JSON.stringify({ before: touchOrderBefore55, after: touchOrderAfter55 }));

  await click("[data-role=mode-detail]");
  await click("[data-role=reorder-toggle]");
  await go("#/group/tmp-g1");
  await click("[data-role=reorder-toggle]");
  check("5-5 グループ別・詳細表示でも自由順ドラッグを利用できる", (await ev(`document.querySelectorAll('[data-role=drag-handle]').length`)) === (await ids()).length);
  await click("[data-role=mode-compact]");
  await click("[data-role=reorder-toggle]");
  const groupCompact55 = await ev(`JSON.stringify({handles:document.querySelectorAll('[data-role=drag-handle]').length,rows:document.querySelectorAll('.algo-row').length,mode:document.querySelector('[data-role=mode-compact]')?.getAttribute('aria-pressed'),reorder:document.querySelector('[data-role=reorder-toggle]')?.textContent})`).then(JSON.parse);
  check("5-5 グループ別・簡易表示でも自由順ドラッグを利用できる", groupCompact55.handles === (await ids()).length && groupCompact55.reorder === "並び替え完了", JSON.stringify(groupCompact55));
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  // ===== STEP 5-6: 初期方向・一覧表示モードの永続保存 =====
  await setSeedMode("off");
  await go("#/all");
  await wait();
  const before56 = await persisted();
  await ev("Storage.prototype.__settingsBase=Storage.prototype.setItem;Storage.prototype.__settingsWrites=0;Storage.prototype.setItem=function(k,v){Storage.prototype.__settingsWrites++;return Storage.prototype.__settingsBase.call(this,k,v)}");
  const writes56 = () => ev("Storage.prototype.__settingsWrites");

  await go("#/settings");
  const noOpOrientationRaw56 = await rawKey();
  const noOpOrientationWrites56 = await writes56();
  await click("[data-role=save]");
  await wait();
  check("5-6 初期方向が未変更の保存は書き込まず画面を閉じる", (await writes56()) === noOpOrientationWrites56 && (await rawKey()) === noOpOrientationRaw56 && (await state()).title === "ホーム");

  await go("#/settings");
  await pick(0, 3);
  const draftRaw56 = await rawKey();
  await click("[data-role=cancel]");
  const cancelShown56 = await visible("[data-role=leave-confirm]");
  await click("[data-role=discard]");
  await wait();
  check("5-6 初期方向は保存前に永続化せず、キャンセル破棄で元の値を維持", cancelShown56 && (await rawKey()) === draftRaw56 && eq((await persisted()).data.settings.orientation, before56.data.settings.orientation));

  await go("#/settings");
  await pick(0, 3);
  const orientationWritesBefore56 = await writes56();
  await click("[data-role=save]");
  await wait();
  let saved56 = await persisted();
  check("5-6 初期方向は保存時に1回だけ確定し、手順・グループを変更しない", (await writes56()) === orientationWritesBefore56 + 1 && eq(saved56.data.settings.orientation, { top: 0, front: 3 }) && eq(saved56.data.groups, before56.data.groups) && eq(saved56.data.algorithms, before56.data.algorithms));

  await go("#/settings");
  await pick(1, 2);
  const failedOrientationRaw56 = await rawKey();
  await breakSave();
  await click("[data-role=save]");
  await wait();
  check("5-6 初期方向の保存失敗は画面・下書き・保存データを維持し、日本語エラーを表示", (await state()).title === "設定" && (await text("[data-role=settings-error]")).includes("保存できませんでした") && (await curColor("top")) === 1 && (await curColor("front")) === 2 && (await rawKey()) === failedOrientationRaw56 && eq((await persisted()).data.settings.orientation, { top: 0, front: 3 }));
  await fixSave();
  await click("[data-role=save]");
  await wait();
  check("5-6 初期方向は失敗後に再試行できる", eq((await persisted()).data.settings.orientation, { top: 1, front: 2 }) && (await state()).title === "ホーム");

  await go("#/all");
  const modeBefore56 = await modeIs();
  const targetMode56 = modeBefore56.compact ? "detail" : "compact";
  const modeWritesBefore56 = await writes56();
  await click(`[data-role=mode-${targetMode56}]`);
  await wait();
  saved56 = await persisted();
  check("5-6 一覧表示モードは切替成功後に表示へ反映し即時保存", (await writes56()) === modeWritesBefore56 + 1 && (await modeIs())[targetMode56 === "compact" ? "compact" : "dp"] && saved56.data.settings.listMode === targetMode56 && eq(saved56.data.groups, before56.data.groups) && eq(saved56.data.algorithms, before56.data.algorithms));
  const sameModeWrites56 = await writes56();
  await click(`[data-role=mode-${targetMode56}]`);
  await wait();
  check("5-6 現在と同じ一覧表示モードの選択は書き込まない", (await writes56()) === sameModeWrites56 && (await persisted()).data.settings.listMode === targetMode56);

  const failedMode56 = targetMode56 === "compact" ? "detail" : "compact";
  const failedModeRaw56 = await rawKey();
  await breakSave();
  await click(`[data-role=mode-${failedMode56}]`);
  await wait();
  const modeAfterFailure56 = await modeIs();
  check("5-6 表示モード保存失敗は旧表示・保存データを維持し、日本語エラーを表示", (await text("[data-role=store-error]")).includes("保存できませんでした") && (modeAfterFailure56[targetMode56 === "compact" ? "compact" : "dp"]) && (await rawKey()) === failedModeRaw56 && (await persisted()).data.settings.listMode === targetMode56);
  await fixSave();
  await click(`[data-role=mode-${failedMode56}]`);
  await wait();
  saved56 = await persisted();
  check("5-6 表示モードは失敗後に再試行できる", saved56.data.settings.listMode === failedMode56 && (await modeIs())[failedMode56 === "compact" ? "compact" : "dp"]);
  await go("#/group/tmp-g1");
  const groupMode56 = await modeIs();
  check("5-6 保存した表示モードはグループ別・全手順一覧で共有", groupMode56[failedMode56 === "compact" ? "compact" : "dp"]);
  await send("Page.reload");
  await sleep(700);
  const reloadedMode56 = await modeIs();
  saved56 = await persisted();
  check("5-6 初期方向と表示モードは再読み込み後も復元し、保存キー・schemaVersionを維持", reloadedMode56[failedMode56 === "compact" ? "compact" : "dp"] && eq(saved56.data.settings.orientation, { top: 1, front: 2 }) && saved56.data.settings.listMode === failedMode56 && saved56.schemaVersion === SCHEMA_VERSION && await lsOnlyProd());
  check("5-6 画面設定の保存後も手順とグループは同一", eq(saved56.data.groups, before56.data.groups) && eq(saved56.data.algorithms, before56.data.algorithms));
  await ev("Storage.prototype.setItem=Storage.prototype.__settingsBase;delete Storage.prototype.__settingsBase;delete Storage.prototype.__settingsWrites");

  // ===== STEP 5-7: 100/500/1,000件の実画面表示・操作・保存確認 =====
  const scaleEnvelope = (count) => {
    const groups = Array.from({ length: 10 }, (_, index) => ({ id: `scale-g${index}`, name: `計測グループ${index}`, thumbnail: createDefaultThumbnailSettings() }));
    const data = {
      groups,
      algorithms: Array.from({ length: count }, (_, index) => ({
        id: `scale-a${index}`,
        groupId: groups[index % groups.length].id,
        name: `計測手順${String(index).padStart(4, "0")}`,
        command: index % 4 === 0 ? `R U R'\n${"F2 U ".repeat(12)}` : `R U R' ${"F2 U ".repeat(index % 5 + 1)}`,
        comment: `測定コメント ${index}\n複数行コメント`,
        status: index % 3,
        initial: index % 2 ? { mode: "auto", command: "", colors: null } : { mode: "command", command: "R U R'", colors: null },
        thumbnail: null,
      })),
      settings: { orientation: { top: 2, front: 0 }, listMode: "detail" },
    };
    return JSON.stringify(toEnvelope(data, "scale"));
  };
  const waitForRows = async (count) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await ev("document.querySelectorAll('.algo-row').length") === count) return true;
      await sleep(100);
    }
    return false;
  };
  const waitForGroups = async (count, previousTimeOrigin) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      const current = await ev(`JSON.stringify((()=>({timeOrigin:performance.timeOrigin,hash:location.hash,title:document.querySelector('[data-role=title]')?.textContent??null,readyState:document.readyState,hasGroupList:!!document.querySelector('[data-role=group-list]'),groups:document.querySelectorAll('.group-row').length,groupCounts:[...document.querySelectorAll('.group-count')].map(e=>e.textContent)}))())`).then(JSON.parse);
      if (current.timeOrigin !== previousTimeOrigin && current.hash === "#/" && current.title === "ホーム" && current.readyState === "complete" && current.hasGroupList && current.groups === count && current.groupCounts.length === count) return current;
      await sleep(100);
    }
    return null;
  };
  const timedClick = async (selector) => ev(`(()=>{const e=document.querySelector(${q(selector)});if(!e)return null;const t=performance.now();e.click();return performance.now()-t})()`);
  for (const count of [100, 500, 1000]) {
    const groupSize = count / 10;
    const rawScale = scaleEnvelope(count);
    await setSeedMode("off");
    const scaleSeedScript = (await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(()=>{try{if(location.origin===${JSON.stringify(origin)})localStorage.setItem(${JSON.stringify(SEED_STORAGE_KEY)},${JSON.stringify(rawScale)})}catch{}})()`,
    })).result.identifier;
    await ev("location.hash='#/';true");
    const previousTimeOrigin = await ev("performance.timeOrigin");
    const loadStart = performance.now();
    await send("Page.reload");
    const loadedHome = await waitForGroups(10, previousTimeOrigin);
    const groupCounts = loadedHome?.groupCounts ?? [];
    await go("#/all");
    const loadedAll = await waitForRows(count);
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scaleSeedScript });
    const loadToRowsMs = Number((performance.now() - loadStart).toFixed(3));
    const integrityScale = await ev(`(()=>{const d=JSON.parse(localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})).data;return d.groups.length===10&&d.algorithms.length===${count}&&new Set(d.groups.map(x=>x.id)).size===10&&new Set(d.algorithms.map(x=>x.id)).size===${count}&&d.algorithms.every(a=>d.groups.some(g=>g.id===a.groupId))&&d.algorithms.every(a=>typeof a.command==='string'&&typeof a.comment==='string')})()`);
    const visibleIds = await ids();
    const storedCounts = await ev(`(()=>{const d=JSON.parse(localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})).data;return {groups:d.groups.length,rows:d.algorithms.length}})()`);
    check(`5-7 ${count}件:ホーム/全手順を表示し、10グループの件数・ID・所属・原文が整合`, !!loadedHome && loadedAll && (await state()).title === "全手順" && visibleIds.length === count && groupCounts.length === 10 && groupCounts.every((value) => value === `手順 ${groupSize}件`) && integrityScale, JSON.stringify({ loadToRowsMs, homeGroups: groupCounts.length, rows: visibleIds.length, storedCounts }));
    if (!loadedHome || !loadedAll || !integrityScale) continue;

    const groupViewReady = await go("#/group/scale-g0").then(() => waitForRows(groupSize));
    const groupIdsBefore = await ids();
    await click("[data-role=mode-compact]");
    const compactRows = await ev(`document.querySelectorAll('.algo-row').length`);
    const compactShown = await ev(`document.querySelector('[data-role=mode-compact]').getAttribute('aria-pressed')`);
    await click("[data-role=mode-detail]");
    await click("[data-role=sort-name]");
    const nameSorted = await ev(`(()=>{const a=[...document.querySelectorAll('.algo-row [data-role=algo-name]')].map(e=>e.textContent);return a.every((v,i)=>i===0||a[i-1].localeCompare(v,'ja')<=0)})()`);
    await click("[data-role=sort-status]");
    const statusSorted = await ev(`(()=>{const o={'未習':0,'練習中':1,'習得済':2};const a=[...document.querySelectorAll('.algo-row [data-role=status]')].map(e=>o[e.textContent]);return a.every((v,i)=>i===0||a[i-1]<=v)})()`);
    await click("[data-role=sort-free]");
    check(`5-7 ${count}件:グループ別一覧・簡易/詳細・名前/status/自由順切替`, groupViewReady && compactRows === groupSize && compactShown === "true" && (await ev(`document.querySelectorAll('.algo-row').length`)) === groupSize && nameSorted && statusSorted && eq(await ids(), groupIdsBefore));

    const timings = { listDisplay: [], modeToggle: [], statusChange: [], editSave: [], dragCommit: [] };
    for (let repetition = 0; repetition < 3; repetition++) {
      await go("#/");
      timings.listDisplay.push(await ev(`(async()=>{const t=performance.now();location.hash='#/all';await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-t})()`));
      await waitForRows(count);
      timings.modeToggle.push(await timedClick("[data-role=mode-compact]"));
      timings.modeToggle.push(await timedClick("[data-role=mode-detail]"));
      timings.statusChange.push(await timedClick(`.algo-row[data-id="scale-a0"] [data-role=status]`));
    }
    await go("#/edit/scale-a0");
    await setField("[data-role=name]", `編集済み計測手順${count}`);
    await setField("[data-role=comment]", `編集計測\n${count}`);
    timings.editSave.push(await timedClick("[data-role=save]"));
    await wait();

    await go("#/group/scale-g0");
    await click("[data-role=reorder-toggle]");
    const dragBox = await ev(`(()=>{const a=document.querySelector('.algo-row:first-child [data-role=drag-handle]').getBoundingClientRect();const b=document.querySelector('.algo-row:nth-child(3)').getBoundingClientRect();return {x:a.x+a.width/2,y:a.y+a.height/2,ty:b.y+b.height/2}})()`);
    const groupOrderBefore = await ids();
    const dragStart = performance.now();
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x, y: dragBox.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragBox.x, y: dragBox.y, button: "left", buttons: 1, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x, y: dragBox.y + 16, button: "left", buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x, y: dragBox.ty, button: "left", buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dragBox.x, y: dragBox.ty, button: "left", buttons: 0, clickCount: 1 });
    await wait();
    timings.dragCommit.push(performance.now() - dragStart);
    const groupOrderAfter = await ids();
    await setSeedMode("off");
    const expectedRaw = await rawKey();
    await send("Page.reload");
    const reloadRestored = await waitForRows(groupSize);
    const savedScale = await persisted();
    const savedGroupOrder = savedScale.data.algorithms.filter((algorithm) => algorithm.groupId === "scale-g0").map((algorithm) => algorithm.id);
    const editedScale = savedScale.data.algorithms.find((algorithm) => algorithm.id === "scale-a0");
    const noDuplicateNames = new Set(savedScale.data.algorithms.map((algorithm) => algorithm.name)).size === count;
    const noDuplicateIds = new Set(savedScale.data.algorithms.map((algorithm) => algorithm.id)).size === count;
    check(`5-7 ${count}件:status/編集/実ドラッグを保存し再読込後に完全復元`, reloadRestored && !eq(groupOrderAfter, groupOrderBefore) && eq(savedGroupOrder, groupOrderAfter) && editedScale.name === `編集済み計測手順${count}` && editedScale.comment === `編集計測\n${count}` && noDuplicateNames && noDuplicateIds && (await rawKey()) === expectedRaw, JSON.stringify({ rows: savedScale.data.algorithms.length, groupOrder: savedGroupOrder.length, uniqueIds: noDuplicateIds, uniqueNames: noDuplicateNames }));
    const metric = (values) => {
      const sorted = [...values].sort((a, b) => a - b);
      return { median: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)), max: Number(sorted.at(-1).toFixed(3)) };
    };
    console.log(`UI-PERF ${count}件 rowsReady=${loadToRowsMs}ms samples=3 median/max ms ${JSON.stringify(Object.fromEntries(Object.entries(timings).map(([name, values]) => [name, metric(values)])))}`);
  }

  // ===== 4-8 NGの回帰: ドラッグの慣性が残っていても視点リセットが確定する =====
  await begin52("seed");
  await open("#/play/tmp-a1?from=%2Fall");
  await waitCube();
  await sleep(1500);
  const dragCube61 = async () => {
    const c = await ev(`(()=>{const r=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: c.x, y: c.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x + i * 8, y: c.y + i * 4, button: "left", buttons: 1 });
      await sleep(20);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: c.x + 80, y: c.y + 40, button: "left", buttons: 0, clickCount: 1 });
  };
  const view0 = await orbit();
  const resets61 = [];
  for (const delay of [0, 50, 200, 400]) {
    await dragCube61();
    await sleep(delay);
    const moved = !eq(await orbit(), view0);
    await click("[data-role=reset-view]");
    await sleep(1200);
    await stageShot();
    resets61.push({ delay, moved, after: await orbit() });
  }
  check("4-8 慣性の途中(離して0/50/200/400ms後)に視点リセットしても、初期視点で確定する", resets61.every((r) => r.moved && eq(r.after, view0)), JSON.stringify(resets61));
  await click("[data-role=reset-view]");
  await dragCube61();
  await sleep(1200);
  check("4-8 視点リセット直後のドラッグは打ち消されず、視点を変更できる", !eq(await orbit(), view0), JSON.stringify(await orbit()));

  // ===== STEP 6-1: 専用コマンドキーボード =====
  const SYMBOLS61 = ["R", "L", "F", "U", "D", "B", "r", "l", "f", "u", "d", "b", "M", "E", "S", "x", "y", "z"];
  const KEYS61 = [...SYMBOLS61, "prime", "2", "newline", "delete"];
  const pure62 = (command, symbol, start, end = start) => insertSymbolAtSelection(command, symbol, start, end);
  check("6-2 純粋処理: 18記号すべてを空欄へ挿入しcaretを直後へ置く", SYMBOLS61.every((symbol) => {
    const result = pure62("", symbol, 0);
    return result.value === symbol && result.selectionStart === symbol.length && result.selectionEnd === symbol.length;
  }));
  check("6-2 純粋処理: 先頭・途中・末尾・連続入力", pure62("R U", "L", 0).value === "L R U"
    && pure62("R U R\u0027 U\u0027", "F", 4).value === "R U F R\u0027 U\u0027"
    && pure62("R U", "B", 3).value === "R U B"
    && pure62("R U", "F", 3).value === "R U F");
  check("6-2 純粋処理: R'・R2の途中caretはtoken直後へ移動", pure62("R U R\u0027 U\u0027", "F", 5).value === "R U R\u0027 F U\u0027"
    && pure62("R2 U", "L", 1).value === "R2 L U"
    && pure62("RUR\u0027U\u0027", "F", 3).value === "RUR\u0027 F U\u0027");
  check("6-2 純粋処理: 1手・複数手・複数行・全文・部分token選択を安全に置換", pure62("R U R\u0027 U\u0027", "F", 2, 3).value === "R F R\u0027 U\u0027"
    && pure62("R U R\u0027 U\u0027", "F", 2, 6).value === "R F U\u0027"
    && pure62("R U\nF B", "x", 2, 5).value === "R x B"
    && pure62("R U\nF", "M", 0, 5).value === "M"
    && pure62("R U R\u0027 U\u0027", "F", 5, 6).value === "R U F U\u0027");
  const raw62 = "R\u3000  U\nR\u2019\tF";
  check("6-2 純粋処理: 全角空白・複数空白・改行・曲線アポストロフィ・タブを原文保持", pure62(raw62, "F", 5).value === "R\u3000  U F\nR\u2019\tF");
  check("6-2 純粋処理: 不正文字を保持し、既存文字列を正規化・削除しない", pure62("R X U", "F", 2).value === "R F X U"
    && pure62("R Q U", "M", 3).value === "R Q M U");
  const delete63 = (command, start, end = start) => deleteAtSelection(command, start, end);
  const modifier63 = (command, modifier, start, end = start) => toggleModifierAtSelection(command, modifier, start, end);
  check("6-3 純粋処理: caret直前・token内部・水平空白後の1手修飾と無効対象", modifier63("R U", "'", 3).value === "R U'"
    && modifier63("R U'", "'", 3).value === "R U"
    && modifier63("R U'", "'", 4).value === "R U"
    && modifier63("R U2", "'", 4).value === "R U2'"
    && modifier63("R U", "2", 3).value === "R U2"
    && modifier63("R U", "'", 0, 3).value === "R U");
  check("6-3 純粋処理: 18記号の修飾・曲線アポストロフィ・選択範囲の一手判定", SYMBOLS61.every((symbol) => modifier63(symbol, "2", 1).value === `${symbol}2`)
    && modifier63("R\u2019", "2").value === "R2'"
    && modifier63("R U R'", "'", 2, 3).value === "R U' R'");
  check("6-3 純粋処理: 一手削除・部分token選択・複数手・不正文字選択", delete63("R U R'", 3).value === "R R'"
    && delete63("R U R'", 2, 3).value === "R R'"
    && delete63("R U R'", 0, 4).value === "R'"
    && delete63("R X U", 2, 3).value === "R  U"
    && delete63("R X U", 3).value === "R X U");
  check("6-3 純粋処理: 境界の単独空白だけ調整し、複数空白・全角空白・tab・改行を維持", delete63("R U", 1).value === "U"
    && delete63("R  U", 3).value === "  U"
    && delete63("R\u3000U", 2).value === "\u3000U"
    && delete63("R\tU", 2).value === "\tU"
    && delete63("R U\nF", 3).value === "R\nF"
    && delete63("R\nU", 2).value === "R\nU");
  const newline64 = (command, start, end = start) => insertNewlineAtSelection(command, start, end);
  check("6-4 純粋処理: 改行を空欄で無視し、先頭・途中・末尾のcaretを正しく更新", newline64("", 0).value === ""
    && newline64("R U", 0).value === "\nR U"
    && newline64("R U", 1).value === "R\n U"
    && newline64("R U", 3).value === "R U\n"
    && newline64("R U", 3).selectionStart === 4);
  check("6-4 純粋処理: R'・R2内部のcaret/部分選択をtoken全体へ拡張し改行で置換", newline64("R' U2", 1).value === "R'\n U2"
    && newline64("R2 U", 1, 2).value === "\n U"
    && newline64("R U F", 0, 4).value === "\nF");
  check("6-4 純粋処理: 隣接する新規改行だけ抑止し、既存の連続改行と周辺原文を維持", newline64("R\nU", 1).value === "R\nU"
    && newline64("R\nU", 1).selectionStart === 1
    && newline64("R\n\nU", 0).value === "\nR\n\nU"
    && insertSymbolAtSelection("R\nU\nF", "M", 2).value === "R\nM U\nF");
  const FORM61 = "[data-role=command]";
  const INIT61 = "[data-role=initial-command]";
  const keyPos61 = (k) => ev(`(()=>{const r=document.querySelector('[data-key=${JSON.stringify(k)}]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  const tapAt61 = async (x, y) => {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const tap61 = async (k) => {
    const p = await keyPos61(k);
    await tapAt61(p.x, p.y);
    await sleep(60);
  };
  const focused61 = (sel) => ev(`document.activeElement===document.querySelector(${q(sel)})`);
  const type61 = async (ch) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
  };
  const prepare61 = async (sel) => {
    await setField(sel, "");
    await ev(`document.querySelector(${q(sel)}).focus({preventScroll:true});document.querySelector('[data-role=keyboard]').scrollIntoView({block:'center'});true`);
    await sleep(200);
  };
  const screens61 = [
    ["新規登録", FORM61, () => open("#/new?group=tmp-g1&from=%2Fall")],
    ["編集", FORM61, () => open("#/edit/tmp-a1?from=%2Fall")],
    ["初期状態コマンド", INIT61, async () => {
      await open("#/new?group=tmp-g1&from=%2Fall");
      await setField(FORM61, "F2");
      await click("[data-role=initial-link]");
      await wait();
      await setMode("command");
    }],
  ];
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  for (const [name, sel, setup] of screens61) {
    await setup();
    const raw = await rawKey();
    const shownKeys = await ev(`JSON.stringify([...document.querySelectorAll('[data-role=keyboard] button')].filter(b=>b.offsetParent!==null).map(b=>b.dataset.key))`).then(JSON.parse);
    check(`6-1 ${name}: 18記号と補助4キーの22キーを同時に表示(切替操作なし)`, eq(shownKeys, KEYS61), JSON.stringify(shownKeys));
    await prepare61(sel);
    await setField(sel, "R U R' U'");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(5,5);return true})()`);
    await tap61("F");
    check(`6-2 ${name}: R'内部のcaretから既存tokenを分断せず、挿入直後にcaretを置く`, (await val(sel)) === "R U R' F U'" && await ev(`document.querySelector(${q(sel)}).selectionStart`) === 8 && await ev(`document.querySelector(${q(sel)}).selectionEnd`) === 8);
    await setField(sel, "R U R' U'");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(5,6);return true})()`);
    await tap61("F");
    check(`6-2 ${name}: 1手の一部の範囲選択をtoken全体の置換へ拡張`, (await val(sel)) === "R U F U'" && await ev(`document.querySelector(${q(sel)}).selectionStart`) === 5 && await ev(`document.querySelector(${q(sel)}).selectionEnd`) === 5);
    await setField(sel, "R U' F");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(4,4);return true})()`);
    await tap61("prime");
    const toggledPrime = await val(sel);
    await tap61("2");
    const toggledHalf = await val(sel);
    check(`6-3 ${name}: caret位置の修飾解除と切替`, toggledPrime === "R U F" && toggledHalf === "R U2 F", JSON.stringify([toggledPrime, toggledHalf]));
    await setField(sel, "R U' F");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(3,4);return true})()`);
    await tap61("delete");
    check(`6-3 ${name}: 部分token選択の削除は手全体を対象にする`, (await val(sel)) === "R F", await val(sel));
    await setField(sel, "R U F");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(0,4);return true})()`);
    await tap61("prime");
    const multiMoveNoop = await val(sel);
    await tap61("delete");
    check(`6-3 ${name}: 複数手選択では修飾無効・削除は選択範囲を削除`, multiMoveNoop === "R U F" && (await val(sel)) === "F", JSON.stringify({ multiMoveNoop, afterDelete: await val(sel) }));
    await setField(sel, "R U R' U'");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(4,4);e.blur();return true})()`);
    await tap61("F");
    const afterBlurValue = await val(sel);
    const afterBlurFocused = await focused61(sel);
    check(`6-2 ${name}: blur後も最後の有効caretを使い、専用キーで欄を再focusしない`, afterBlurValue === "R U F R' U'" && !afterBlurFocused, JSON.stringify({ afterBlurValue, afterBlurFocused }));
    await prepare61(sel);
    const y0 = await ev("window.scrollY");
    const steps = [];
    let expected = "";
    for (const k of SYMBOLS61) {
      await tap61(k);
      expected += (expected ? " " : "") + k;
      if ((await val(sel)) !== expected) steps.push(`${k}:${await val(sel)}`);
    }
    check(`6-1 ${name}: 18記号の実タップがそれぞれ1回だけ、大文字・小文字を区別して入力される`, steps.length === 0 && (await checkText()).includes("18手"), steps.join(" | "));
    const aux = [];
    for (const k of ["prime", "2", "newline", "R", "2", "delete"]) {
      await tap61(k);
      aux.push((await val(sel)).slice(expected.length - 1));
    }
    await ev(`(()=>{const e=document.querySelector(${q(sel)});const p=e.value.indexOf('\\n');e.setSelectionRange(p,p);return true})()`);
    await tap61("delete");
    const finalAuxValue = await val(sel);
    const expectedAuxValue = `${expected.slice(0, -2)}\n`;
    check(`6-3 ${name}: 補助キーは選択範囲・caret対象で修飾と削除`, eq(aux, ["z'", "z2'", "z2'\n", "z2'\nR", "z2'\nR2", "z2'\n"]) && finalAuxValue === expectedAuxValue, JSON.stringify({ steps: aux, finalValue: finalAuxValue, expectedFinalValue: expectedAuxValue }));
    await setField(sel, "R  U");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await tap61("F");
    const spacedInsert = await val(sel);
    const spacedCaret = await ev(`document.querySelector(${q(sel)}).selectionStart`);
    await setField(sel, "R2 U");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(1,2);return true})()`);
    await tap61("M");
    check(`6-4 ${name}: 自動空白・選択挿入は必要な境界だけ補い、既存複数空白を維持`, spacedInsert === "R F  U" && spacedCaret === 3 && (await val(sel)) === "M U", JSON.stringify({ spacedInsert, spacedCaret, replaced: await val(sel) }));
    await setField(sel, "R' U2");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await tap61("newline");
    const tokenNewline = { value: await val(sel), caret: await ev(`document.querySelector(${q(sel)}).selectionStart`) };
    await setField(sel, "R2 U");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(1,2);return true})()`);
    await tap61("newline");
    const selectedNewline = { value: await val(sel), caret: await ev(`document.querySelector(${q(sel)}).selectionStart`) };
    await setField(sel, "R\nU");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await tap61("newline");
    const adjacentNewline = { value: await val(sel), caret: await ev(`document.querySelector(${q(sel)}).selectionStart`) };
    check(`6-4 ${name}: 改行キーはtoken内部/部分選択/既存改行隣接を共通規則で処理`, eq(tokenNewline, { value: "R'\n U2", caret: 3 })
      && eq(selectedNewline, { value: "\n U", caret: 1 })
      && eq(adjacentNewline, { value: "R\nU", caret: 1 }), JSON.stringify({ tokenNewline, selectedNewline, adjacentNewline }));
    await setField(sel, "R\nU\nF");
    await ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus({preventScroll:true});e.setSelectionRange(2,2);return true})()`);
    await tap61("M");
    check(`6-4 ${name}: 複数行途中への記号挿入で改行・解析対象外の原文を維持`, (await val(sel)) === "R\nM U\nF" && (await checkText()).includes("4手"), await val(sel));
    const y1 = await ev("window.scrollY");
    check(`6-1 ${name}: 有効・無効どちらのキーでも入力欄のフォーカスを維持し、画面が動かない`, (await focused61(sel)) && y1 === y0, `${await focused61(sel)}/${y0}->${y1}`);
    await setField(sel, "");
    const burst = await Promise.all(["R", "u", "M"].map(keyPos61));
    for (let i = 0; i < 30; i++) await tapAt61(burst[i % 3].x, burst[i % 3].y);
    await sleep(400);
    check(`6-1 ${name}: 待ち時間なしの30連続タップで欠落・二重入力がない`, (await val(sel)) === Array(10).fill("R u M").join(" "), await val(sel));
    await setField(sel, "");
    await type61("R");
    await tap61("U");
    for (const ch of ["'", " ", "r"]) await type61(ch);
    check(`6-1 ${name}: 物理キーボード入力と専用キーを交互に使える`, (await val(sel)) === "R U' r", JSON.stringify(await val(sel)));
    await setField(sel, "");
    await send("Input.imeSetComposition", { text: "r", selectionStart: 1, selectionEnd: 1 });
    const composingBefore = await val(sel);
    await tap61("U");
    const composingAfter = await val(sel);
    await send("Input.insertText", { text: "'" });
    await sleep(60);
    check(`6-2 ${name}: IME変換中は専用キーを無視し、変換文字列を保護`, composingAfter === composingBefore && !(await val(sel)).includes("U"), JSON.stringify({ composingBefore, composingAfter, committed: await val(sel) }));
    const rawAfterInput = await rawKey();
    check(`6-1 ${name}: 入力だけでは永続保存しない`, rawAfterInput === raw, JSON.stringify({ rawBefore: raw, rawAfter: rawAfterInput }));
    if (sel === INIT61) {
      await setField(INIT61, "r U'");
      await click("[data-role=apply]");
      await wait();
      const appliedFormCommand = await val(FORM61);
      const appliedInitialMode = await text("[data-role=initial-mode]");
      const appliedRaw = await rawKey();
      check("6-1 初期状態コマンドを反映しても、手順コマンドと混同されない", appliedFormCommand === "F2" && appliedInitialMode === "コマンド指定" && appliedRaw === raw, JSON.stringify({ appliedFormCommand, appliedInitialMode, rawBefore: raw, rawAfter: appliedRaw }));
      await click("[data-role=initial-link]");
      await wait();
      check("6-1 反映した初期状態コマンドは独立して保持される", (await val(INIT61)) === "r U'");
      await setField(INIT61, "R U");
      const returnToForm = await backHref();
      await click("[data-role=cancel]");
      const initialLeaveAsked = await waitForVisible("[data-role=leave-confirm]");
      if (initialLeaveAsked) await click("[data-role=discard]");
      const returnedToForm = await waitForState(returnToForm, "手順の新規登録");
      check("6-1 初期状態の未反映変更を破棄すると手順フォームへ戻る", returnedToForm && (await val(FORM61)) === "F2", JSON.stringify({ initialLeaveAsked, returnedToForm, state: await state() }));
    }
    await click("[data-role=cancel]");
    const asked = await waitForVisible("[data-role=leave-confirm]");
    if (asked) await click("[data-role=discard]");
    const returnedToList = await waitForState("#/all", "全手順");
    const storageUnchanged = (await rawKey()) === raw;
    check(`6-1 ${name}: キャンセルで離脱確認を表示し、破棄後も確定データは不変`, asked && returnedToList && storageUnchanged, JSON.stringify({ asked, returnedToList, state: await state(), storageUnchanged }));
  }
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });

  const layout61 = [];
  for (const [w, h] of [[320, 640], [360, 740], [390, 844], [412, 915], [640, 320], [740, 360], [844, 390], [915, 412]]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    for (const [name, , setup] of screens61) {
      await setup();
      const m = await measure10();
      const k = await ev(`JSON.stringify((()=>{const bs=[...document.querySelectorAll('.kbd-btn')].filter(b=>b.offsetParent!==null);return {n:bs.length,h:bs.every(b=>Math.abs(b.getBoundingClientRect().height-26)<=0.5),w:Math.min(...bs.map(b=>b.getBoundingClientRect().width)),fs:bs.every(b=>getComputedStyle(b).fontSize==='14px')}})())`).then(JSON.parse);
      if (m.over || m.overlap.length || m.narrow.length || m.small.length || m.overflow.length || k.n !== 22 || !k.h || !k.fs || k.w < 40) layout61.push(`${w}x${h} ${name}: ${JSON.stringify({ over: m.over, overlap: m.overlap, narrow: m.narrow, k })}`);
    }
  }
  check("6-1 3画面×幅320/360/390/412の縦横: 22キー・高さ26px・文字14px・幅40px以上・タップ領域の重なりなし・横スクロールなし", layout61.length === 0, layout61.join(" | "));
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });

  // ブラウザを完全に終了して起動し直しても、保存データが復元される
  await begin52("seed");
  await addUi("再起動前");
  await openMenu(await rowId("再起動前"), "rename");
  await setValue("[data-role=name-input]", "再起動後も残る");
  await submit();
  await wait();
  await go("#/all");
  await clickIn(rowSel("tmp-a1"), "[data-role=status]");
  await wait();
  const restartStatus54 = (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").status;
  await go("#/new?group=tmp-g2&from=%2Fall");
  await setField("[data-role=name]", "再起動後も残る手順");
  await setField("[data-role=command]", "R U'");
  await click("[data-role=save]");
  await wait();
  const restartProcedure = (await persisted()).data.algorithms.find((a) => a.name === "再起動後も残る手順");
  const beforeRestart = await rawKey();
  check("5-2/5-3/5-4 再起動前: グループ変更・手順追加・status変更が保存されている", (await pGroups()).some((g) => g.name === "再起動後も残る") && !!restartProcedure && (await persisted()).data.algorithms.find((a) => a.id === "tmp-a1").status === restartStatus54);
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await waitForSocketOpen(bws, "ブラウザー終了用");
  const exited = new Promise((r) => browser.once("exit", r));
  ws.close();
  bws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
  const closed = await Promise.race([exited.then(() => true), sleep(15000).then(() => false)]);
  let browserStopped = closed;
  if (!browserStopped) {
    browser.kill();
    browserStopped = await Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
  }
  check("5-2 ブラウザを正常終了できた", closed, closed ? "" : `pid=${browser.pid}, exit=${browser.exitCode}, signal=${browser.signalCode}, cleanup=${browserStopped}`);
  if (!browserStopped) throw new Error("検証ブラウザーを終了できず、同じプロファイルで再起動できません");
  if (browserStopped) {
    await sleep(800);
    rmSync(join(profile, "DevToolsActivePort"), { force: true });
    browser2 = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
    port = await waitForBrowserPort(browser2, profile);
    browser2Port = port;
    const t2 = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const ws2 = new WebSocket(t2.webSocketDebuggerUrl);
    await waitForSocketOpen(ws2, "再起動後ブラウザー");
    let id2 = 0;
    const pend2 = new Map();
    ws2.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend2.has(m.id)) {
        pend2.get(m.id)(m);
        pend2.delete(m.id);
      }
    };
    const send2 = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const i = ++id2;
        const timer = setTimeout(() => {
          pend2.delete(i);
          reject(new Error(`CDP応答タイムアウト: ${method}`));
        }, 120000);
        pend2.set(i, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        try {
          ws2.send(JSON.stringify({ id: i, method, params }));
        } catch (error) {
          clearTimeout(timer);
          pend2.delete(i);
          reject(error);
        }
      });
    const ev2 = async (x) => (await send2("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true })).result.result.value;
    await send2("Page.enable");
    await send2("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    await send2("Page.navigate", { url: base });
    await sleep(1500);
    const afterNames = JSON.parse(await ev2(`JSON.stringify([...document.querySelectorAll('.group-row .group-name')].map(e=>e.textContent))`));
    check("5-2/5-3 ブラウザを終了して起動し直しても、保存したグループが復元される", afterNames.includes("再起動後も残る") && afterNames.length === 5, JSON.stringify(afterNames));
    check("5-3 ブラウザ再起動後も追加手順と原文commandを復元", (await ev2(`JSON.parse(localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})).data.algorithms.some(a=>a.id===${JSON.stringify(restartProcedure.id)}&&a.name==='再起動後も残る手順'&&a.command===\"R U'\")`)) === true);
    check("5-4 ブラウザコンテキスト再起動後もstatusを復元", (await ev2(`JSON.parse(localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})).data.algorithms.find(a=>a.id==='tmp-a1').status`)) === restartStatus54);
    await ev2("location.hash='#/all'; true");
    await sleep(700);
    const restoredStatusLabel54 = restartStatus54 === 0 ? "未習" : restartStatus54 === 1 ? "練習中" : "習得済";
    check("5-4 再起動後の一覧表示も保存済みstatusと一致", (await ev2(`document.querySelector('.algo-row[data-id=tmp-a1] [data-role=status]')?.textContent`)) === restoredStatusLabel54);
    check("5-2/5-3 起動し直しても保存データは完全に同一(起動しただけで書き換えない)", (await ev2(`localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})`)) === beforeRestart);
    ws2.close();
  }
  if (traceEnabled && ws.readyState === WebSocket.OPEN) {
    const pageState = await ev("JSON.stringify(window.__checkUiTrace ?? null)").catch((error) => `unavailable: ${error.message}`);
    console.error(`[TRACE] Final browser state; lastCheck=${lastCheckName}; ${pageState}`);
  }
  if (closed) {
    check("コンソール/ページエラーなし(5-2再起動前まで)", logs.length === 0, logs.join(" | "));
  } else {
    check("コンソール/ページエラーなし", logs.length === 0, logs.join(" | "));
  }
  }
  try {
    ws.close();
  } catch {
    // 既に閉じている
  }
} catch (e) {
  console.error(e);
  if (traceEnabled) console.error(`[TRACE] check-ui failed after=${lastCheckName}: ${e.stack ?? e}`);
  mainRunnerError = e;
  fails++;
  total++;
} finally {
  await closeBrowserProcess(browser, browser1Port, "検証ブラウザー");
  if (browser2) {
    const browser2Pid = browser2.pid;
    const stopped = await closeBrowserProcess(browser2, browser2Port, "再起動後ブラウザー");
    check("5-2 suite起動前に再起動ブラウザーを正常終了", stopped && browser2.exitCode !== null, { pid: browser2Pid, exitCode: browser2.exitCode, stopped });
  }
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // 一時プロファイルの削除失敗は無視
  }
}
if (mainRunnerError) {
  console.log(`RESULT: FAIL (${fails}/${total}項目)`);
  process.exit(1);
}
const targetedUiPath = fileURLToPath(new URL("./check-targeted-ui.mjs", import.meta.url));
const stepCommandSuites = step45Only ? [] : [
  { flag: "--step65-only", prefix: "6-5 ", expected: 34, summary: /^STEP65_RESULT total=(\d+) failures=(\d+)$/m },
  { flag: "--step66-only", prefix: "6-6 ", expected: 8, summary: /^STEP66_RESULT total=(\d+) failures=(\d+)$/m },
  { flag: "--step67-only", prefix: "6-7 ", expected: 33, summary: /^STEP67_RESULT total=(\d+) failures=(\d+)$/m },
  { flag: "--step71-only", prefix: "7-1 ", expected: 12, summary: /^STEP71_RESULT total=(\d+) failures=(\d+)$/m },
  { flag: "--step7b-only", prefix: "7-B ", expected: 33, summary: /^STEP7B_RESULT total=(\d+) failures=(\d+)$/m },
  ...(step46Through47Only || step49OnwardOnly ? [{ flag: "--step8-only", prefix: "8 ", expected: 16, summary: /^STEP8_RESULT total=(\d+) failures=(\d+)$/m }] : []),
];
const stepCommandResults = stepCommandSuites.map((suite) => {
  const run = spawnSync(process.execPath, [targetedUiPath, "--keyboard-only", suite.flag, base], { encoding: "utf8" });
  const output = String(run.stdout ?? "");
  const stderr = String(run.stderr ?? "").trim();
  const checks = [...output.matchAll(new RegExp(`^(OK|NG) (${suite.prefix}.*)$`, "gm"))];
  const summary = output.match(suite.summary);
  const failures = summary ? Number(summary[2]) : -1;
  const reportedFailures = checks.filter(([, status]) => status === "NG").length;
  const complete = !run.error
    && summary !== null
    && Number(summary[1]) === suite.expected
    && checks.length === suite.expected
    && failures === reportedFailures;
  const expectedExit = complete && failures === 0 ? 0 : 1;
  return {
    ...suite,
    run,
    stderr,
    checks,
    summary,
    failures,
    complete,
    consistent: !run.error && run.status === expectedExit,
  };
});
for (const suite of stepCommandResults) {
  if (!suite.complete || !suite.consistent) {
    const detail = [suite.run.error?.message, suite.stderr, `results=${suite.checks.length}/${suite.expected}`, `exit=${suite.run.status}`]
      .filter(Boolean)
      .join(" | ");
    check(`${suite.prefix.trim()}限定UI runnerがsuiteを完了`, false, detail);
  }
  for (const result of suite.checks) {
    const [name, detail = ""] = result[2].split(" | ", 2);
    check(name, result[1] === "OK", detail);
  }
}
console.log(fails === 0 ? `RESULT: PASS (${total}項目)` : `RESULT: FAIL (${fails}/${total}項目)`);
process.exit(fails ? 1 : 0);
