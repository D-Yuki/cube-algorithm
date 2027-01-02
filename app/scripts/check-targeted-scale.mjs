import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { toEnvelope } from "../src/data/schema.js";
import { createDefaultThumbnailSettings } from "../src/core/thumbnail.js";
import { SEED_STORAGE_KEY } from "./test-data.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:5174/";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const profile = mkdtempSync(join(tmpdir(), "cdp-scale-"));
const failures = [];
const results = [];
const runCounts = [100, ...Array(10).fill(500), 1000];

function findBrowser() {
  const pf = process.env["ProgramFiles"];
  const pf86 = process.env["ProgramFiles(x86)"];
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    process.env.BROWSER_PATH,
    pf86 && join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    pf && join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    pf && join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    pf86 && join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    local && join(local, "Google", "Chrome", "Application", "chrome.exe"),
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("検証用Edge/Chromeが見つかりません");
  return found;
}

const browser = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let ws;
let port;
let id = 0;
const pending = new Map();
const protocolEvents = [];
const pageErrors = [];
const wall = () => Date.now();

try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/, 1)[0]);
      if (port > 0 && (await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break;
    } catch {
      await sleep(100);
    }
  }
  if (!port) throw new Error("専用DevToolsポートが起動しませんでした");
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else if (message.method?.startsWith("Page.")) {
      protocolEvents.push({ wall: wall(), method: message.method, params: message.params });
    } else if (message.method === "Runtime.exceptionThrown") {
      pageErrors.push(message.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`CDP応答タイムアウト: ${method}`));
    }, 120000);
    pending.set(requestId, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message);
    });
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
  const ev = async (expression) => {
    const result = (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result;
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitUntil = async (predicate, timeout = 15000) => {
    const start = wall();
    let last = null;
    let lastError = null;
    while (wall() - start < timeout) {
      try {
        last = JSON.parse(await ev(`JSON.stringify((${snapshotExpression})())`));
        if (predicate(last)) return { last, elapsedMs: wall() - start };
      } catch (error) {
        lastError = String(error);
        // Navigation can destroy the current execution context between probes.
      }
      await sleep(10);
    }
    return { last, lastError, elapsedMs: wall() - start };
  };
  const waitForGroupsLegacy = async (expected) => {
    const start = wall();
    let last = null;
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        last = JSON.parse(await ev(`JSON.stringify((${snapshotExpression})())`));
        if (last.groupRows === expected) return { last, elapsedMs: wall() - start, passed: true };
      } catch (error) {
        last = { error: String(error) };
      }
      await sleep(100);
    }
    return { last, elapsedMs: wall() - start, passed: false };
  };
  const snapshotExpression = `()=>{const title=document.querySelector('[data-role=title]')?.textContent??null;const groupList=document.querySelector('[data-role=group-list]');const groups=[...document.querySelectorAll('.group-row')];const counts=[...document.querySelectorAll('.group-count')].map(e=>e.textContent);const rows=document.querySelectorAll('.algo-row').length;let storedCounts=null;try{const d=JSON.parse(localStorage.getItem(${JSON.stringify(SEED_STORAGE_KEY)})).data;storedCounts={groups:d.groups.length,rows:d.algorithms.length}}catch{}return {wall:Date.now(),perf:performance.now(),timeOrigin:performance.timeOrigin,url:location.href,hash:location.hash,title,readyState:document.readyState,groupList:!!groupList,groupRows:groups.length,groupCountElements:counts.length,groupCounts:counts,rows,storedCounts}}`;

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.setLifecycleEventsEnabled", { enabled: true });
  await send("Page.navigate", { url: base });
  const initialHome = await waitUntil((state) => state.title === "ホーム");
  if (initialHome.last?.title !== "ホーム") {
    throw new Error(`初期ホーム画面を確認できません: ${JSON.stringify({ state: initialHome.last, lastError: initialHome.lastError, pageEvents: protocolEvents, pageErrors })}`);
  }

  const makeEnvelope = (count) => {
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
        initial: { mode: index % 2 ? "auto" : "command", command: index % 2 ? "" : "R U R'", colors: null },
        thumbnail: null,
      })),
      settings: { orientation: { top: 2, front: 0 }, listMode: "detail" },
    };
    return JSON.stringify(toEnvelope(data, "scale-targeted"));
  };

  for (let index = 0; index < runCounts.length; index++) {
    const count = runCounts[index];
    const groupSize = count / 10;
    const scaleRaw = JSON.stringify(makeEnvelope(count));
    const scaleTraceSource = `(()=>{localStorage.setItem(${JSON.stringify(SEED_STORAGE_KEY)},${scaleRaw});const trace=window.__scaleTrace=[];let last='';const sample=(reason)=>{const title=document.querySelector('[data-role=title]')?.textContent??null;const groups=document.querySelectorAll('.group-row').length;const counts=document.querySelectorAll('.group-count').length;const rows=document.querySelectorAll('.algo-row').length;const signature=JSON.stringify([location.hash,title,groups,counts,rows]);if(signature!==last){last=signature;trace.push({reason,wall:Date.now(),perf:performance.now(),url:location.href,title,groups,counts,rows})}};new MutationObserver(()=>sample('mutation')).observe(document,{subtree:true,childList:true,characterData:true});for(const name of ['DOMContentLoaded','readystatechange','load'])document.addEventListener(name,()=>sample(name));addEventListener('pageshow',()=>sample('pageshow'));addEventListener('hashchange',()=>sample('hashchange'));sample('document-start')})()`;
    const scriptId = (await send("Page.addScriptToEvaluateOnNewDocument", { source: scaleTraceSource })).result.identifier;
    const routeSet = await ev(`(()=>{location.hash='#/';return {wall:Date.now(),perf:performance.now(),url:location.href,title:document.querySelector('[data-role=title]')?.textContent??null}})()`);
    const previousTimeOrigin = await ev("performance.timeOrigin");
    const reloadRequestWall = wall();
    await send("Page.reload");
    const reloadAckWall = wall();

    const weakWaitStart = wall();
    const weak = await waitForGroupsLegacy(10);
    const weakWaitEnd = wall();
    const weakCaptureWall = wall();
    let weakSnapshot;
    try {
      weakSnapshot = JSON.parse(await ev(`JSON.stringify((${snapshotExpression})())`));
    } catch (error) {
      weakSnapshot = { error: String(error) };
    }

    const strictWaitStart = wall();
    const strict = await waitUntil((state) => state.timeOrigin !== previousTimeOrigin && state.hash === "#/" && state.title === "ホーム" && state.readyState === "complete" && state.groupList && state.groupRows === 10 && state.groupCountElements === 10 && state.groupCounts.every((value) => value === `手順 ${groupSize}件`));
    const homeReadyWall = wall();
    const homeSnapshot = strict.last;
    const homeTrace = await ev("JSON.stringify(window.__scaleTrace??[])").then(JSON.parse).catch(() => []);
    const events = protocolEvents.filter((event) => event.wall >= reloadRequestWall && event.wall <= homeReadyWall
      && (event.method === "Page.frameNavigated" || event.method === "Page.domContentEventFired" || event.method === "Page.loadEventFired" || (event.method === "Page.lifecycleEvent" && ["DOMContentLoaded", "load"].includes(event.params?.name))))
      .map((event) => ({ afterReloadMs: event.wall - reloadRequestWall, method: event.method, name: event.params?.name, url: event.params?.frame?.url }));
    const shortState = (state) => state && ({ wall: state.wall, perf: state.perf, url: state.url, hash: state.hash, title: state.title, readyState: state.readyState, groupList: state.groupList, groupRows: state.groupRows, groupCountElements: state.groupCountElements, groupCounts: state.groupCounts, rows: state.rows, storedCounts: state.storedCounts });

    const allRouteSet = await ev(`(()=>{location.hash='#/all';return {wall:Date.now(),perf:performance.now(),url:location.href,title:document.querySelector('[data-role=title]')?.textContent??null}})()`);
    const allReady = await waitUntil((state) => state.hash === "#/all" && state.title === "全手順" && state.rows === count);
    const allReadyWall = wall();
    const storeSnapshot = await ev(`import('/src/data/store.js').then(store=>JSON.stringify({groups:store.listGroups().length,rows:store.listAlgorithms().length,groupCounts:store.listGroups().map(group=>group.count)}))`).then(JSON.parse).catch((error) => ({ error: String(error) }));
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptId });

    const record = {
      run: index + 1,
      count,
      groupSize,
      routeSet,
      reloadRequestWall,
      reloadAckWall,
      weakWait: { startWall: weakWaitStart, elapsedMs: weak.elapsedMs, endWall: weakWaitEnd, passed: weak.passed, state: shortState(weak.last) },
      weakCapture: { wall: weakCaptureWall, state: shortState(weakSnapshot) },
      strictWait: { startWall: strictWaitStart, elapsedMs: strict.elapsedMs, readyWall: homeReadyWall, ready: strict.last?.title === "ホーム" && strict.last?.groupRows === 10 && strict.last?.groupCountElements === 10 },
      homeTrace: homeTrace.map((item) => ({ afterReloadMs: item.wall - reloadRequestWall, perf: item.perf, reason: item.reason, url: item.url, title: item.title, groups: item.groups, counts: item.counts, rows: item.rows })),
      pageEvents: events,
      allRouteSet,
      allReady: { wall: allReadyWall, elapsedMs: allReady.elapsedMs, state: shortState(allReady.last) },
      homeGroups: homeSnapshot?.groupCountElements ?? null,
      rows: allReady.last?.rows ?? null,
      storedCounts: homeSnapshot?.storedCounts ?? null,
      storeSnapshot,
      pageErrors: [...pageErrors],
    };
    const passed = record.strictWait.ready && record.rows === count && record.homeGroups === 10
      && record.storedCounts?.groups === 10 && record.storedCounts?.rows === count
      && record.storeSnapshot.groups === 10 && record.storeSnapshot.rows === count;
    const weakWaitState = record.weakWait.state;
    const weakCaptureState = record.weakCapture.state;
    const staleRead = record.weakWait.passed && weakWaitState?.groupRows === 10
      && (weakWaitState?.timeOrigin === previousTimeOrigin || weakCaptureState?.groupRows !== 10 || weakCaptureState?.title !== "ホーム");
    record.staleRead = staleRead;
    results.push({ ...record, passed });
    console.log(`RUN ${JSON.stringify({
      run: record.run,
      count: record.count,
      routeBeforeReload: { url: record.routeSet.url, title: record.routeSet.title },
      reload: {
        requestToAckMs: record.reloadAckWall - record.reloadRequestWall,
        frameNavigatedMs: record.pageEvents.find((event) => event.method === "Page.frameNavigated")?.afterReloadMs ?? null,
        domContentLoadedMs: record.pageEvents.find((event) => event.name === "DOMContentLoaded")?.afterReloadMs ?? null,
        loadMs: record.pageEvents.find((event) => event.name === "load")?.afterReloadMs ?? null,
      },
      weakWait: { elapsedMs: record.weakWait.elapsedMs, passed: record.weakWait.passed, url: weakWaitState?.url, title: weakWaitState?.title, readyState: weakWaitState?.readyState, rows: weakWaitState?.groupRows },
      countCapture: { afterReloadMs: record.weakCapture.wall - record.reloadRequestWall, url: weakCaptureState?.url, title: weakCaptureState?.title, readyState: weakCaptureState?.readyState, groups: weakCaptureState?.groupRows, countElements: weakCaptureState?.groupCountElements },
      homeRender: record.homeTrace.find((event) => event.reason === "mutation")?.afterReloadMs ?? null,
      allRoute: { url: record.allRouteSet.url, titleAtChange: record.allRouteSet.title, readyMsAfterRoute: record.allReady.wall - record.allRouteSet.wall, rows: record.rows },
      storedCounts: record.storedCounts,
      storeCounts: { groups: record.storeSnapshot.groups, rows: record.storeSnapshot.rows },
      staleRead,
      passed,
    })}`);
    if (!passed) failures.push(record);
  }
} catch (error) {
  console.error(error.stack ?? error);
  failures.push(String(error));
} finally {
  try {
    ws?.close();
    const exit = new Promise((resolve) => browser.once("exit", resolve));
    browser.kill();
    await Promise.race([exit, sleep(5000)]);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

console.log(failures.length ? `RESULT: FAIL (${failures.length} issues)` : `RESULT: PASS (${runCounts.length} scale cases)`);
console.log(`STALE_READS ${JSON.stringify(Object.fromEntries([100, 500, 1000].map((count) => {
  const selected = results.filter((record) => record.count === count);
  return [count, `${selected.filter((record) => record.staleRead).length}/${selected.length}`];
})))}`);
process.exit(failures.length ? 1 : 0);