import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manualInvalidSeedEnvelopeText, manualSeedEnvelopeText, seedEnvelopeText, SEED_STORAGE_KEY } from "./test-data.mjs";
import { SCHEMA_VERSION } from "../src/data/schema.js";

const base = process.argv.slice(2).find((argument) => !argument.startsWith("--")) ?? "http://127.0.0.1:5174/";
try {
  const response = await fetch(base, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
} catch (error) {
  console.error(`開発サーバーに接続できません: ${base} (${error.message})`);
  process.exit(1);
}
const scrollOnly = process.argv.includes("--scroll-only");
const inputModeOnly = process.argv.includes("--inputmode-only");
const statusInvarianceOnly = process.argv.includes("--status-invariance-only");
const step8Only = process.argv.includes("--step8-only");
const step9Only = process.argv.includes("--step9-only");
const pwaOnly = process.argv.includes("--pwa-only");
const thumbnailOnly = process.argv.includes("--thumbnail-only");
const thumbnailPerformanceOnly = process.argv.includes("--thumbnail-performance-only");
const keyboardOnly = process.argv.includes("--keyboard-only") || inputModeOnly || statusInvarianceOnly || step8Only || thumbnailOnly || thumbnailPerformanceOnly;
const step65Only = process.argv.includes("--step65-only");
const step66Only = process.argv.includes("--step66-only");
const step67Only = process.argv.includes("--step67-only");
const step71Only = process.argv.includes("--step71-only");
const step45FailureOnly = process.argv.includes("--step45-failure-only");
const step7bOnly = process.argv.includes("--step7b-only");
const step67Isolated = step67Only && !step65Only && !step66Only;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function closeBrowserProcess(browser, port) {
  if (!browser || browser.exitCode !== null) return true;
  const exited = new Promise((resolve) => browser.once("exit", resolve));
  let control;
  try {
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    control = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Browser.close接続タイムアウト")), 3000);
      control.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      control.addEventListener("error", (error) => { clearTimeout(timer); reject(error); }, { once: true });
    });
    control.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    if (await Promise.race([exited.then(() => true), sleep(5000).then(() => false)])) return true;
  } catch {
    // Fall back to terminating the test-owned browser process.
  } finally {
    control?.close();
  }
  if (browser.exitCode === null) browser.kill();
  return Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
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
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("検証用Edge/Chromeが見つかりません");
  return found;
}

const profile = mkdtempSync(join(tmpdir(), "cdp-targeted-"));
const browser = spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let ws;
let port;
let id = 0;
const pending = new Map();
const failures = [];
const pageErrors = [];
let step65Total = 0;
let step66Total = 0;
let step67Total = 0;
let step71Total = 0;
let step45FailureTotal = 0;
let step7bTotal = 0;
let step8Total = 0;
let step9Total = 0;
let pwaTotal = 0;
let thumbnailTotal = 0;
let thumbnailPerformanceTotal = 0;
let step65Failures = 0;
let step66Failures = 0;
let step67Failures = 0;
let step71Failures = 0;
let step45FailureFailures = 0;
let step7bFailures = 0;
let step8Failures = 0;
let step9Failures = 0;
let pwaFailures = 0;
let thumbnailFailures = 0;
let thumbnailPerformanceFailures = 0;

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
    } else if (message.method === "Runtime.exceptionThrown" || (message.method === "Runtime.consoleAPICalled" && message.params.type === "error")) {
      pageErrors.push(message.method === "Runtime.exceptionThrown" ? message.params.exceptionDetails.text : message.params.args.map((arg) => arg.value ?? arg.description).join(" "));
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
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (response.result.exceptionDetails) {
      throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text);
    }
    const result = response.result.result;
    return result.subtype === "null" ? null : result.value;
  };
  const q = (value) => JSON.stringify(value);
  const click = (selector) => ev(`(()=>{const e=document.querySelector(${q(selector)});if(!e)return false;e.click();return true})()`);
  const setField = (selector, value) => ev(`(()=>{const e=document.querySelector(${q(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${q(value)});e.setSelectionRange(e.value.length,e.value.length);e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  const setInput = (selector, value) => ev(`(()=>{const e=document.querySelector(${q(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${q(value)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  const keyPosition = (key) => ev(`(()=>{const r=document.querySelector('[data-key=${q(key)}]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  const tap = async (key) => {
    const { x, y } = await keyPosition(key);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(60);
  };
  const press = (key) => step65Only || step66Only || step67Only || step71Only ? click(`[data-key=${q(key)}]`) : tap(key);
  const navigate = async (hash) => {
    if (new URL(base).origin === await ev("location.origin") && new URL(base).pathname === "/") {
      await ev("import('/src/ui/nav-guard.js').then(m=>m.clearGuard())");
    }
    await send("Page.navigate", { url: "about:blank" });
    await sleep(100);
    await send("Page.navigate", { url: base });
    await sleep(700);
    await ev(`location.hash=${q(hash)};true`);
    await sleep(120);
  };
  const check = (name, condition, evidence) => {
    console.log(`${condition ? "OK" : "NG"} ${name}${evidence ? ` | ${JSON.stringify(evidence)}` : ""}`);
    const isStep65 = name.startsWith("6-5 ");
    const isStep66 = name.startsWith("6-6 ");
    const isStep67 = name.startsWith("6-7 ");
    const isStep71 = name.startsWith("7-1 ");
    const isStep45Failure = name.startsWith("4-5 ");
    const isStep7b = name.startsWith("7-B ");
    const isStep8 = name.startsWith("8 ");
    const isStep9 = name.startsWith("9 ");
    const isPwa = name.startsWith("PWA ");
    const isThumbnail = name.startsWith("Thumbnail ");
    const isThumbnailPerformance = name.startsWith("Thumbnail performance ");
    if (isStep65) step65Total++;
    if (isStep66) step66Total++;
    if (isStep67) step67Total++;
    if (isStep71) step71Total++;
    if (isStep45Failure) step45FailureTotal++;
    if (isStep7b) step7bTotal++;
    if (isStep8) step8Total++;
    if (isStep9) step9Total++;
    if (isPwa) pwaTotal++;
    if (isThumbnail) thumbnailTotal++;
    if (isThumbnailPerformance) thumbnailPerformanceTotal++;
    const focusedSuite = step65Only || step66Only || step67Only || step71Only || step45FailureOnly || step7bOnly || step8Only || step9Only || pwaOnly || inputModeOnly || statusInvarianceOnly || thumbnailOnly || thumbnailPerformanceOnly;
    const included = (!focusedSuite || (step65Only && isStep65) || (step66Only && isStep66) || (step67Only && isStep67) || (step71Only && isStep71) || (step45FailureOnly && isStep45Failure) || (step7bOnly && isStep7b) || (step8Only && isStep8) || (step9Only && isStep9) || (pwaOnly && isPwa) || (inputModeOnly && name.startsWith("Android入力")) || (statusInvarianceOnly && name.startsWith("4-5 status invariance")) || (thumbnailOnly && isThumbnail && !isThumbnailPerformance) || (thumbnailPerformanceOnly && isThumbnailPerformance));
    if (!condition && included) {
      failures.push(name);
      if (isStep65) step65Failures++;
      if (isStep66) step66Failures++;
      if (isStep67) step67Failures++;
      if (isStep71) step71Failures++;
      if (isStep45Failure) step45FailureFailures++;
      if (isStep7b) step7bFailures++;
      if (isStep8) step8Failures++;
      if (isStep9) step9Failures++;
      if (isPwa) pwaFailures++;
      if (isThumbnail) thumbnailFailures++;
      if (isThumbnailPerformance) thumbnailPerformanceFailures++;
    }
  };

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  let seedText = step8Only || pwaOnly ? await manualSeedEnvelopeText({ listMode: "detail" }) : seedEnvelopeText({ listMode: "detail" });
  if (step7bOnly) {
    const envelope = JSON.parse(seedText);
    envelope.data.algorithms.find((algorithm) => algorithm.id === "tmp-a1").command = "R2 U R2' U R U2 R2";
    seedText = JSON.stringify(envelope);
  }
  const hiddenColorFixture = Array.from({ length: 54 }, (_, index) => index % 6);
  if (thumbnailOnly) {
    const envelope = JSON.parse(seedText);
    envelope.data.algorithms.find((algorithm) => algorithm.id === "tmp-a2").thumbnail = {
      kind: "cube", colorMode: { mode: "all", colors: [] }, orientation: null, colors: hiddenColorFixture,
    };
    seedText = JSON.stringify(envelope);
  }
  const seedSource = `(()=>{if(location.origin===${q(new URL(base).origin)})localStorage.setItem(${q(SEED_STORAGE_KEY)},${q(seedText)})})()`;
  let seedScriptId = (await send("Page.addScriptToEvaluateOnNewDocument", { source: seedSource })).result.identifier;

  if (thumbnailPerformanceOnly) {
    await navigate("#/all");
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seedScriptId });
    const waitFor = async (expression, timeout = 12000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const result = await ev(expression);
        if (result) return result;
        await sleep(100);
      }
      return null;
    };
    const makePerformanceSeed = async (count, mode = "manual") => ev(`import('/src/core/cube-colors.js').then(({solvedColors})=>{
      const envelope=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)}));
      const group={...envelope.data.groups[0],id:'perf-group',name:'Performance',thumbnail:{kind:'cube',colorMode:{mode:'all',colors:[]}}};
      const tokens=['R','U','F','L','D','B','M','E','S','x','y','z'];
      const commandFor=index=>{let value=index;const parts=[];for(let digit=0;digit<4;digit++){parts.unshift(tokens[value%tokens.length]);value=Math.floor(value/tokens.length)}return parts.join(' ')};
      envelope.data.groups=[group];
      envelope.data.algorithms=Array.from({length:${count}},(_,index)=>({id:'perf-a'+index,groupId:group.id,name:'Perf '+String(index).padStart(4,'0'),command:commandFor(index),comment:'',status:index%3,
        initial:{mode:${q(mode)},command:'',colors:${q(mode)}==='manual'?solvedColors():null},thumbnail:null}));
      envelope.data.settings.listMode='detail';
      localStorage.setItem(${q(SEED_STORAGE_KEY)},JSON.stringify(envelope));
      return true;
    })`);
    const waitForSvgs = async (count, timeout = 90000) => waitFor(`document.querySelectorAll('.thumbnail-list svg').length===${count}`, timeout);

    for (const count of [100, 500, 1000]) {
      await makePerformanceSeed(count);
      await send("Page.reload", { ignoreCache: true });
      await sleep(500);
      await ev("location.hash='#/all';true");
      await sleep(120);
      await ev("window.__thumbnailRenderStart=performance.now();true");
      await click("[data-role=mode-thumbnail]");
      const rendered = await waitForSvgs(count);
      const renderState = await ev(`(()=>({rows:document.querySelectorAll('.thumbnail-cell').length,svgs:document.querySelectorAll('.thumbnail-list svg').length,
        errors:document.querySelectorAll('.thumbnail-list .thumbnail-error').length,players:document.querySelectorAll('twisty-player').length,
        blockedResources:performance.getEntriesByType('resource').map(entry=>entry.name).filter(name=>/search-worker|twips_wasm|solver/i.test(name)).length,
        imageRatio:(()=>{const image=document.querySelector('.thumbnail-image[data-kind="cube"]');const box=image?.getBoundingClientRect();return box?.height?box.width/box.height:0})(),
        svgRatio:(()=>{const viewBox=document.querySelector('.thumbnail-list svg')?.viewBox.baseVal;return viewBox?.height?viewBox.width/viewBox.height:0})(),
        svgFill:(()=>{const image=document.querySelector('.thumbnail-image[data-kind="cube"]')?.getBoundingClientRect();const svg=document.querySelector('.thumbnail-list svg')?.getBoundingClientRect();return image&&svg?{width:svg.width/image.width,height:svg.height/image.height}:null})(),
        renderMs:Math.round(performance.now()-window.__thumbnailRenderStart)}))()`);
      await ev("window.__thumbnailSortStart=performance.now();document.querySelector('[data-role=sort-name]').click();true");
      const sorted = await waitForSvgs(count);
      const sortState = await ev(`({ms:Math.round(performance.now()-window.__thumbnailSortStart),rows:document.querySelectorAll('.thumbnail-cell').length,svgs:document.querySelectorAll('.thumbnail-list svg').length})`);
      check(`Thumbnail performance ${count}件を実SVGで描画しPlayer/solver資源なし`, rendered && sorted
        && renderState.rows === count && renderState.svgs === count && renderState.errors === 0 && renderState.players === 0
        && renderState.blockedResources === 0 && Math.abs(renderState.imageRatio - 101 / 81) < 0.02
        && Math.abs(renderState.svgRatio - 101 / 81) < 0.02 && renderState.svgFill?.width >= 0.99 && renderState.svgFill?.height >= 0.99
        && renderState.renderMs < 30000 && sortState.rows === count && sortState.svgs === count && sortState.ms < 15000,
      { ...renderState, sortMs: sortState.ms });
    }

    await makePerformanceSeed(100, "auto");
    await send("Page.reload", { ignoreCache: true });
    await sleep(500);
    await ev("location.hash='#/all';true");
    await sleep(100);
    await ev(`(()=>{document.querySelector('[data-role=mode-thumbnail]').click();setTimeout(()=>{location.hash='#/'},0);return true})()`);
    await sleep(2000);
    const staleState = await ev(`({hash:location.hash,thumbnailLists:document.querySelectorAll('.thumbnail-list').length,thumbnailSvgs:document.querySelectorAll('.thumbnail-list svg').length,errors:document.querySelectorAll('[data-role=screen] .thumbnail-error').length,players:document.querySelectorAll('twisty-player').length})`);
    check("Thumbnail performance 非同期生成中の画面離脱後に古いSVGを別画面へ適用しない", staleState.hash === "#/"
      && staleState.thumbnailLists === 0 && staleState.thumbnailSvgs === 0 && staleState.errors === 0 && staleState.players === 0, staleState);
  }

  if (thumbnailOnly) {
    const setHash = async (hash) => {
      await ev(`location.hash=${q(hash)};true`);
      await sleep(180);
    };
    const waitFor = async (expression, timeout = 12000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const result = await ev(expression);
        if (result) return result;
        await sleep(100);
      }
      return null;
    };
    await navigate("#/all");
    await click("[data-role=mode-thumbnail]");
    await sleep(300);
    const listState = await ev(`(()=>{const list=document.querySelector('.thumbnail-list');return {rows:document.querySelectorAll('.thumbnail-cell').length,columns:list?getComputedStyle(list).gridTemplateColumns.split(' ').length:0,
      forbidden:document.querySelectorAll('.thumbnail-list [data-role=edit],.thumbnail-list [data-role=drag-handle],.thumbnail-list [data-role=move-up],.thumbnail-list [data-role=move-down],.thumbnail-list [data-role=algo-moves],.thumbnail-list [data-role=algo-command]').length,
      noFigure:[...document.querySelectorAll('.thumbnail-list [data-role=thumbnail]')].filter(link=>link.textContent==='図なし').length,
      status:document.querySelectorAll('.thumbnail-list [data-role=status]').length,links:[...document.querySelectorAll('.thumbnail-list [data-role=thumbnail],.thumbnail-list [data-role=algo-name]')].every(link=>link.href.includes('#/play/')),
      players:document.querySelectorAll('twisty-player').length,hash:location.hash,listMode:JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.settings.listMode}})()`);
    check("Thumbnail 図示一覧は4列・名前/状況/再生リンクのみで3D Playerを作らない", listState.rows === 12 && listState.columns === 4
      && listState.forbidden === 0 && listState.noFigure === 11 && listState.status === 12 && listState.links && listState.players === 0 && listState.hash === "#/all", listState);

    const viewportResults = [];
    for (const width of [320, 360, 390, 412]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 2, mobile: true });
      await sleep(60);
      viewportResults.push(await ev(`(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,columns:getComputedStyle(document.querySelector('.thumbnail-list')).gridTemplateColumns.split(' ').length}))()`));
    }
    check("Thumbnail 320/360/390/412pxで4列を維持し横はみ出しなし", viewportResults.every((item) => item.columns === 4 && item.scroll <= item.client), viewportResults);
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });

    const layoutState = await ev(`(()=>{const firstName=document.querySelector('.thumbnail-name');firstName.textContent='VERY_LONG_ALGORITHM_NAME_'.repeat(8);const cells=[...document.querySelectorAll('.thumbnail-cell')];const measurements=cells.map(cell=>{const image=cell.querySelector('.thumbnail-image').getBoundingClientRect();const name=cell.querySelector('.thumbnail-name');const nameBox=name.getBoundingClientRect();const status=cell.querySelector('[data-role=status]').getBoundingClientRect();const style=getComputedStyle(name);return {top:cell.getBoundingClientRect().top,bottom:cell.getBoundingClientRect().bottom,imageName:nameBox.top-image.bottom,nameStatus:status.top-nameBox.bottom,statusHeight:status.height,nameFits:name.scrollWidth<=name.clientWidth&&name.scrollHeight<=name.clientHeight+1,minHeight:style.minHeight,display:style.display,overflowWrap:style.overflowWrap}});const rows=[];for(const item of measurements){let row=rows.find(value=>Math.abs(value.top-item.top)<1);if(!row)rows.push(row={top:item.top,bottom:item.bottom});else row.bottom=Math.max(row.bottom,item.bottom)}return {measurements,rows,rowGap:rows.length>1?rows[1].top-rows[0].bottom:null}})()`);
    check("Thumbnail 一覧は図/名前/状況を2px間隔、状況24px、行間16pxで配置し長い名前を折り返す", layoutState.measurements.length === 12
      && layoutState.measurements.every(item=>Math.abs(item.imageName-2)<1&&Math.abs(item.nameStatus-2)<1&&Math.abs(item.statusHeight-24)<1&&item.nameFits&&item.minHeight==='auto'&&item.display==='block'&&item.overflowWrap==='anywhere')
      && Math.abs(layoutState.rowGap-16)<1, layoutState);

    const sortState = await ev(`(()=>{const ids=()=>[...document.querySelectorAll('.thumbnail-cell')].map(row=>row.dataset.id);const free=ids();document.querySelector('[data-role=sort-name]').click();const name=ids();const names=[...document.querySelectorAll('.thumbnail-cell')].map(row=>row.querySelector('.thumbnail-name').textContent);document.querySelector('[data-role=sort-status]').click();const status=[...document.querySelectorAll('.thumbnail-cell')].map(row=>{const button=row.querySelector('[data-role=status]');return button.classList.contains('status-none')?0:button.classList.contains('status-learning')?1:2});document.querySelector('[data-role=sort-free]').click();return {free,name,nameSorted:names.every((value,index)=>!index||names[index-1].localeCompare(value,'ja')<=0),statusSorted:status.every((value,index)=>!index||status[index-1]<=value),freeRestored:JSON.stringify(ids())===JSON.stringify(free)}})()`);
    check("Thumbnail 自由順/名前順/習得状況順が利用でき、自由順へ戻せる", sortState.nameSorted && sortState.statusSorted && sortState.freeRestored, sortState);
    const firstStatus = await ev(`document.querySelector('.thumbnail-cell [data-role=status]').textContent`);
    const beforeStatusHash = await ev("location.hash");
    await click(".thumbnail-cell [data-role=status]");
    const afterStatus = await ev(`({label:document.querySelector('.thumbnail-cell [data-role=status]').textContent,hash:location.hash})`);
    check("Thumbnail 習得状況操作は既存循環で更新し画面遷移しない", afterStatus.label !== firstStatus && afterStatus.hash === beforeStatusHash, afterStatus);

    await setHash("#/");
    await click(".group-row[data-id=tmp-g1] [data-role=row-menu]");
    await click(".group-row[data-id=tmp-g1] [data-role=group-thumbnail-open]");
    await ev(`(()=>{const kind=document.querySelector('[data-role=group-thumbnail-kind]');kind.value='top';kind.dispatchEvent(new Event('change',{bubbles:true}));const mode=document.querySelector('[data-role=group-thumbnail-color-mode]');mode.value='selected';mode.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await click("[data-role=thumbnail-color-0]");
    await click("[data-role=thumbnail-color-2]");
    await click("[data-role=save-group-thumbnail]");
    const groupSettings = await ev(`(()=>{const value=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.groups.find(group=>group.id==='tmp-g1').thumbnail;return {value,panel:!!document.querySelector('[data-role=group-thumbnail-settings]')}})()`);
    check("Thumbnail グループ標準は種類と複数選択色を明示保存", groupSettings.value.kind === "top"
      && groupSettings.value.colorMode.mode === "selected" && JSON.stringify(groupSettings.value.colorMode.colors) === "[0,2]" && !groupSettings.panel, groupSettings);

    await setHash("#/new?group=tmp-g1&from=%2Fall");
    await setInput("[data-role=name]", "サムネイル試験");
    await setField("[data-role=command]", "R U");
    const formLink = await ev(`(()=>{const link=document.querySelector('[data-role=thumbnail-settings-link]');return {hash:location.hash,href:link?.getAttribute('href'),dirty:JSON.stringify(window.location.hash)}})()`);
    await click("[data-role=thumbnail-settings-link]");
    await sleep(250);
    const routeCheck = await ev(`Promise.all([import('/src/ui/routes.js'),import('/src/ui/nav-guard.js')]).then(([routes,guard])=>{const route=routes.resolveRoute(${q(formLink.href ?? "")});return {hash:location.hash,route:route?.screen.name,param:route?.param,ret:route?.query.get('ret'),safe:route?routes.safeThumbnailReturn(route.param,route.query.get('ret')):null,blocked:guard.shouldBlock(${q(formLink.href ?? "")})}})`);
    check("Thumbnail 編集フォームの設定リンクは同じsessionへ遷移できる", routeCheck.route === "thumbnail" && routeCheck.param === "new" && !routeCheck.blocked
      && routeCheck.hash.startsWith("#/thumbnail/new?"), { formLink, routeCheck });
    await waitFor("document.querySelector('[data-role=thumbnail-preview-status]')?.textContent !== '生成中'");
    const editorState = await ev(`(()=>({hash:location.hash,settings:!!document.querySelector('[data-role=thumbnail-inherit]'),kind:document.querySelectorAll('.thumbnail-kind-options button').length,
      panels:document.querySelectorAll('.thumbnail-accordion').length,confirm:!!document.querySelector('[data-role=thumbnail-confirm]'),players:document.querySelectorAll('twisty-player').length}))()`);
    check("Thumbnail 専用画面に種類/preview/確定と排他的な4項目を表示しPlayerを作らない", editorState.hash.startsWith("#/thumbnail/new?")
      && editorState.settings && editorState.kind === 3 && editorState.panels === 4 && editorState.confirm && editorState.players === 0, editorState);

    await click("[data-role=thumbnail-individual]");
    await click("[data-role=thumbnail-kind-cube]");
    await click("[data-role=thumbnail-panel-orientation]");
    await click("[data-role=thumbnail-rotate-up]");
    await click("[data-role=thumbnail-panel-color]");
    const accordionState = await ev(`(()=>({open:[...document.querySelectorAll('.thumbnail-accordion-toggle')].filter(item=>item.getAttribute('aria-expanded')==='true').map(item=>item.dataset.role)}))()`);
    check("Thumbnail 4項目は単一展開で切替できる", accordionState.open.length === 1 && accordionState.open[0] === "thumbnail-panel-color", accordionState);
    await click("[data-role=thumbnail-panel-orientation]");
    await click("[data-role=thumbnail-orientation-reset]");
    await waitFor("!!document.querySelector('[data-role=thumbnail-editor-svg]')");
    await click("[data-role=thumbnail-panel-paint]");
    await click("[data-role=thumbnail-paint-6]");
    await waitFor("!!document.querySelector('[data-role=thumbnail-editor-svg]')");
    const displayedIndexes = await ev(`import('/src/core/thumbnail.js').then(module=>module.thumbnailCellMap('cube').map(cell=>cell.stickerIndex))`);
    const hiddenIndexes = Array.from({ length: 54 }, (_, index) => index).filter(index => !displayedIndexes.includes(index));
    const editorCells = await ev(`(()=>{const svg=document.querySelector('[data-role=thumbnail-editor-svg]');const box=svg.getBoundingClientRect();return {polygons:svg.querySelectorAll('polygon').length,rectangles:svg.querySelectorAll('rect').length,editCells:svg.querySelectorAll('[data-sticker-index]').length,ratio:box.height?box.width/box.height:0,previewRatio:(()=>{const preview=svg.parentElement.getBoundingClientRect();return preview.height?preview.width/preview.height:0})()}})()`);
    check("Thumbnail 立体設定previewは27マスのみ編集可能で投影比のまま表示枠を使う", editorCells.polygons === 27 && editorCells.rectangles === 0
      && editorCells.editCells === 27 && Math.abs(editorCells.ratio-101/81)<0.02 && Math.abs(editorCells.previewRatio-101/81)<0.02, editorCells);
    const paintedStickerIndex = displayedIndexes[0];
    await ev(`(()=>{const cell=document.querySelector('[data-role=thumbnail-editor-svg] [data-sticker-index="${paintedStickerIndex}"]');if(!cell)throw new Error('visible sticker missing');cell.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true})()`);
    await click("[data-role=thumbnail-panel-reset]");
    await click("[data-role=thumbnail-regenerate]");
    const regeneratePrompt = await ev(`!document.querySelector('[data-role=thumbnail-regenerate-confirm]').hidden`);
    await click("[data-role=thumbnail-regenerate-cancel]");
    await waitFor("!!document.querySelector('[data-role=thumbnail-editor-svg]')");
    const retainedPaintFill = await ev(`document.querySelector('[data-role=thumbnail-editor-svg] [data-sticker-index="${paintedStickerIndex}"]')?.getAttribute('fill')`);
    await click("[data-role=thumbnail-reset-all]");
    const resetPrompt = await ev(`!document.querySelector('[data-role=thumbnail-regenerate-confirm]').hidden`);
    await click("[data-role=thumbnail-regenerate-cancel]");
    await waitFor("!!document.querySelector('[data-role=thumbnail-editor-svg]')");
    const retainedAfterResetCancel = await ev(`document.querySelector('[data-role=thumbnail-editor-svg] [data-sticker-index="${paintedStickerIndex}"]')?.getAttribute('fill')`);
    check("Thumbnail 再生成と全設定リセットは手塗り色を確認し、キャンセルで保持", regeneratePrompt && resetPrompt
      && retainedPaintFill === "#808080" && retainedAfterResetCancel === "#808080", { regeneratePrompt, resetPrompt, retainedPaintFill, retainedAfterResetCancel });
    const beforeConfirm = await ev(`JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.some(algorithm=>algorithm.name==='サムネイル試験')`);
    await click("[data-role=thumbnail-confirm]");
    const parentDraft = await ev(`({hash:location.hash,name:document.querySelector('[data-role=name]')?.value,stored:JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.some(algorithm=>algorithm.name==='サムネイル試験')})`);
    await click("[data-role=save]");
    const persistedPaint = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const algorithm=data.algorithms.find(item=>item.name==='サムネイル試験');return {thumbnail:algorithm?.thumbnail,colors:algorithm?.thumbnail?.colors,hidden:${q(hiddenIndexes)}.map(index=>algorithm?.thumbnail?.colors?.[index]),count:data.algorithms.length}})()`);
    check("Thumbnail 手順設定画面から親フォームへ確定し、全54色の編集データを保存", !beforeConfirm
      && parentDraft.hash.startsWith("#/new?") && parentDraft.name === "サムネイル試験" && !parentDraft.stored
      && persistedPaint.thumbnail?.kind === "cube" && persistedPaint.colors.length === 54
      && persistedPaint.colors[paintedStickerIndex] === 6 && persistedPaint.colors.every((color)=>Number.isInteger(color)&&color>=0&&color<=6),
    { beforeConfirm, parentDraft, colors: persistedPaint.colors?.length, paintedStickerIndex, count: persistedPaint.count });

    await setHash("#/edit/tmp-a2?from=%2Fall");
    await setInput("[data-role=name]", "編集draft保持");
    await click("[data-role=thumbnail-settings-link]");
    await click("[data-role=thumbnail-individual]");
    await click("[data-role=thumbnail-panel-paint]");
    await click("[data-role=thumbnail-paint-6]");
    await waitFor("!!document.querySelector('[data-role=thumbnail-editor-svg]')");
    const seededEditorState = await ev(`(()=>({cells:document.querySelectorAll('[data-role=thumbnail-editor-svg] [data-sticker-index]').length,polygons:document.querySelectorAll('[data-role=thumbnail-editor-svg] polygon').length,rectangles:document.querySelectorAll('[data-role=thumbnail-editor-svg] rect').length}))()`);
    const seededVisibleIndex = await ev(`document.querySelector('[data-role=thumbnail-editor-svg] [data-sticker-index]')?.getAttribute('data-sticker-index')`);
    await ev(`(()=>{const cell=document.querySelector('[data-role=thumbnail-editor-svg] [data-sticker-index="${seededVisibleIndex}"]');cell.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true})()`);
    await click("[data-role=back]");
    const guardVisible = await ev(`!document.querySelector('[data-role=thumbnail-leave-confirm]').hidden`);
    await click("[data-role=thumbnail-keep]");
    const remained = await ev("location.hash.startsWith('#/thumbnail/tmp-a2?')");
    await click("[data-role=back]");
    await click("[data-role=thumbnail-discard]");
    const returnedDraft = await ev(`({hash:location.hash,name:document.querySelector('[data-role=name]')?.value,stored:JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.find(algorithm=>algorithm.id==='tmp-a2').name})`);
    const retainedSeedColors = await ev(`JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.find(algorithm=>algorithm.id==='tmp-a2').thumbnail.colors`);
    check("Thumbnail 27セル編集と未保存破棄で、保存済み54色（非表示色を含む）を維持", guardVisible && remained
      && seededEditorState.cells === 27 && seededEditorState.polygons === 27 && seededEditorState.rectangles === 0
      && returnedDraft.hash.startsWith("#/edit/tmp-a2?") && returnedDraft.name === "編集draft保持" && returnedDraft.stored !== returnedDraft.name
      && JSON.stringify(retainedSeedColors) === JSON.stringify(hiddenColorFixture),
    { guardVisible, remained, returnedDraft, seededEditorState, retainedColors: retainedSeedColors });
    await click("[data-role=cancel]");
    await click("[data-role=discard]");
    check("Thumbnail ブラウザーconsole/ページ例外なし", pageErrors.length === 0, pageErrors);
  }

  if (pwaOnly) {
    await navigate("#/all");
    const swRegistration = await ev(`(async()=>{const ready=await Promise.race([navigator.serviceWorker.ready.then(registration=>({registration,state:'ready'})),new Promise(resolve=>setTimeout(async()=>resolve({registrations:await navigator.serviceWorker.getRegistrations(),state:'timeout'}),5000))]);return {state:ready.state,href:location.href,controller:!!navigator.serviceWorker.controller,registrations:ready.registrations??[ready.registration].filter(Boolean).map(registration=>({scope:registration.scope,active:registration.active?.state,installing:registration.installing?.state,waiting:registration.waiting?.state}))}})()`);
    if (swRegistration.state !== "ready") throw new Error(`PWA Service Worker準備待ち: ${JSON.stringify({ ...swRegistration, pageErrors })}`);
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seedScriptId });
    await send("Page.reload", { ignoreCache: true });
    await sleep(1000);

    const pwaState = await ev(`(async()=>{
      const manifestUrl=document.querySelector('link[rel="manifest"]')?.href;
      const manifest=await (await fetch(manifestUrl)).json();
      const registration=await navigator.serviceWorker.ready;
      const scope=new URL(registration.scope);
      const cacheNames=(await caches.keys()).filter(name=>name.startsWith('cube-algorithm-'));
      const cacheName=cacheNames.find(name=>name.startsWith('cube-algorithm-'));
      const cache=await caches.open(cacheName);
      const swText=await (await fetch(new URL('sw.js',registration.scope))).text();
      const precache=JSON.parse(swText.match(/const PRECACHE_URLS = (.*);/)[1]);
      const missing=[];
      for(const path of precache)if(!await cache.match(new URL(path,location.href)))missing.push(path);
      const icons=await Promise.all(manifest.icons.map(async icon=>{
        const image=new Image();image.src=new URL(icon.src,manifestUrl);await image.decode();
        return {src:icon.src,width:image.naturalWidth,height:image.naturalHeight,purpose:icon.purpose||'any'};
      }));
      const outputs=precache.filter(path=>/\\.(?:js|css|wasm)(?:$|\\?)/i.test(path));
      const workerFiles=precache.filter(path=>/search-worker-entry|twips_wasm_bg/i.test(path));
      return {
        basePath:new URL(${q(base)}).pathname,scopePath:scope.pathname,
        manifestStartPath:new URL(manifest.start_url,manifestUrl).pathname,
        manifestScopePath:new URL(manifest.scope,manifestUrl).pathname,
        active:!!registration.active,controller:!!navigator.serviceWorker.controller,
        cacheNames,cacheName,cacheIdValid:/^cube-algorithm-[a-f0-9]{16}$/.test(cacheName||''),oldCacheCleanup:swText.includes('key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME'),
        display:manifest.display,icons,precacheCount:precache.length,missing,
        outputCount:outputs.length,workerFiles,workerPolicy:{skipWaiting:/skipWaiting/.test(swText),clientsClaim:/clients\\.claim/.test(swText)},
        hash:location.hash,appLoaded:!!document.querySelector('#app')?.children.length
      };
    })()`);
    check("PWA サブパスscope・manifest・アイコンと生成物全件をprecache", pwaState.basePath === pwaState.scopePath
      && pwaState.basePath === pwaState.manifestStartPath && pwaState.basePath === pwaState.manifestScopePath
      && pwaState.active && pwaState.display === "standalone"
      && pwaState.icons.length >= 2 && pwaState.icons.every(icon=>icon.width === icon.height && [192,512].includes(icon.width))
      && pwaState.precacheCount > pwaState.outputCount && pwaState.missing.length === 0
      && pwaState.cacheNames.length === 1 && pwaState.cacheIdValid && pwaState.oldCacheCleanup
      && pwaState.workerFiles.some(path=>path.includes("search-worker-entry")) && pwaState.workerFiles.some(path=>path.includes("twips_wasm_bg"))
      && !pwaState.workerPolicy.skipWaiting && !pwaState.workerPolicy.clientsClaim && pwaState.appLoaded, pwaState);

    await navigate("#/play/tmp-a1?from=%2Fall");
    let onlineManualPlayer = null;
    const onlinePlayerDeadline = Date.now() + 30000;
    while (Date.now() < onlinePlayerDeadline) {
      onlineManualPlayer = await ev(`(()=>({state:document.querySelector('[data-role=cube-status]')?.dataset.state,players:document.querySelectorAll('twisty-player').length,mode:JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.find(item=>item.id==='tmp-a1').initial.mode}))()`);
      if (onlineManualPlayer.state === "ready" || onlineManualPlayer.state === "error") break;
      await sleep(100);
    }
    const onlinePlayerPattern = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const algorithm=data.algorithms.find(item=>item.id==='tmp-a1');return {mode:algorithm.initial.mode,colors:algorithm.initial.colors?.length,position:document.querySelector('[data-role=position]')?.textContent,status:document.querySelector('[data-role=cube-status]')?.dataset.state}})()`);
    check("PWA online subpath: 非完成manual状態をWorkerでsetupしPlayerがready", onlineManualPlayer.state === "ready" && onlineManualPlayer.players === 1 && onlineManualPlayer.mode === "manual"
      && onlinePlayerPattern.colors === 54 && onlinePlayerPattern.position === "現在位置: 0 / 7 手" && onlinePlayerPattern.status === "ready", { ...onlineManualPlayer, ...onlinePlayerPattern });

    await navigate("#/edit/tmp-a1?from=%2Fall");
    await click("[data-role=initial-link]");
    await ev(`document.querySelector('.initial-preview-stage').scrollIntoView({block:'center'});true`);
    const waitPwaPreview = async () => {
      const deadline = Date.now() + 30000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>({state:document.querySelector('[data-role=preview-status]')?.dataset.state,physical:document.querySelector('[data-role=count-status]')?.dataset.state,players:document.querySelectorAll('[data-role=preview] twisty-player').length}))()`);
        if (state.state === "ready" || state.state === "error") return state;
        await sleep(100);
      }
      return state;
    };
    const waitPwaManualPreview = async () => {
      const deadline = Date.now() + 30000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>({state:document.querySelector('[data-role=preview-status]')?.dataset.state,physical:document.querySelector('[data-role=count-status]')?.dataset.state,players:document.querySelectorAll('[data-role=preview] twisty-player').length}))()`);
        if (state.state === "ready" && state.physical === "ok") return state;
        await sleep(100);
      }
      return state;
    };
    const onlinePreviewStart = await waitPwaPreview();
    await click('input[data-role="mode"][value="manual"]');
    const onlineManualPreviewReady = await waitPwaManualPreview();
    const onlineManualPreview = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const initial=data.algorithms.find(item=>item.id==='tmp-a1').initial;return {state:document.querySelector('[data-role=preview-status]')?.dataset.state,physical:document.querySelector('[data-role=count-status]')?.dataset.state,colors:initial.colors?.length,players:document.querySelectorAll('[data-role=preview] twisty-player').length}})()`);
    check("PWA online subpath: manual配置previewも3Dへ反映", onlinePreviewStart.state === "ready" && onlineManualPreviewReady.state === "ready" && onlineManualPreview.state === "ready"
      && onlineManualPreview.physical === "ok" && onlineManualPreview.colors === 54 && onlineManualPreview.players === 1, { onlinePreviewStart, onlineManualPreview });
    await ev(`(()=>{const envelope=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)}));envelope.data.algorithms.find(item=>item.id==='tmp-a1').initial.mode='manual';localStorage.setItem(${q(SEED_STORAGE_KEY)},JSON.stringify(envelope));return true})()`);
    await click("[data-role=cancel]");
    await click("[data-role=discard]");

    await ev("location.hash='#/settings';true");
    await sleep(250);
    const storageBeforeOffline = await ev("JSON.stringify(JSON.parse(localStorage.getItem('cubeAlgorithm.data')).data)");
    await send("Network.enable");
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await send("Page.reload", { ignoreCache: true });
    await sleep(1200);
    const offlineState = await ev(`({title:document.title,hash:location.hash,appLoaded:!!document.querySelector('#app')?.children.length,
      controller:!!navigator.serviceWorker.controller,storage:localStorage.getItem('cubeAlgorithm.data')})`);
    const storageAfterOffline = await ev("JSON.stringify(JSON.parse(localStorage.getItem('cubeAlgorithm.data')).data)");
    const storageChanges = await ev(`(()=>{const before=JSON.parse(${q(storageBeforeOffline)});const after=JSON.parse(localStorage.getItem('cubeAlgorithm.data')).data;return {
      groups:before.groups.filter(item=>JSON.stringify(item)!==JSON.stringify(after.groups.find(next=>next.id===item.id))).map(item=>({id:item.id,before:item.name,after:after.groups.find(next=>next.id===item.id)?.name})),
      algorithms:before.algorithms.filter(item=>JSON.stringify(item)!==JSON.stringify(after.algorithms.find(next=>next.id===item.id))).map(item=>({id:item.id,before:item.name,after:after.algorithms.find(next=>next.id===item.id)?.name})),
      settingsChanged:JSON.stringify(before.settings)!==JSON.stringify(after.settings)
    }})()`);
    check("PWA オフライン再読込でhash画面と登録データを保持", offlineState.title.includes("Cube アルゴリズム")
      && offlineState.hash === "#/settings" && offlineState.appLoaded && offlineState.controller
      && storageAfterOffline === storageBeforeOffline, { hash: offlineState.hash, appLoaded: offlineState.appLoaded,
      controller: offlineState.controller, storageChanges });

    await ev(`(()=>{const envelope=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)}));envelope.data.algorithms.find(item=>item.id==='tmp-a1').initial.mode='auto';localStorage.setItem(${q(SEED_STORAGE_KEY)},JSON.stringify(envelope));return true})()`);
    await send("Page.reload", { ignoreCache: true });
    await sleep(1200);
    await navigate("#/edit/tmp-a1?from=%2Fall");
    await click("[data-role=initial-link]");
    await ev(`document.querySelector('.initial-preview-stage').scrollIntoView({block:'center'});true`);
    const offlinePreviewStart = await waitPwaPreview();
    await click('input[data-role="mode"][value="manual"]');
    const offlineManualPreviewReady = await waitPwaManualPreview();
    const offlineManualPreview = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const initial=data.algorithms.find(item=>item.id==='tmp-a1').initial;return {state:document.querySelector('[data-role=preview-status]')?.dataset.state,physical:document.querySelector('[data-role=count-status]')?.dataset.state,colors:initial.colors?.length,players:document.querySelectorAll('[data-role=preview] twisty-player').length}})()`);
    check("PWA offline subpath: cached Workerがmanual previewの合法非完成配置を処理", offlinePreviewStart.state === "ready" && offlineManualPreviewReady.state === "ready" && offlineManualPreview.state === "ready"
      && offlineManualPreview.physical === "ok" && offlineManualPreview.colors === 54 && offlineManualPreview.players === 1, { offlinePreviewStart, offlineManualPreview });
    await ev(`(()=>{const envelope=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)}));envelope.data.algorithms.find(item=>item.id==='tmp-a1').initial.mode='manual';localStorage.setItem(${q(SEED_STORAGE_KEY)},JSON.stringify(envelope));return true})()`);
    await click("[data-role=cancel]");
    await click("[data-role=discard]");
    await send("Page.reload", { ignoreCache: true });
    await sleep(1200);
    await ev("location.hash='#/play/tmp-a1?from=%2Fall';true");
    let playbackState = null;
    const playbackDeadline = Date.now() + 30000;
    while (Date.now() < playbackDeadline) {
      playbackState = await ev(`(()=>{const status=document.querySelector('[data-role=cube-status]');return {
        state:status?.dataset.state,players:document.querySelectorAll('twisty-player').length,
        resources:performance.getEntriesByType('resource').map(entry=>new URL(entry.name).pathname).filter(path=>/twisty|cube-state/i.test(path))
      }})()`);
      if (playbackState.state === "ready" || playbackState.state === "error") break;
      await sleep(100);
    }
    const offlinePlayerPattern = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const algorithm=data.algorithms.find(item=>item.id==='tmp-a1');return {mode:algorithm.initial.mode,colors:algorithm.initial.colors?.length,position:document.querySelector('[data-role=position]')?.textContent,status:document.querySelector('[data-role=cube-status]')?.dataset.state}})()`);
    check("PWA offline subpath: cached Workerでmanual Playerをreadyへ復旧", playbackState.state === "ready"
      && playbackState.players > 0 && playbackState.resources.some(path=>/twisty-dynamic-3d/i.test(path)) && offlinePlayerPattern.mode === "manual"
      && offlinePlayerPattern.colors === 54 && offlinePlayerPattern.status === "ready" && offlinePlayerPattern.position === "現在位置: 0 / 7 手", { playbackState, offlinePlayerPattern });
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    check("PWA ブラウザーのコンソール/ページ例外なし", pageErrors.length === 0, pageErrors);
  } else if (!step8Only && !step9Only && !thumbnailOnly && !thumbnailPerformanceOnly) {
  if (step45FailureOnly) {
    await navigate("#/all");
    await send("Network.enable");
    await send("Network.setBlockedURLs", { urls: ["*cubing_twisty*", "*cubing/twisty*", "*twisty*"] });
    await navigate("#/play/tmp-a1?from=%2Fall");
    const waitForCubeState = async (expected, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      let state = null;
      while (Date.now() < deadline) {
        state = await ev(`(()=>{const e=document.querySelector('[data-role=cube-status]');return e?{state:e.dataset.state,hidden:e.hidden,text:e.textContent,players:document.querySelectorAll('twisty-player').length}:null})()`);
        if (state?.state === expected) return state;
        await sleep(100);
      }
      return state;
    };
    const injectedFailure = await waitForCubeState("error", 15000);
    check("4-5 3D読み込み失敗時は失敗を表示(成功を装わない)", injectedFailure?.state === "error"
      && !injectedFailure.hidden && injectedFailure.text.includes("初期化できませんでした")
      && injectedFailure.text.includes("再読み込み") && injectedFailure.players === 0,
    { injectedFailure, stored: await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})?.length??null`), pageErrors });

    await send("Network.setBlockedURLs", { urls: [] });
    await navigate("#/all");
    await ev(`(()=>{window.__step45LoadStart=performance.now();location.hash='#/play/tmp-a1?from=%2Fall';return true})()`);
    let ready = null;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      ready = await ev(`(()=>{const e=document.querySelector('[data-role=cube-status]');return e?{state:e.dataset.state,hidden:e.hidden,players:document.querySelectorAll('twisty-player').length}:null})()`);
      if (ready?.state === "ready") break;
      await sleep(100);
    }
    const loadMs = await ev("performance.now()-window.__step45LoadStart");
    check("4-5 3D読み込み失敗後に遮断を解除すると正常表示へ復帰", ready?.state === "ready" && ready.hidden && ready.players === 1, { ...ready, initializationMs: Number(loadMs.toFixed(2)) });
    console.log(`STEP45_INIT_TIMING_MS ${Number(loadMs.toFixed(2))}`);

    const webglGuard = (await send("Page.addScriptToEvaluateOnNewDocument", { source: `(()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){if(type==='webgl2'||type==='webgl')return null;return original.call(this,type,...args)}})()` })).result.identifier;
    await navigate("#/play/tmp-a1?from=%2Fall");
    const webglFailure = await waitForCubeState("error", 15000);
    check("4-5 WebGLなしのTwistyPlayer初期化失敗を表示しplayerを残さない", webglFailure?.state === "error"
      && !webglFailure.hidden && webglFailure.text.includes("初期化できませんでした") && webglFailure.players === 0, webglFailure);

    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: webglGuard });
    await navigate("#/all");
    await ev(`(()=>{window.__step45LoadStart=performance.now();location.hash='#/play/tmp-a1?from=%2Fall';return true})()`);
    let afterWebglReady = null;
    const webglRecoveryDeadline = Date.now() + 25000;
    while (Date.now() < webglRecoveryDeadline) {
      afterWebglReady = await ev(`(()=>{const e=document.querySelector('[data-role=cube-status]');return e?{state:e.dataset.state,hidden:e.hidden,players:document.querySelectorAll('twisty-player').length}:null})()`);
      if (afterWebglReady?.state === "ready") break;
      await sleep(100);
    }
    check("4-5 WebGLエラー解消後の再入場で正常表示", afterWebglReady?.state === "ready" && afterWebglReady.hidden && afterWebglReady.players === 1, afterWebglReady);

    const commandApplyFailure = await ev(`(async()=>{const root=document.createElement('div');root.style.cssText='position:fixed;left:0;top:0;width:300px;height:300px';document.body.append(root);const {createPlaybackEngine}=await import('/src/core/playback.js');const engine=createPlaybackEngine(root);const initial=await engine.load('R U');Object.defineProperty(engine.player,'alg',{configurable:true,get(){return ''},set(){throw new Error('injected alg apply failure')}});let rejected=false;let message='';try{await engine.load('F')}catch(error){rejected=true;message=error.message}const commandUnchanged=engine.command==='R U';engine.dispose();const players=root.querySelectorAll('twisty-player').length;root.remove();return {initialOk:initial.ok,rejected,message,commandUnchanged,players,playerNull:engine.player===null}})()`);
    check("4-5 コマンド適用例外をEngineがrejectし成功扱い・player残留しない", commandApplyFailure.initialOk && commandApplyFailure.rejected
      && commandApplyFailure.message === "injected alg apply failure" && commandApplyFailure.commandUnchanged
      && commandApplyFailure.players === 0 && commandApplyFailure.playerNull, commandApplyFailure);

    await ev(`location.hash='#/all';true`);
    let departed = false;
    const leaveDeadline = Date.now() + 5000;
    while (Date.now() < leaveDeadline) {
      departed = await ev(`!document.querySelector('[data-role=cube-stage]')&&document.querySelectorAll('twisty-player').length===0`);
      if (departed) break;
      await sleep(50);
    }
    check("4-5 再生画面離脱時にcleanupがplayerを破棄", departed, { departed, players: await ev("document.querySelectorAll('twisty-player').length") });

    await ev(`(()=>{window.__step45LoadStart=performance.now();location.hash='#/play/tmp-a1?from=%2Fall';return true})()`);
    const reentered = await waitForCubeState("ready", 25000);
    check("4-5 cleanup後の再入場で3Dを再初期化", reentered?.state === "ready" && reentered.hidden && reentered.players === 1, reentered);
  }

  const symbols = ["R", "L", "F", "U", "D", "B", "r", "l", "f", "u", "d", "b", "M", "E", "S", "x", "y", "z"];
  const expectedSuffixes = ["z'", "z2'", "z2'\n", "z2'\nR", "z2'\nR2", "z2'\n"];
  const screens = [
    ["新規登録", "#/new?group=tmp-g1&from=%2Fall", "[data-role=command]"],
    ["編集", "#/edit/tmp-a1?from=%2Fall", "[data-role=command]"],
    ["初期状態コマンド", "#/new?group=tmp-g1&from=%2Fall", "[data-role=initial-command]"],
  ];
  if (!scrollOnly && !step67Isolated && !step45FailureOnly && !step7bOnly && !statusInvarianceOnly) for (const [name, hash, selector] of screens) {
    await navigate(hash);
    if (name === "初期状態コマンド") {
      await setField("[data-role=command]", "F2");
      await click("[data-role=initial-link]");
      await sleep(120);
      await click("input[data-role=mode][value=command]");
      await sleep(120);
    }
    await setField(selector, "");
    const initialInputMode = await ev(`document.querySelector(${q(selector)}).getAttribute('inputmode')`);
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));e.focus();return true})()`);
    const directTapInput = await ev(`(()=>{const e=document.querySelector(${q(selector)});return {active:document.activeElement===e,inputmode:e.getAttribute('inputmode')}})()`);
    await ev(`document.activeElement.blur()`);
    await ev(`(()=>{const b=document.querySelector('[data-key="R"]');b.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));b.click();return true})()`);
    const dedicatedKeyInput = await ev(`(()=>{const e=document.querySelector(${q(selector)});return {value:e.value,active:document.activeElement===e,inputmode:e.getAttribute('inputmode')}})()`);
    check(`Android入力: ${name}は直接タップで通常入力、専用キーはキーボードを表示しない`, initialInputMode === "none" && directTapInput.active && directTapInput.inputmode === null && dedicatedKeyInput.value === "R" && !dedicatedKeyInput.active && dedicatedKeyInput.inputmode === "none", { initialInputMode, directTapInput, dedicatedKeyInput });
    if (inputModeOnly) continue;
    await setField(selector, "R");
    await press("prime");
    await press("2");
    const primeThenTwo = await ev(`document.querySelector(${q(selector)}).value`);
    await setField(selector, "R");
    await press("2");
    await press("prime");
    const twoThenPrime = await ev(`document.querySelector(${q(selector)}).value`);
    check(`6-5 ${name}: 専用修飾キーの2順序を受理して2'に統一`, primeThenTwo === "R2'" && twoThenPrime === "R2'", { primeThenTwo, twoThenPrime });
    await setField(selector, "");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});document.querySelector('[data-role=keyboard]').scrollIntoView({block:'center'});return true})()`);
    await sleep(200);
    let expected = "";
    for (const symbol of symbols) {
      await press(symbol);
      expected += `${expected ? " " : ""}${symbol}`;
    }
    const actual = [];
    for (const key of ["prime", "2", "newline", "R", "2", "delete"]) {
      await press(key);
      actual.push((await ev(`document.querySelector(${q(selector)}).value`)).slice(expected.length - 1));
    }
    const beforeDelete = await ev(`(()=>{const e=document.querySelector(${q(selector)});const p=e.value.indexOf('\\n');e.setSelectionRange(p,p);return {value:e.value,selectionStart:e.selectionStart,selectionEnd:e.selectionEnd,active:document.activeElement===e,newlineIndex:p}})()`);
    await press("delete");
    const afterDelete = await ev(`(()=>{const e=document.querySelector(${q(selector)});return {value:e.value,selectionStart:e.selectionStart,selectionEnd:e.selectionEnd,active:document.activeElement===e}})()`);
    const expectedFinalValue = `${expected.slice(0, -2)}\n`;
    check(`6-3 ${name}: 補助キーは選択範囲・caret対象で修飾と削除`, JSON.stringify(actual) === JSON.stringify(expectedSuffixes) && afterDelete.value === expectedFinalValue, { steps: actual, expectedSteps: expectedSuffixes, beforeDelete, afterDelete, expectedFinalValue });
    check(`6-5 ${name}: 専用記号・修飾・改行・削除後の判定を更新`, await ev(`document.querySelector('[data-role=check]').dataset.state`) === "ok");

    await setField(selector, "R  U");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await press("F");
    const spacedValue = await ev(`document.querySelector(${q(selector)}).value`);
    const spacedCaret = await ev(`document.querySelector(${q(selector)}).selectionStart`);
    await setField(selector, "R2 U");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(1,2);return true})()`);
    await press("M");
    const selectedSymbol = await ev(`document.querySelector(${q(selector)}).value`);
    const symbolCheckState = await ev(`document.querySelector('[data-role=check]').dataset.state`);
    check(`6-4 ${name}: 自動空白挿入は既存複数空白を保ち、部分token選択を置換`, spacedValue === "R F  U" && spacedCaret === 3 && selectedSymbol === "M U" && symbolCheckState === "ok", { spacedValue, spacedCaret, selectedSymbol, symbolCheckState });

    await setField(selector, "R' U2");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await press("newline");
    const tokenNewline = { value: await ev(`document.querySelector(${q(selector)}).value`), caret: await ev(`document.querySelector(${q(selector)}).selectionStart`) };
    await setField(selector, "R2 U");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(1,2);return true})()`);
    await press("newline");
    const selectedNewline = { value: await ev(`document.querySelector(${q(selector)}).value`), caret: await ev(`document.querySelector(${q(selector)}).selectionStart`) };
    await setField(selector, "R\nU");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await press("newline");
    const adjacentNewline = { value: await ev(`document.querySelector(${q(selector)}).value`), caret: await ev(`document.querySelector(${q(selector)}).selectionStart`) };
    check(`6-4 ${name}: 改行キーはtoken内部・部分選択・既存改行隣接を共通処理`, JSON.stringify(tokenNewline) === JSON.stringify({ value: "R'\n U2", caret: 3 })
      && JSON.stringify(selectedNewline) === JSON.stringify({ value: "\n U", caret: 1 })
      && JSON.stringify(adjacentNewline) === JSON.stringify({ value: "R\nU", caret: 1 }), { tokenNewline, selectedNewline, adjacentNewline });

    await setField(selector, "R\nU\nF");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(2,2);return true})()`);
    await press("M");
    const multilineInsert = await ev(`document.querySelector(${q(selector)}).value`);
    await setField(selector, "R U\nF2");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(5,5);return true})()`);
    await press("prime");
    const modifiedAfterBreak = await ev(`document.querySelector(${q(selector)}).value`);
    await press("delete");
    const deletedAfterBreak = await ev(`document.querySelector(${q(selector)}).value`);
    check(`6-4 ${name}: 複数行途中への記号挿入と改行後の修飾・削除`, multilineInsert === "R\nM U\nF" && modifiedAfterBreak === "R U\nF2'" && deletedAfterBreak === "R U\n", { multilineInsert, modifiedAfterBreak, deletedAfterBreak });

    const rawInput = "R  U\u3000R\u2019\tF\nB";
    await setField(selector, rawInput);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", text: "z" });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z" });
    const rawAfterNormalInput = await ev(`document.querySelector(${q(selector)}).value`);
    check(`6-4 ${name}: 通常キーボード入力で既存空白・改行・曲線記号を整形しない`, rawAfterNormalInput === `${rawInput}z`, JSON.stringify(rawAfterNormalInput));

    await setField(selector, "");
    check(`6-5 ${name}: 空欄を未入力状態として表示`, await ev(`document.querySelector('[data-role=check]').dataset.state`) === "empty");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(0,0);return true})()`);
    await send("Input.insertText", { text: "R U" });
    const normalCheck = await ev(`({state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check(`6-5 ${name}: 通常入力で正常判定を即時更新`, normalCheck.state === "ok" && normalCheck.text.includes("問題なし"), normalCheck);
    const beforeCursorMove = await ev(`({value:document.querySelector(${q(selector)}).value,state:document.querySelector('[data-role=check]').dataset.state})`);
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.setSelectionRange(1,1);return true})()`);
    const afterCursorMove = await ev(`({value:document.querySelector(${q(selector)}).value,state:document.querySelector('[data-role=check]').dataset.state})`);
    check(`6-5 ${name}: caret移動だけでは入力値・判定状態を変更しない`, JSON.stringify(afterCursorMove) === JSON.stringify(beforeCursorMove), afterCursorMove);

    await setField(selector, "R U Q");
    const invalidCheck = await ev(`({state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check(`6-5 ${name}: 不正入力の原因と1始まり位置を表示`, invalidCheck.state === "error" && invalidCheck.text.includes("1行5文字目「Q」"), invalidCheck);
    check(`6-5 ${name}: エラー表示で画面幅を超えない`, await ev("document.documentElement.scrollWidth<=document.documentElement.clientWidth"));

    await setField(selector, "R ");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(e.value.length,e.value.length);e.setRangeText('X',e.selectionStart,e.selectionEnd,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:'X'}));return true})()`);
    const pasteCheck = await ev(`({state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check(`6-5 ${name}: 貼り付けinputでエラー判定を即時更新`, pasteCheck.state === "error" && pasteCheck.text.includes("「X」"), pasteCheck);

    await setField(selector, "R Q");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(2,3);return true})()`);
    await press("delete");
    const deleteCheck = await ev(`({value:document.querySelector(${q(selector)}).value,state:document.querySelector('[data-role=check]').dataset.state})`);
    check(`6-5 ${name}: 専用削除キーで異常から正常へ追加操作なしで戻る`, deleteCheck.value === "R " && deleteCheck.state === "ok", deleteCheck);

    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));e.value='R Q';e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:'Q',isComposing:true}));e.value='R U';e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'U'}));return true})()`);
    const imeCheck = await ev(`({value:document.querySelector(${q(selector)}).value,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check(`6-5 ${name}: IME確定イベントだけで最新の正常判定へ更新`, imeCheck.value === "R U" && imeCheck.state === "ok" && imeCheck.text.includes("問題なし"), imeCheck);

    if (name === "初期状態コマンド") {
      await setField(selector, "R Q");
      await click('input[data-role=mode][value="auto"]');
      const unusedMode = await ev(`({applyDisabled:document.querySelector('[data-role=apply]').disabled,checkState:document.querySelector('[data-role=check]').dataset.state})`);
      check("6-5 初期状態: 非選択の不正コマンドは自動生成モードの反映を妨げない", !unusedMode.applyDisabled && unusedMode.checkState === "error", unusedMode);
      await click('input[data-role=mode][value="command"]');
      check("6-5 初期状態: 不正なコマンド指定では反映を拒否", await ev(`document.querySelector('[data-role=apply]').disabled`));
    } else {
      await setField(selector, "R Q");
      const hashBeforeSave = await ev("location.hash");
      await click("[data-role=save]");
      const saveBlocked = await ev(`({hash:location.hash,value:document.querySelector(${q(selector)}).value,state:document.querySelector('[data-role=check]').dataset.state,errorHidden:document.querySelector('[data-role=error-command]').hidden})`);
      check(`6-5 ${name}: 保存時も不正コマンドを拒否し下書き・エラー表示を保持`, saveBlocked.hash === hashBeforeSave && saveBlocked.value === "R Q" && saveBlocked.state === "error" && !saveBlocked.errorHidden, saveBlocked);
    }

    await setField(selector, "R U");
    const ordinary = await ev(`({value:document.querySelector(${q(selector)}).value,text:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state})`);
    await setField(selector, "R");
    await click('[data-key="prime"]');
    const prime = await ev(`document.querySelector('[data-role=check]').textContent`);
    await click('[data-key="2"]');
    const halfTurn = await ev(`document.querySelector('[data-role=check]').textContent`);
    await setField(selector, "R U");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(1,1);return true})()`);
    await click('[data-key="F"]');
    const inserted = await ev(`({value:document.querySelector(${q(selector)}).value,text:document.querySelector('[data-role=check]').textContent})`);
    await setField(selector, "R2 U");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(0,2);return true})()`);
    await click('[data-key="M"]');
    const replaced = await ev(`({value:document.querySelector(${q(selector)}).value,text:document.querySelector('[data-role=check]').textContent})`);
    await setField(selector, "R U");
    await click('[data-key="newline"]');
    const newlineCount = await ev(`document.querySelector('[data-role=check]').textContent`);
    await setField(selector, "R U");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setSelectionRange(2,3);return true})()`);
    await click('[data-key="delete"]');
    const deleted = await ev(`({value:document.querySelector(${q(selector)}).value,text:document.querySelector('[data-role=check]').textContent})`);
    await setField(selector, "");
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.focus({preventScroll:true});e.setRangeText('R U',0,0,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:'R U'}));return true})()`);
    const pasted = await ev(`({value:document.querySelector(${q(selector)}).value,text:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state})`);
    await setField(selector, "");
    const empty = await ev(`({text:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state})`);
    await ev(`(()=>{const e=document.querySelector(${q(selector)});e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));e.value='R Q';e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:'Q',isComposing:true}));e.value='R U F2';e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'F2'}));return true})()`);
    const ime = await ev(`({text:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state})`);
    await setField(selector, "R U Q");
    const invalid = await ev(`({text:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state})`);
    const results = { ordinary, modifierCounts: [prime, halfTurn], inserted, replaced, newlineCount, deleted, pasted, empty, ime, invalid };
    check(`6-6 ${name}: 入力操作の手数・判定が同期`, ordinary.value === "R U" && ordinary.text.includes("手数 2手") && ordinary.state === "ok"
      && prime.includes("手数 1手") && halfTurn.includes("手数 1手")
      && inserted.value === "R F U" && inserted.text.includes("手数 3手")
      && replaced.value === "M U" && replaced.text.includes("手数 2手")
      && newlineCount.includes("手数 2手")
      && deleted.value.trim() === "R" && deleted.text.includes("手数 1手")
      && pasted.value === "R U" && pasted.text.includes("手数 2手") && pasted.state === "ok"
      && empty.text.includes("手数 0手") && empty.state === "empty"
      && ime.text.includes("手数 3手") && ime.state === "ok"
      && invalid.text.includes("手数 2手") && invalid.state === "error", results);
    if (name === "初期状態コマンド") {
      const parentCommand = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.getFormSession('new')?.draft.command)`);
      check("6-6 初期状態コマンドの手数は親手順の下書きと独立", parentCommand === "F2"
        && (await ev(`document.querySelector('[data-role=check]').textContent`)).includes("手数 2手"), { parentCommand, initialCommand: await ev(`document.querySelector(${q(selector)}).value`) });
    }
  }

  if (statusInvarianceOnly) {
    await navigate("#/play/tmp-a1?from=%2Fall");
    let ready = false;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      ready = await ev(`document.querySelector('[data-role=cube-status]')?.dataset.state==='ready'`);
      if (ready) break;
      await sleep(50);
    }
    const state = ready ? await ev(`(async()=>{
      const p=document.querySelector('twisty-player');const model=p.experimentalModel;
      const readFaces=async()=>{const obj=await p.experimentalCurrentThreeJSPuzzleObject();const faces={U:new Map(),D:new Map(),F:new Map(),B:new Map(),R:new Map(),L:new Map()};obj.updateMatrixWorld(true);obj.traverse(node=>{if(!node.isMesh||!node.material)return;const ms=Array.isArray(node.material)?node.material:[node.material];const m=ms.find(item=>item&&item.color);if(!m)return;const hex='#'+m.color.getHexString();if(hex==='#000000')return;const e=node.matrixWorld?.elements;if(!e)return;const x=e[12]||0,y=e[13]||0,z=e[14]||0,mx=Math.max(Math.abs(x),Math.abs(y),Math.abs(z));if(mx<0.45)return;const near=v=>Math.abs(Math.abs(v)-mx)<0.0001;let face=null;if(near(y))face=y>0?'U':'D';else if(near(z))face=z>0?'F':'B';else if(near(x))face=x>0?'R':'L';if(face)faces[face].set(hex,(faces[face].get(hex)||0)+1)});const out={};for(const [face,colors] of Object.entries(faces)){let best=null;for(const [hex,count] of colors){if(!best||count>best.count)best={hex,count}}out[face]=best?best.hex:null}return out};
      const beforeFaces=await readFaces();const beforePattern=await model.currentPattern.get();const beforeTime=(await model.detailedTimelineInfo.get()).timestamp;const beforePosition=document.querySelector('[data-role=position]').textContent;const beforePlayers=document.querySelectorAll('twisty-player').length;const sequence=[];
      for(let i=0;i<3;i++){document.querySelector('[data-role=status]').click();sequence.push(document.querySelector('[data-role=status]').textContent)}document.querySelector('[data-role=status]').click();
      const afterFaces=await readFaces();const afterPattern=await model.currentPattern.get();const afterTime=(await model.detailedTimelineInfo.get()).timestamp;
      return {sequence,patternUnchanged:beforePattern.isIdentical(afterPattern),beforeTime,afterTime,beforePosition,afterPosition:document.querySelector('[data-role=position]').textContent,beforePlayers,afterPlayers:document.querySelectorAll('twisty-player').length,beforeFaces,afterFaces,status:document.querySelector('[data-role=status]').textContent}
    })()`)
      : { ready: false };
    check("4-5 status invariance: 習得状況を変更しても3D pattern・位置・player数は不変", ready
      && state.sequence.join(",") === "未習,練習中,習得済" && state.patternUnchanged
      && Math.abs(state.afterTime - state.beforeTime) <= 0.5 && state.afterPosition === state.beforePosition
      && state.afterPlayers === state.beforePlayers && state.afterPlayers === 1
      && JSON.stringify(state.beforeFaces) === JSON.stringify(state.afterFaces), state);
  }

  if (step66Only) {
    await navigate("#/edit/tmp-a1?from=%2Fall");
    const source = "\tR  U\u3000R\u2019\r\nRUR' Q \n ";
    await setField("[data-role=command]", source);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setSelectionRange(2,7,'backward');return true})()`);
    await ev(`window.__storageBeforeCopy=localStorage.getItem(${q(SEED_STORAGE_KEY)});true`);
    const formModuleUrlExpression = `performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))`;
    const draftBeforeCopy = await ev(`import(${formModuleUrlExpression}).then(m=>m.getFormSession('tmp-a1')?.draft.command)`);
    const beforeCopy = await ev(`({value:document.querySelector('[data-role=command]').value,start:document.querySelector('[data-role=command]').selectionStart,end:document.querySelector('[data-role=command]').selectionEnd,direction:document.querySelector('[data-role=command]').selectionDirection,status:document.querySelector('[data-role=status]').textContent,check:document.querySelector('[data-role=check]').textContent})`);
    await ev(`window.__clipboardText=null;Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__clipboardText=text}},configurable:true});Object.defineProperty(window,'isSecureContext',{value:true,configurable:true});true`);
    await click("[data-role=copy]");
    await sleep(80);
    const apiCopy = await ev(`({copied:window.__clipboardText,value:document.querySelector('[data-role=command]').value,start:document.querySelector('[data-role=command]').selectionStart,end:document.querySelector('[data-role=command]').selectionEnd,direction:document.querySelector('[data-role=command]').selectionDirection,focused:document.activeElement===document.querySelector('[data-role=command]'),storageUnchanged:localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__storageBeforeCopy,status:document.querySelector('[data-role=status]').textContent,check:document.querySelector('[data-role=check]').textContent,message:document.querySelector('[data-role=copy-result]').textContent})`);
    const draftAfterCopy = await ev(`import(${formModuleUrlExpression}).then(m=>m.getFormSession('tmp-a1')?.draft.command)`);
    check("6-6 コピーAPI: 入力原文・未保存状態・選択範囲を維持", apiCopy.copied === beforeCopy.value && apiCopy.value === beforeCopy.value
      && apiCopy.start === beforeCopy.start && apiCopy.end === beforeCopy.end && apiCopy.direction === beforeCopy.direction
      && draftBeforeCopy === beforeCopy.value && draftAfterCopy === draftBeforeCopy && apiCopy.storageUnchanged
      && apiCopy.status === beforeCopy.status && apiCopy.check === beforeCopy.check
      && apiCopy.message === "コピーしました。", { beforeCopy, draftBeforeCopy, draftAfterCopy, apiCopy });

    await ev(`Object.defineProperty(window,'isSecureContext',{value:false,configurable:true});Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});window.__fallbackText=null;document.execCommand=command=>{window.__fallbackText=[...document.querySelectorAll('textarea')].at(-1)?.value??null;return command==='copy'};true`);
    await click("[data-role=copy]");
    await sleep(80);
    const fallbackCopy = await ev(`({copied:window.__fallbackText,value:document.querySelector('[data-role=command]').value,start:document.querySelector('[data-role=command]').selectionStart,end:document.querySelector('[data-role=command]').selectionEnd,direction:document.querySelector('[data-role=command]').selectionDirection,focused:document.activeElement===document.querySelector('[data-role=command]'),message:document.querySelector('[data-role=copy-result]').textContent,state:document.querySelector('[data-role=copy-result]').dataset.state})`);
    check("6-6 HTTP相当のフォールバック成功: textarea標準改行を除き原文と選択を維持", fallbackCopy.copied === beforeCopy.value
      && fallbackCopy.value === beforeCopy.value && fallbackCopy.start === beforeCopy.start && fallbackCopy.end === beforeCopy.end
      && fallbackCopy.direction === beforeCopy.direction && fallbackCopy.focused && fallbackCopy.message === "コピーしました。"
      && fallbackCopy.state === "ok", fallbackCopy);

    await ev(`Object.defineProperty(window,'isSecureContext',{value:true,configurable:true});Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('denied')}},configurable:true});window.__fallbackText=null;document.execCommand=command=>{window.__fallbackText=[...document.querySelectorAll('textarea')].at(-1)?.value??null;return command==='copy'};true`);
    await click("[data-role=copy]");
    await sleep(80);
    const deniedFallback = await ev(`({copied:window.__fallbackText,message:document.querySelector('[data-role=copy-result]').textContent,state:document.querySelector('[data-role=copy-result]').dataset.state})`);
    check("6-6 Clipboard API拒否後のフォールバック成功を成功表示", deniedFallback.copied === beforeCopy.value
      && deniedFallback.message === "コピーしました。" && deniedFallback.state === "ok", deniedFallback);

    await ev(`Object.defineProperty(window,'isSecureContext',{value:false,configurable:true});Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});document.execCommand=()=>false;true`);
    await click("[data-role=copy]");
    await sleep(80);
    const failedFallback = await ev(`({message:document.querySelector('[data-role=copy-result]').textContent,state:document.querySelector('[data-role=copy-result]').dataset.state})`);
    check("6-6 Clipboard APIなし・フォールバック失敗を失敗表示", failedFallback.state === "ng" && failedFallback.message.includes("コピーに失敗"), failedFallback);
  }

  if (step67Only) {
    await navigate("#/edit/tmp-a1?from=%2Fall");
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setSelectionRange(2,7,'backward');window.__step67CleanCopy={value:e.value,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection};window.__step67CleanStorage=localStorage.getItem(${q(SEED_STORAGE_KEY)});window.__step67CleanClipboard=null;Object.defineProperty(window,'isSecureContext',{value:true,configurable:true});Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__step67CleanClipboard=text}},configurable:true});return true})()`);
    await click("[data-role=copy]");
    await sleep(60);
    const cleanCopy = await ev(`({before:window.__step67CleanCopy,copied:window.__step67CleanClipboard,value:document.querySelector('[data-role=command]').value,start:document.querySelector('[data-role=command]').selectionStart,end:document.querySelector('[data-role=command]').selectionEnd,direction:document.querySelector('[data-role=command]').selectionDirection,dirty:null,storageUnchanged:localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__step67CleanStorage,message:document.querySelector('[data-role=copy-result]').textContent})`);
    cleanCopy.dirty = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.isFormDirty())`);
    check("6-7 clean編集画面でコピーのみ: dirtyにせず原文・選択・保存を維持", cleanCopy.copied === cleanCopy.before.value && cleanCopy.value === cleanCopy.before.value
      && cleanCopy.start === cleanCopy.before.start && cleanCopy.end === cleanCopy.before.end && cleanCopy.direction === cleanCopy.before.direction
      && !cleanCopy.dirty && cleanCopy.storageUnchanged && cleanCopy.message === "コピーしました。",
    { copiedMatches: cleanCopy.copied === cleanCopy.before.value, selectionRestored: cleanCopy.start === cleanCopy.before.start && cleanCopy.end === cleanCopy.before.end && cleanCopy.direction === cleanCopy.before.direction, dirty: cleanCopy.dirty, storageUnchanged: cleanCopy.storageUnchanged, message: cleanCopy.message });

    await navigate("#/edit/tmp-a11?from=%2Fall");
    const longResults = [];
    for (const moves of [100, 500, 1000]) {
      const command = Array.from({ length: moves / 4 }, () => "RUR'U'").join("\n");
      const result = await ev(`(()=>{const e=document.querySelector('[data-role=command]');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;const start=performance.now();setter.call(e,${q(command)});e.setSelectionRange(e.value.length,e.value.length);e.dispatchEvent(new Event('input',{bubbles:true}));return {value:e.value,count:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state,elapsedMs:performance.now()-start}})()`);
      longResults.push({ moves, ...result });
      check(`6-7 長文 ${moves}手: 原文・手数・入力判定が一致`, result.value === command && result.count.includes(`手数 ${moves}手`) && result.state === "ok", { elapsedMs: Number(result.elapsedMs.toFixed(3)), state: result.state, text: result.count });
    }
    await click("[data-role=save]");
    await sleep(180);
    const longStoredBeforeReload = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const item=data.algorithms.find(a=>a.id==='tmp-a11');const row=document.querySelector('.algo-row[data-id="tmp-a11"]');return {saved:item?.command,shown:row?.querySelector('[data-role=algo-command]')?.textContent,count:row?.querySelector('[data-role=algo-moves]')?.textContent}})()`);
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seedScriptId });
    seedScriptId = null;
    await send("Page.reload");
    await sleep(700);
    await click('.algo-row[data-id="tmp-a11"] [data-role=edit]');
    await sleep(180);
    const longAfterReload = await ev(`({value:document.querySelector('[data-role=command]')?.value,count:document.querySelector('[data-role=check]')?.textContent,state:document.querySelector('[data-role=check]')?.dataset.state})`);
    const longExpected = Array.from({ length: 250 }, () => "RUR'U'").join("\n");
    check("6-7 1000手: 保存・一覧詳細・再読み込み・再編集で原文と手数を維持", longStoredBeforeReload.saved === longExpected
      && longStoredBeforeReload.shown === longExpected && longStoredBeforeReload.count === "1000手"
      && longAfterReload.value === longExpected && longAfterReload.count.includes("手数 1000手") && longAfterReload.state === "ok",
    { saved: longStoredBeforeReload.saved?.length, listCount: longStoredBeforeReload.count, reloaded: longAfterReload.value?.length, reloadedCount: longAfterReload.count, timings: longResults.map(({ moves, elapsedMs }) => ({ moves, elapsedMs: Number(elapsedMs.toFixed(3)) })) });
    seedScriptId = (await send("Page.addScriptToEvaluateOnNewDocument", { source: seedSource })).result.identifier;

    await navigate("#/new?group=tmp-g1&from=%2Fall");
    await ev(`window.__step67StorageBefore=localStorage.getItem(${q(SEED_STORAGE_KEY)});(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setSelectionRange(0,0);e.dispatchEvent(new Event('select',{bubbles:true}));return true})()`);
    const cleanDraft = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.isFormDirty())`);
    check("6-7 caret移動のみ: 空の新規下書き・保存データを変更扱いにしない", !cleanDraft && await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__step67StorageBefore`));
    await setInput("[data-role=name]", "STEP 6-7総合入力");
    await setField("[data-role=command]", "R U F");
    check("6-7 総合入力の初期状態: 新規下書きは3手・保存済みデータは未変更", await ev(`document.querySelector('[data-role=check]').textContent.includes('手数 3手')`)
      && await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.isFormDirty())`)
      && await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__step67StorageBefore`));
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setSelectionRange(2,2);return true})()`);
    await press("M");
    let commandState = await ev(`({value:document.querySelector('[data-role=command]').value,start:document.querySelector('[data-role=command]').selectionStart,end:document.querySelector('[data-role=command]').selectionEnd,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 専用キーの途中挿入後: caret・原文・4手判定を確認", commandState.value === "R M U F" && commandState.start === commandState.end && commandState.text.includes("手数 4手") && commandState.state === "ok", commandState);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setSelectionRange(2,3);e.setRangeText('L',2,3,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'L'}));return true})()`);
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 通常入力で選択範囲を置換: 周囲の空白・4手判定を維持", commandState.value === "R L U F" && commandState.text.includes("手数 4手") && commandState.state === "ok", commandState);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');const p=e.value.indexOf('L')+1;e.focus({preventScroll:true});e.setSelectionRange(p,p);return true})()`);
    await press("prime");
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,caret:document.querySelector('[data-role=command]').selectionStart})`);
    check("6-7 修飾変更1: 対象の1手だけ逆回転にしcaretを確認", commandState.value === "R L' U F" && commandState.caret === 4, commandState);
    await press("2");
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 修飾変更2: 逆回転を負の180度へ切り替え手数を維持", commandState.value === "R L2' U F" && commandState.text.includes("手数 4手"), commandState);
    await press("delete");
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 1手削除後: 隣接区切りだけを整理し3手へ戻る", commandState.value === "R U F" && commandState.text.includes("手数 3手"), commandState);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.setRangeText('Q',4,5,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'Q'}));return true})()`);
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 不正入力: 判定と1始まりエラー位置を途中状態で表示", commandState.value === "R U Q" && commandState.state === "error" && commandState.text.includes("1行5文字目「Q」"), commandState);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.setRangeText('F',4,5,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'F'}));return true})()`);
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 不正箇所の修正: 入力原文を保ち正常・3手へ復帰", commandState.value === "R U F" && commandState.state === "ok" && commandState.text.includes("手数 3手"), commandState);

    const raw = "\tRUR'U'  R  U\u3000R\u2019\tF\nB  ";
    await setField("[data-role=command]", raw);
    commandState = await ev(`({value:document.querySelector('[data-role=command]').value,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 混在原文: 空白なし/複数空白/全角空白/tab/改行/曲線記号/前後空白を保持", commandState.value === raw && commandState.state === "ok" && commandState.text.includes("手数 9手"), commandState);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setRangeText(' R',e.selectionStart,e.selectionEnd,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:' R'}));return true})()`);
    const afterNormal = await ev(`document.querySelector('[data-role=command]').value`);
    check("6-7 通常キーボード入力: 既存空白・tab・改行・記号を整形せず末尾へ追加", afterNormal === `${raw} R`, JSON.stringify(afterNormal));
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.setRangeText(' U',e.selectionStart,e.selectionEnd,'end');e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:' U'}));return true})()`);
    const afterPaste = await ev(`({value:document.querySelector('[data-role=command]').value,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 貼り付け後: 原文の空白を維持して11手と判定", afterPaste.value === `${raw} R U` && afterPaste.text.includes("手数 11手"), afterPaste);
    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));e.value=${q(`${raw} R U F2`)};e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',data:'F2',isComposing:true}));e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'F2'}));return true})()`);
    const afterIme = await ev(`({value:document.querySelector('[data-role=command]').value,state:document.querySelector('[data-role=check]').dataset.state,text:document.querySelector('[data-role=check]').textContent})`);
    check("6-7 IME確定後: 最新原文・正常判定・12手を同期", afterIme.value === `${raw} R U F2` && afterIme.state === "ok" && afterIme.text.includes("手数 12手"), afterIme);

    await ev(`(()=>{const e=document.querySelector('[data-role=command]');e.focus({preventScroll:true});e.setSelectionRange(2,8,'backward');window.__step67StorageBefore=localStorage.getItem(${q(SEED_STORAGE_KEY)});window.__step67Before={value:e.value,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection};window.__step67Copied=null;Object.defineProperty(window,'isSecureContext',{value:true,configurable:true});Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__step67Copied=text}},configurable:true});return true})()`);
    const copyBefore = await ev(`window.__step67Before`);
    const draftBeforeCopy = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.getFormSession('new')?.draft.command)`);
    await click("[data-role=copy]");
    await sleep(60);
    const copyAfter = await ev(`({copied:window.__step67Copied,value:document.querySelector('[data-role=command]').value,start:document.querySelector('[data-role=command]').selectionStart,end:document.querySelector('[data-role=command]').selectionEnd,direction:document.querySelector('[data-role=command]').selectionDirection,focused:document.activeElement===document.querySelector('[data-role=command]'),storageUnchanged:localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__step67StorageBefore,message:document.querySelector('[data-role=copy-result]').textContent})`);
    const draftAfterCopy = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.getFormSession('new')?.draft.command)`);
    check("6-7 コピー中間状態: textarea原文・選択方向・focus・下書き・保存データを不変", copyAfter.copied === copyBefore.value && copyAfter.value === copyBefore.value
      && copyAfter.start === copyBefore.start && copyAfter.end === copyBefore.end && copyAfter.direction === copyBefore.direction && copyAfter.focused
      && copyAfter.storageUnchanged && draftBeforeCopy === copyBefore.value && draftAfterCopy === draftBeforeCopy && copyAfter.message === "コピーしました。",
    { before: copyBefore, after: copyAfter, draftUnchanged: draftBeforeCopy === draftAfterCopy });

    await click("[data-role=initial-link]");
    await sleep(120);
    const initialRaw = "R  U\u3000F\tB\nL\u2019";
    await click('input[data-role=mode][value="command"]');
    await setField("[data-role=initial-command]", initialRaw);
    const initialState = await ev(`({value:document.querySelector('[data-role=initial-command]').value,text:document.querySelector('[data-role=check]').textContent,state:document.querySelector('[data-role=check]').dataset.state,parent:document.querySelector('[data-role=target-name]').textContent})`);
    const parentDraft = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.getFormSession('new')?.draft.command)`);
    check("6-7 初期状態画面: 別原文5手を表示し親手順12手の下書きを独立保持", initialState.value === initialRaw && initialState.text.includes("手数 5手") && initialState.state === "ok"
      && initialState.parent.includes("STEP 6-7総合入力") && parentDraft === afterIme.value, { initialState, parentDraftUnchanged: parentDraft === afterIme.value });
    await click("[data-role=cancel]");
    const leavePrompt = await ev(`document.querySelector('[data-role=leave-confirm]').hidden===false`);
    await click("[data-role=keep-editing]");
    const keptInitial = await ev(`document.querySelector('[data-role=initial-command]').value`);
    await click("[data-role=cancel]");
    await click("[data-role=discard]");
    await sleep(140);
    const afterDiscardInitial = await ev(`({hash:location.hash,parent:document.querySelector('[data-role=command]').value,mode:document.querySelector('[data-role=initial-mode]').textContent,stored:localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__step67StorageBefore})`);
    check("6-7 初期状態のキャンセル/保持/破棄: 親下書きを維持し未保存初期値は反映・保存しない", leavePrompt && keptInitial === initialRaw
      && afterDiscardInitial.hash.startsWith("#/new") && afterDiscardInitial.parent === afterIme.value && afterDiscardInitial.mode === "自動生成" && afterDiscardInitial.stored,
    { leavePrompt, keptInitial, afterDiscardInitial });

    await click("[data-role=initial-link]");
    await sleep(120);
    await click('input[data-role=mode][value="command"]');
    await setField("[data-role=initial-command]", initialRaw);
    await click("[data-role=apply]");
    await sleep(140);
    const appliedInitial = await ev(`({parent:document.querySelector('[data-role=command]').value,mode:document.querySelector('[data-role=initial-mode]').textContent,draft:localStorage.getItem(${q(SEED_STORAGE_KEY)})===window.__step67StorageBefore})`);
    const appliedDraft = await ev(`import(performance.getEntriesByType('resource').map(e=>e.name).find(n=>n.includes('/src/ui/screens/algorithm-form.js'))).then(m=>m.getFormSession('new')?.draft.initial)`);
    check("6-7 初期状態の反映: 親command原文とinitial原文を分離して下書きに反映", appliedInitial.parent === afterIme.value
      && appliedInitial.mode === "コマンド指定" && appliedInitial.draft && appliedDraft?.command === initialRaw && appliedDraft?.mode === "command",
    { appliedInitial, appliedDraft });

    await setField("[data-role=command]", "R Q");
    const rawBeforeInvalidSave = await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})`);
    await click("[data-role=save]");
    const invalidSave = await ev(`({hash:location.hash,value:document.querySelector('[data-role=command]').value,error:!document.querySelector('[data-role=error-command]').hidden,storedUnchanged:localStorage.getItem(${q(SEED_STORAGE_KEY)})===${q(rawBeforeInvalidSave)}})`);
    check("6-7 不正commandの保存拒否: 画面・下書き・保存データを維持", invalidSave.hash.startsWith("#/new") && invalidSave.value === "R Q" && invalidSave.error && invalidSave.storedUnchanged, invalidSave);
    await setField("[data-role=command]", afterIme.value);
    await ev(`(()=>{Storage.prototype.__step67SetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw new DOMException('quota','QuotaExceededError')};return true})()`);
    await click("[data-role=save]");
    const failedSave = await ev(`({hash:location.hash,value:document.querySelector('[data-role=command]').value,storeError:!document.querySelector('[data-role=store-error]').hidden,stored:localStorage.getItem(${q(SEED_STORAGE_KEY)})})`);
    await ev("Storage.prototype.setItem=Storage.prototype.__step67SetItem;delete Storage.prototype.__step67SetItem;true");
    await click("[data-role=save]");
    await sleep(180);
    const savedComposite = await ev(`(()=>{const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const item=data.algorithms.find(a=>a.name==='STEP 6-7総合入力');const row=item&&document.querySelector('.algo-row[data-id="'+item.id+'"]');return {hash:location.hash,item,rowCommand:row?.querySelector('[data-role=algo-command]')?.textContent,rowMoves:row?.querySelector('[data-role=algo-moves]')?.textContent}})()`);
    check("6-7 保存失敗後の修正・再試行: 下書きと保存原文を保持し成功後一覧12手", failedSave.hash.startsWith("#/new") && failedSave.value === afterIme.value && failedSave.storeError
      && failedSave.stored === rawBeforeInvalidSave && savedComposite.hash === "#/all" && savedComposite.item?.command === afterIme.value
      && savedComposite.item?.initial?.command === initialRaw && savedComposite.rowCommand === afterIme.value && savedComposite.rowMoves === "12手",
    { failedSave: { hash: failedSave.hash, valueLength: failedSave.value?.length, storeError: failedSave.storeError, storageUnchanged: failedSave.stored === rawBeforeInvalidSave }, saved: { hash: savedComposite.hash, itemCommandLength: savedComposite.item?.command?.length, initialCommand: savedComposite.item?.initial?.command, rowMoves: savedComposite.rowMoves } });
    check("6-7 一覧詳細表示: 保存原文と手数がフォーム値に一致", savedComposite.rowCommand === afterIme.value && savedComposite.rowMoves === "12手", { commandMatches: savedComposite.rowCommand === afterIme.value, moves: savedComposite.rowMoves });

    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seedScriptId });
    seedScriptId = null;
    await send("Page.reload");
    await sleep(700);
    const savedId = await ev(`JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.find(a=>a.name==='STEP 6-7総合入力')?.id`);
    await click(`.algo-row[data-id="${savedId}"] [data-role=edit]`);
    await sleep(180);
    const reopened = await ev(`({hash:location.hash,value:document.querySelector('[data-role=command]')?.value,mode:document.querySelector('[data-role=initial-mode]')?.textContent,stored:JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.find(a=>a.id===${q(savedId)})?.command})`);
    check("6-7 保存済みデータ再読込・再編集: 原文と初期状態を下書きへ復元", reopened.hash.startsWith(`#/edit/${savedId}`) && reopened.value === afterIme.value
      && reopened.stored === afterIme.value && reopened.mode === "コマンド指定", { hash: reopened.hash, valueLength: reopened.value?.length, mode: reopened.mode, storedMatches: reopened.stored === afterIme.value });
    await navigate("#/all");
    await click(`.algo-row[data-id="${savedId}"] [data-role=algo-name]`);
    await sleep(180);
    const playerDisplay = await ev(`({hash:location.hash,command:document.querySelector('[data-role=command]')?.textContent,moves:document.querySelector('[data-role=move-count]')?.textContent})`);
    check("6-7 3D画面の既存表示: 保存原文と12手表示が詳細一覧・フォームと一致", playerDisplay.hash.startsWith(`#/play/${savedId}`)
      && playerDisplay.command === afterIme.value && playerDisplay.moves === "12手", { hash: playerDisplay.hash, moves: playerDisplay.moves, commandMatches: playerDisplay.command === afterIme.value });

    await navigate(`#/edit/${savedId}?from=%2Fall`);
    const responsive = [];
    for (const [width, height] of [[320, 640], [360, 740], [390, 844], [412, 915], [740, 360], [844, 390]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
      const layout = await ev(`(()=>{const e=document.querySelector('[data-role=command]');const keys=[...document.querySelectorAll('[data-role=keyboard] button')];return {width:innerWidth,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,value:e?.value,check:document.querySelector('[data-role=check]')?.dataset.state,keys:keys.length,keysInside:keys.every(b=>{const r=b.getBoundingClientRect();return r.width>=30&&r.right<=document.documentElement.clientWidth+0.5})}})()`);
      responsive.push({ ...layout, height });
      check(`6-7 スマホ表示 ${width}x${height}: キーボード・入力状態・横はみ出し`, layout.width === width && layout.scrollWidth <= layout.clientWidth
        && layout.value === afterIme.value && layout.check === "ok" && layout.keys === 22 && layout.keysInside, { ...layout, height });
    }
    await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
    console.log(`STEP67_TIMING ${JSON.stringify(longResults.map(({ moves, elapsedMs }) => ({ moves, elapsedMs: Number(elapsedMs.toFixed(3)) })))}`);
  }

  if (step71Only) {
    await ev(`(()=>{const root=document.createElement('div');root.className='cube-stage';root.dataset.role='step71-test-stage';root.style.cssText='position:fixed;left:8px;top:8px;width:320px;height:320px;z-index:10000';document.body.append(root);window.__step71Root=root;return true})()`);
    await ev(`import('/src/core/playback.js').then(m=>{window.__step71Engine=m.createPlaybackEngine(window.__step71Root);return true})`);
    const initialized = await ev(`(async()=>{const raw=["R U R' U'","M2 x y’"].join(String.fromCharCode(10));const result=await window.__step71Engine.load(raw);const player=window.__step71Engine.player;const model=player.experimentalModel;const [indexer,pattern,playing,timeline,{expectedPlaybackPattern}]=await Promise.all([model.indexer.get(),model.currentPattern.get(),model.playingInfo.get(),model.detailedTimelineInfo.get(),import('/src/core/playback.js')]);return {ok:result.ok,original:result.parsed.original,playbackAlg:result.parsed.playbackAlg,moveCount:result.moveCount,playerMoves:indexer.numAnimatedLeaves(),leaves:Array.from({length:indexer.numAnimatedLeaves()},(_,i)=>indexer.getAnimLeaf(i).toString()),atStart:timeline.atStart,playing:playing.playing,initialMatches:pattern.isIdentical(await expectedPlaybackPattern())}})()`);
    check("7-1 初期化: TwistyPlayerを停止・0位置・既定方向で準備", initialized.ok && initialized.atStart && !initialized.playing && initialized.initialMatches, { atStart: initialized.atStart, playing: initialized.playing, initialMatches: initialized.initialMatches });
    check("7-1 登録原文を保持し、parser・TwistyPlayerの手数と各tokenが一致", initialized.original === "R U R' U'\nM2 x y’" && initialized.playbackAlg === "R U R' U' M2 x y'"
      && initialized.moveCount === 7 && initialized.playerMoves === 7 && initialized.leaves.join(" ") === initialized.playbackAlg,
    { originalPreserved: initialized.original === "R U R' U'\nM2 x y’", playbackAlg: initialized.playbackAlg, moveCount: initialized.moveCount, playerMoves: initialized.playerMoves, leaves: initialized.leaves });

    const finalState = await ev(`(async()=>{const p=window.__step71Engine.player;const m=p.experimentalModel;const {expectedPlaybackPattern}=await import('/src/core/playback.js');m.timestampRequest.set('end');const timeline=await m.detailedTimelineInfo.get();const actual=await m.currentPattern.get();const expected=await expectedPlaybackPattern("R U R' U' M2 x y'");return {atEnd:timeline.atEnd,matches:actual.isIdentical(expected)}})()`);
    check("7-1 複数手・M2・全体回転の終端KPatternが期待状態と一致", finalState.atEnd && finalState.matches, finalState);

    const rotations = await ev(`(async()=>{const {SYMBOL_GROUPS,MODIFIERS}=await import('/src/core/notation.js');const {expectedPlaybackPattern}=await import('/src/core/playback.js');const e=window.__step71Engine;const model=()=>e.player.experimentalModel;const failures=[];let total=0;for(const group of SYMBOL_GROUPS){for(const symbol of group.symbols){for(const modifier of MODIFIERS){const text=symbol+modifier;const result=await e.load(text);const p=e.player;const m=model();const idx=await m.indexer.get();const leaf=idx.getAnimLeaf(0).toString();m.timestampRequest.set('end');const timeline=await m.detailedTimelineInfo.get();const actual=await m.currentPattern.get();const expected=await expectedPlaybackPattern(text);if(!result.ok||result.moveCount!==1||idx.numAnimatedLeaves()!==1||leaf!==text||!timeline.atEnd||!actual.isIdentical(expected))failures.push({text,ok:result.ok,count:idx.numAnimatedLeaves(),leaf,atEnd:timeline.atEnd,state:actual.isIdentical(expected)});total++;m.timestampRequest.set('start');await m.detailedTimelineInfo.get()}}}return {total,failures,groups:SYMBOL_GROUPS.map(g=>g.symbols.length),modifiers:MODIFIERS.length}})()`);
    check("7-1 回転記法72種類: 大文字・小文字・中間層・全体と4修飾の実状態", rotations.total === 72 && rotations.failures.length === 0, rotations);

    const aliasPlayback = await ev(`(async()=>{const engine=window.__step71Engine;const result=await engine.load("R'2");const indexer=await engine.player.experimentalModel.indexer.get();return {ok:result.ok,original:result.parsed.original,playbackAlg:result.parsed.playbackAlg,count:result.moveCount,leaf:indexer.getAnimLeaf(0).toString(),command:engine.command}})()`);
    check("7-1 R'2 alias: 原文を保ち1手のR2'として3Dへ適用", aliasPlayback.ok && aliasPlayback.original === "R'2"
      && aliasPlayback.playbackAlg === "R2'" && aliasPlayback.count === 1 && aliasPlayback.leaf === "R2'" && aliasPlayback.command === "R'2", aliasPlayback);

    const signedHalfTurns = await ev(`(async()=>{const e=window.__step71Engine;const results=[];for(const text of ['R2',"R2'"]){await e.load(text);const m=e.player.experimentalModel;const idx=await m.indexer.get();const start=idx.indexToMoveStartTimestamp(0);const middle=start+idx.moveDuration(0)/2;const info=idx.currentMoveInfo(middle);results.push({text,fraction:info.currentMoves[0]?.fraction,move:info.currentMoves[0]?.move.toString(),amount:info.currentMoves[0]?.move.amount,direction:info.currentMoves[0]?.direction});m.timestampRequest.set('start')}return results})()`);
    check("7-1 正負180度: cubing.js 0.66.1の中間fractionでも方向を識別", signedHalfTurns.length === 2
      && signedHalfTurns.every((move, i) => move.fraction === 0.5 && move.move === ["R2", "R2'"][i])
      && signedHalfTurns[0].amount === 2 && signedHalfTurns[1].amount === -2, signedHalfTurns);

    const normalized = await ev(`(async()=>{const raw="RUR'U'"+String.fromCharCode(10)+"M2"+String.fromCharCode(0x3000)+"x R"+String.fromCharCode(0x2019);const result=await window.__step71Engine.load(raw);const p=window.__step71Engine.player;const m=p.experimentalModel;const idx=await m.indexer.get();m.timestampRequest.set('end');const timeline=await m.detailedTimelineInfo.get();const actual=await m.currentPattern.get();const {expectedPlaybackPattern}=await import('/src/core/playback.js');const expected=await expectedPlaybackPattern("R U R' U' M2 x R'");return {ok:result.ok,original:result.parsed.original,playbackAlg:result.parsed.playbackAlg,moveCount:result.moveCount,playerMoves:idx.numAnimatedLeaves(),atEnd:timeline.atEnd,matches:actual.isIdentical(expected),engineCommand:window.__step71Engine.command}})()`);
    check("7-1 空白なし・複数行・全角空白・曲線アポストロフィを解析専用に正規化", normalized.ok && normalized.original === "RUR'U'\nM2\u3000x R\u2019"
      && normalized.playbackAlg === "R U R' U' M2 x R'" && normalized.moveCount === 7 && normalized.playerMoves === 7
      && normalized.atEnd && normalized.matches && normalized.engineCommand === normalized.original, normalized);

    const reload = await ev(`(async()=>{const before=window.__step71Engine.player;const result=await window.__step71Engine.load("r2 M' z");const p=window.__step71Engine.player;const m=p.experimentalModel;const idx=await m.indexer.get();const info=await m.detailedTimelineInfo.get();const playing=await m.playingInfo.get();return {ok:result.ok,samePlayer:before===p,players:window.__step71Root.querySelectorAll('twisty-player').length,moves:idx.numAnimatedLeaves(),atStart:info.atStart,playing:playing.playing}})()`);
    check("7-1 手順再読込: 同じTwistyPlayerを使い、3手・開始位置・停止を維持", reload.ok && reload.samePlayer && reload.players === 1 && reload.moves === 3 && reload.atStart && !reload.playing, reload);

    const invalid = await ev(`(async()=>{const before=window.__step71Engine.player;const command=window.__step71Engine.command;const model=before.experimentalModel;const indexer=await model.indexer.get();const leaf=indexer.getAnimLeaf(0).toString();const result=await window.__step71Engine.load('R Q');const after=window.__step71Engine.player;const next=await after.experimentalModel.indexer.get();return {ok:result.ok,reason:result.reason,parsedInvalid:!result.parsed.ok,samePlayer:before===after,players:window.__step71Root.querySelectorAll('twisty-player').length,commandUnchanged:window.__step71Engine.command===command,leafUnchanged:next.getAnimLeaf(0).toString()===leaf}})()`);
    check("7-1 不正commandはTwistyPlayerへ適用せず既存の正常状態を保持", !invalid.ok && invalid.reason === "invalid" && invalid.parsedInvalid && invalid.samePlayer
      && invalid.players === 1 && invalid.commandUnchanged && invalid.leafUnchanged, invalid);

    const rendered = await ev(`(async()=>{const p=window.__step71Engine.player;const obj=await p.experimentalCurrentThreeJSPuzzleObject();let meshes=0;obj.traverse(n=>{if(n.isMesh)meshes++});const canvases=await p.experimentalCurrentCanvases();return {meshes,canvases:canvases.length,rendered:canvases.some(c=>c.width>0&&c.height>0)}})()`);
    check("7-1 実3D描画: puzzle meshと描画canvasが初期化済み", rendered.meshes > 0 && rendered.canvases > 0 && rendered.rendered, rendered);

    const earlyDispose = await ev(`(async()=>{const root=document.createElement('div');root.style.cssText='position:fixed;left:0;top:0;width:300px;height:300px';document.body.append(root);const {createPlaybackEngine}=await import('/src/core/playback.js');const engine=createPlaybackEngine(root);const pending=engine.load('R U');engine.dispose();const result=await pending;const playerCount=root.querySelectorAll('twisty-player').length;root.remove();return {stale:result.stale===true,playerCount,playerNull:engine.player===null}})()`);
    check("7-1 初期化直後の離脱: 非同期結果を破棄しプレイヤーを残さない", earlyDispose.stale && earlyDispose.playerCount === 0 && earlyDispose.playerNull, earlyDispose);

    const disposed = await ev(`(()=>{window.__step71Engine.dispose();const result={playerCount:window.__step71Root.querySelectorAll('twisty-player').length,playerNull:window.__step71Engine.player===null,commandCleared:window.__step71Engine.command===null};window.__step71Root.remove();return result})()`);
    check("7-1 dispose: TwistyPlayerと一時コマンドを解放", disposed.playerCount === 0 && disposed.playerNull && disposed.commandCleared, disposed);
  }

  if (step7bOnly) {
    await navigate("#/play/tmp-a1?from=%2Fall");
    await send("Page.bringToFront");
    const pageVisibility = await ev("({visibilityState:document.visibilityState,hasFocus:document.hasFocus()})");
    const readPlayer = () => ev(`(async()=>{const p=document.querySelector('twisty-player');const status=document.querySelector('[data-role=cube-status]');const position=document.querySelector('[data-role=position]')?.textContent??'';const numbers=position.match(/\\d+/g);const moves=numbers?.length>=2?{started:Number(numbers[0]),total:Number(numbers[1])}:{started:-1,total:-1};const startDisabled=[...document.querySelectorAll('input[data-role^=start-]')].map(e=>e.disabled);if(!p)return {ready:status?.dataset.state==='ready',status:status?.dataset.state,playerCount:0,position,moves,startDisabled};const m=p.experimentalModel;const [timeline,playing,indexer,range,tempo]=await Promise.all([m.detailedTimelineInfo.get(),m.playingInfo.get(),m.indexer.get(),m.timeRange.get(),m.tempoScale.get()]);const boundaries=[range.start];for(let i=1;i<indexer.numAnimatedLeaves();i++)boundaries.push(indexer.indexToMoveStartTimestamp(i));boundaries.push(range.end);const midMove=!boundaries.some(t=>Math.abs(t-timeline.timestamp)<=0.5);const reverse=document.querySelector('[data-role=reverse]')?.getAttribute('aria-checked')==='true';const loop=document.querySelector('[data-role=loop]')?.getAttribute('aria-checked')==='true';const controls=document.querySelector('[aria-label=再生操作]');const marks=[...document.querySelectorAll('[data-role=command] .move-token.current')].map(e=>({sourceIndex:Number(e.dataset.sourceIndex),text:e.textContent,moving:e.classList.contains('moving')}));return {ready:status?.dataset.state==='ready',status:status?.dataset.state,playerCount:document.querySelectorAll('twisty-player').length,position,moves,startDisabled,timestamp:timeline.timestamp,atStart:timeline.atStart,atEnd:timeline.atEnd,midMove,playing:playing.playing,reverse,loop,loopCount:Number(controls?.dataset.loopCount??0),tempo,totalMoves:indexer.numAnimatedLeaves(),boundaries,marks,command:document.querySelector('[data-role=command]')?.textContent,controls:[...document.querySelectorAll('[data-role=play-pause],[data-role=play-reset],[data-role=step-back],[data-role=step-forward]')].map(e=>e.disabled),speeds:[...document.querySelectorAll('[data-role^=speed-]')].map(e=>({speed:e.dataset.speed,pressed:e.getAttribute('aria-pressed'),disabled:e.disabled}))}})()`);
    const readUntil = async (predicate, label, timeoutMs = 15000) => {
      const deadline = Date.now() + timeoutMs;
      let state = null;
      while (Date.now() < deadline) {
        state = await readPlayer();
        if (predicate(state)) return state;
        await sleep(35);
      }
      throw new Error(`7-B 待機タイムアウト: ${label} ${JSON.stringify(state)}`);
    };
    const readCurrentMove = () => ev(`(async()=>{const p=document.querySelector('twisty-player');const model=p.experimentalModel;const timeline=await model.detailedTimelineInfo.get();const indexer=await model.indexer.get();const move=indexer.currentMoveInfo(timeline.timestamp).currentMoves[0];return move?{text:move.move.toString(),amount:move.move.amount,fraction:move.fraction,direction:move.direction}:null})()`);
    const clickRole = (role) => click(`[data-role=${q(role)}]`);
    const boundary = (state, index) => Math.abs(state.timestamp - state.boundaries[index]) <= 0.5;
    const ready = await readUntil((state) => state.ready && state.playerCount === 1 && state.moves.total === 7, "初期化完了");
    const defaultStartMethod = await ev("document.querySelector('input[name=start-method]:checked')?.value ?? null");
    let state = ready;
    check("7-B 初期表示: 登録初期状態・停止・0/7・全操作が準備完了", defaultStartMethod === "registered" && ready.atStart && !ready.playing && ready.moves.started === 0 && ready.controls.every((disabled) => !disabled)
      && ready.speeds.length === 5 && ready.speeds.every((speed) => !speed.disabled) && ready.playerCount === 1
      && pageVisibility.visibilityState === "visible", { ...ready, defaultStartMethod, pageVisibility });
    check("7-B 登録原文を維持し、STEP 8の開始方式3つを選択可能", ready.command === "R2 U R2' U R U2 R2"
      && ready.startDisabled.length === 3 && ready.startDisabled.every((disabled) => !disabled), { command: ready.command, startDisabled: ready.startDisabled });

    await clickRole("start-solved-start");
    const setupDeadline = Date.now() + 15000;
    let selectedStartMethod = await ev("document.querySelector('input[name=start-method]:checked')?.value ?? null");
    while (selectedStartMethod !== "solved-start" && Date.now() < setupDeadline) {
      await sleep(35);
      selectedStartMethod = await ev("document.querySelector('input[name=start-method]:checked')?.value ?? null");
    }
    state = await readUntil((current) => current.ready && current.playerCount === 1 && current.moves.total === 7
      && current.atStart && !current.playing && current.moves.started === 0, "完成状態から開始準備");
    const solvedPatternMatches = await ev(`(async()=>{const p=document.querySelector('twisty-player');const actual=await p.experimentalModel.currentPattern.get();const {expectedPlaybackPattern}=await import('/src/core/playback.js');return actual.isIdentical(await expectedPlaybackPattern())})()`);
    check("7-B 再生検査準備: solved-startで完成KPattern・停止を確認", selectedStartMethod === "solved-start" && state.atStart && !state.playing && solvedPatternMatches,
      { selectedStartMethod, position: state.position, solvedPatternMatches });

    const orbit = () => ev(`(async()=>{const p=document.querySelector('twisty-player');const o=await p.experimentalModel.twistySceneModel.orbitCoordinates.get();return {latitude:o.latitude,longitude:o.longitude,distance:o.distance}})()`);
    const initialOrbit = await orbit();
    const dragBox = await ev(`(()=>{const r=document.querySelector('[data-role=cube-stage]').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x, y: dragBox.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: dragBox.x, y: dragBox.y, button: "left", buttons: 1, clickCount: 1 });
    for (let index = 1; index <= 8; index++) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dragBox.x + index * 8, y: dragBox.y + index * 4, button: "left", buttons: 1 });
      await sleep(20);
    }
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: dragBox.x + 64, y: dragBox.y + 32, button: "left", buttons: 0, clickCount: 1 });
    await sleep(650);
    const draggedOrbit = await orbit();
    check("7-B 視点操作: 3Dドラッグで軌道が変化", Math.abs(draggedOrbit.latitude - initialOrbit.latitude) > 0.1
      || Math.abs(draggedOrbit.longitude - initialOrbit.longitude) > 0.1, { initialOrbit, draggedOrbit });
    await clickRole("reset-view");
    await sleep(650);
    const resetOrbit = await orbit();
    state = await readPlayer();
    check("7-B 視点リセット: 初期軌道へ戻り再生位置は変わらない", Math.abs(resetOrbit.latitude - initialOrbit.latitude) < 0.1
      && Math.abs(resetOrbit.longitude - initialOrbit.longitude) < 0.1 && Math.abs(resetOrbit.distance - initialOrbit.distance) < 0.1
      && state.atStart && !state.playing && state.moves.started === 0, { initialOrbit, resetOrbit, position: state.position });

    await clickRole("step-forward");
    await readUntil((state) => state.moves.started === 1 && !state.playing && boundary(state, 1), "1手目の境界");
    state = await readPlayer();
    const firstPatternMatches = await ev(`(async()=>{const p=document.querySelector('twisty-player');const actual=await p.experimentalModel.currentPattern.get();const {expectedPlaybackPattern}=await import('/src/core/playback.js');return actual.isIdentical(await expectedPlaybackPattern('R2'))})()`);
    check("7-B 1手進む: timestamp境界・位置1/7・元tokenを強調", state.moves.started === 1 && state.moves.total === 7 && boundary(state, 1)
      && state.marks.length === 1 && state.marks[0].sourceIndex === 0 && state.marks[0].text === "R2" && firstPatternMatches, { ...state, firstPatternMatches });
    await clickRole("step-back");
    state = await readUntil((current) => current.moves.started === 0 && !current.playing && current.atStart, "開始境界へ戻る");
    check("7-B 1手戻る: 開始位置・強調解除", state.moves.started === 0 && state.marks.length === 0, state);

    await clickRole("speed-0.25");
    await clickRole("step-forward");
    const animatedStep = await readUntil((current) => current.playing && current.midMove, "Q66 animationFrameの途中timestamp");
    check("7-B Q66: 1手操作は途中timestampを通るアニメーション", animatedStep.playing && animatedStep.midMove
      && animatedStep.timestamp > animatedStep.boundaries[0] && animatedStep.timestamp < animatedStep.boundaries[1], animatedStep);
    const forwardHalfTurn = await readCurrentMove();
    check("7-B R2途中: 時計回り180度はamount +2", forwardHalfTurn?.text === "R2" && forwardHalfTurn.amount === 2
      && forwardHalfTurn.fraction > 0 && forwardHalfTurn.fraction < 1, forwardHalfTurn);
    state = await readUntil((current) => current.moves.started === 1 && !current.playing && boundary(current, 1), "Q66 1手完了");
    check("7-B Q66: 1手アニメーション後に手境界へ停止", state.moves.started === 1 && boundary(state, 1), state);

    await clickRole("play-reset");
    await readUntil((current) => current.atStart && !current.playing, "Q65準備リセット");
    await clickRole("speed-2");
    await clickRole("play-pause");
    let mid = await readUntil((current) => current.playing && current.midMove, "再生中の途中位置");
    await clickRole("play-pause");
    mid = await readUntil((current) => !current.playing && current.midMove, "途中位置で一時停止");
    await clickRole("step-forward");
    state = await readUntil((current) => !current.playing && current.moves.started === 1 && boundary(current, 1), "Q65 前進境界");
    check("7-B Q65: 回転途中の一時停止から1手進むと現在手を完了", mid.midMove && state.moves.started === 1 && boundary(state, 1), { mid: mid.timestamp, result: state });

    await clickRole("play-pause");
    mid = await readUntil((current) => current.playing && current.midMove, "2手目再生中");
    await clickRole("play-pause");
    mid = await readUntil((current) => !current.playing && current.midMove, "2手目途中停止");
    await clickRole("step-back");
    state = await readUntil((current) => !current.playing && current.moves.started === 1 && boundary(current, 1), "Q65 後退境界");
    check("7-B Q65: 回転途中の一時停止から1手戻ると現在手の開始位置", mid.midMove && boundary(state, 1), { mid: mid.timestamp, result: state });

    await clickRole("play-reset");
    await clickRole("play-pause");
    mid = await readUntil((current) => current.playing && current.midMove, "pause/resume途中");
    await clickRole("play-pause");
    const paused = await readUntil((current) => !current.playing && current.midMove, "pause/resume停止");
    await sleep(180);
    const stablePause = await readPlayer();
    await clickRole("play-pause");
    const resumed = await readUntil((current) => current.playing && current.timestamp > paused.timestamp, "停止位置から再開");
    check("7-B 一時停止は位置を保持し、再開は巻き戻さない", stablePause.timestamp === paused.timestamp && resumed.timestamp > paused.timestamp
      && mid.midMove, { paused: paused.timestamp, stable: stablePause.timestamp, resumed: resumed.timestamp });

    await clickRole("play-reset");
    await clickRole("speed-2");
    await clickRole("play-pause");
    state = await readUntil((current) => current.atEnd && !current.playing, "通常再生完了");
    check("7-B 再生完了: 手数・最終手強調が同期し自動再開しない", state.moves.started === 7 && state.moves.total === 7
      && state.marks.length === 1 && state.marks[0].sourceIndex === 6 && !state.playing, state);
    await clickRole("play-reset");
    state = await readUntil((current) => current.atStart && !current.playing && current.moves.started === 0, "リセット後の開始位置");
    check("7-B リセット: 再生完了位置から開始状態へ戻る", state.marks.length === 0 && state.moves.total === 7, state);

    for (const speed of [0.25, 0.5, 1, 1.5, 2]) {
      await clickRole(`speed-${speed}`);
      state = await readPlayer();
      const selected = state.speeds.find((item) => Number(item.speed) === speed);
      check(`7-B 速度${speed}倍: cubing tempoScaleと選択表示が一致`, state.tempo === speed && selected?.pressed === "true"
        && state.speeds.filter((item) => item.pressed === "true").length === 1, { tempo: state.tempo, selected });
    }

    await clickRole("reverse");
    state = await readUntil((current) => current.reverse && current.atStart && !current.playing, "逆手順の再読込");
    let reverseSequence = null;
    const reverseExpectedDeadline = Date.now() + 10000;
    while (Date.now() < reverseExpectedDeadline) {
      reverseSequence = await ev(`(async()=>{const original=${q(ready.command)};const {parseCommand}=await import('/src/core/notation.js');const parsed=parseCommand(original);const inverse={"":"'","'":"","2":"2'","2'":"2"};const expected=parsed.moves.slice().reverse().map(m=>m.symbol+inverse[m.modifier]).join(' ');const p=document.querySelector('twisty-player');const i=await p.experimentalModel.indexer.get();return {expected,leaves:Array.from({length:i.numAnimatedLeaves()},(_,n)=>i.getAnimLeaf(n).toString()),command:document.querySelector('[data-role=command]').textContent}})()`);
      if (reverseSequence.leaves.join(" ") === reverseSequence.expected) break;
      await sleep(50);
    }
    check("7-B 逆手順: 反転・逆順で再生し保存原文は不変", reverseSequence.leaves.join(" ") === reverseSequence.expected && reverseSequence.command === ready.command, reverseSequence);
    await clickRole("speed-0.25");
    await clickRole("step-forward");
    const reverseAnimatedStep = await readUntil((current) => current.playing && current.midMove, "逆手順half-turnの途中timestamp");
    const reverseHalfTurn = await readCurrentMove();
    check("7-B 逆手順R2途中: 反転後は反時計回り180度amount -2", reverseAnimatedStep.playing && reverseHalfTurn?.text === "R2'"
      && reverseHalfTurn.amount === -2 && reverseHalfTurn.fraction > 0 && reverseHalfTurn.fraction < 1, { reverseAnimatedStep, reverseHalfTurn });
    state = await readUntil((current) => current.moves.started === 1 && !current.playing && boundary(current, 1), "逆手順1手目");
    const reversePatternMatches = await ev(`(async()=>{const p=document.querySelector('twisty-player');const actual=await p.experimentalModel.currentPattern.get();const {expectedPlaybackPattern}=await import('/src/core/playback.js');return actual.isIdentical(await expectedPlaybackPattern("R2'"))})()`);
    check("7-B 逆手順の強調は元コマンド最終tokenでKPatternも一致", state.marks.length === 1 && state.marks[0].sourceIndex === 6 && reversePatternMatches, { marks: state.marks, reversePatternMatches });
    await clickRole("speed-2");
    await clickRole("play-pause");
    state = await readUntil((current) => current.atEnd && !current.playing, "逆手順完了");
    check("7-B 逆手順完了: 全token適用と元コマンド先頭の強調", state.moves.started === 7 && state.marks.length === 1 && state.marks[0].sourceIndex === 0, state);

    await clickRole("reverse");
    state = await readUntil((current) => !current.reverse && current.atStart && !current.playing, "通常手順へ復帰");
    check("7-B 逆手順解除: 停止して通常手順の開始状態へ戻る", state.moves.started === 0 && state.marks.length === 0 && state.command === ready.command, state);

    await clickRole("loop");
    await clickRole("play-pause");
    const loopState = await readUntil((current) => current.loopCount >= 1, "1周目のループカウント", 20000);
    const loopPattern = await ev(`(async()=>{const p=document.querySelector('twisty-player');const actual=await p.experimentalModel.currentPattern.get();const {expectedPlaybackPattern}=await import('/src/core/playback.js');return actual.isIdentical(await expectedPlaybackPattern())})()`);
    check("7-B 繰り返し: 完了後に初期状態へ戻して再生を再開", loopState.loopCount >= 1 && loopState.loop && loopPattern, { ...loopState, loopPattern });
    await clickRole("play-pause");
    state = await readUntil((current) => !current.playing, "繰り返し一時停止");
    check("7-B 繰り返し中の一時停止", !state.playing && state.loop, state);
    await clickRole("loop");
    await clickRole("play-reset");

    for (let index = 0; index < 7; index++) await clickRole("step-forward");
    state = await readUntil((current) => current.moves.started === 7 && !current.playing && current.atEnd, "前進連打の最終境界");
    check("7-B 連続1手進む: 7回で7手ちょうど", state.moves.started === 7 && state.marks.length === 1 && state.marks[0].sourceIndex === 6, state);
    for (let index = 0; index < 4; index++) await clickRole("step-back");
    state = await readUntil((current) => current.moves.started === 3 && !current.playing, "後退連打3手位置");
    check("7-B 連続1手戻る: 境界位置と強調が同期", state.moves.started === 3 && state.marks.length === 1 && state.marks[0].sourceIndex === 2, state);
    for (let index = 0; index < 12; index++) {
      await clickRole(index % 2 === 0 ? "play-pause" : "play-reset");
    }
    state = await readUntil((current) => current.atStart && !current.playing && current.moves.started === 0, "再生/reset連打後の開始位置");
    check("7-B 再生・リセット連打: 最後の操作後に開始状態で停止", state.marks.length === 0 && state.moves.total === 7, state);

    await clickRole("play-pause");
    await readUntil((current) => current.playing && current.midMove, "画面離脱前の再生中");
    await navigate("#/all");
    state = await readPlayer();
    check("7-B 画面遷移: 再生中の離脱でTwistyPlayerを破棄", state.playerCount === 0, state);
    await navigate("#/play/tmp-a1?from=%2Fall");
    state = await readUntil((current) => current.ready && current.playerCount === 1 && current.moves.started === 0, "再入場後の初期化");
    check("7-B 再入場: 初期位置から操作可能に復帰", state.atStart && !state.playing && state.controls.every((disabled) => !disabled), state);
  }

  }

  if (step8Only) {
    await navigate("#/all");
    await ev(`(()=>{const root=document.createElement('div');root.style.cssText='position:fixed;left:8px;top:8px;width:320px;height:320px;z-index:10000';document.body.append(root);window.__step8Root=root;return true})()`);
    const initialized = await ev(`(async()=>{const {createPlaybackEngine,expectedPlaybackPattern}=await import('/src/core/playback.js');const {DEFAULT_ORIENTATION}=await import('/src/core/orientation.js');const engine=window.__step8Engine=createPlaybackEngine(window.__step8Root);const command="R U R' U R U2 R'";const result=await engine.load(command,{startMethod:'solved-start',initial:{mode:'auto',command:'',colors:null},orientation:DEFAULT_ORIENTATION});const model=engine.player.experimentalModel;const [timeline,indexer,pattern,expected,playing]=await Promise.all([model.detailedTimelineInfo.get(),model.indexer.get(),model.currentPattern.get(),expectedPlaybackPattern(),model.playingInfo.get()]);return {ok:result.ok,atStart:timeline.atStart,playing:playing.playing,total:indexer.numAnimatedLeaves(),matches:pattern.isIdentical(expected),method:engine.state().startMethod}})()`);
    check("8 A: 設定方向の完成状態で開始し、登録手順だけを手数として保持", initialized.ok && initialized.atStart && !initialized.playing && initialized.total === 7 && initialized.matches && initialized.method === "solved-start", initialized);

    const solvedEnd = await ev(`(async()=>{const engine=window.__step8Engine;let result=null;let error='';try{result=await engine.setStartMethod('solved-end')}catch(e){error=e.message}const {expectedPlaybackPattern}=await import('/src/core/playback.js');const model=engine.player.experimentalModel;const indexer=await model.indexer.get();model.timestampRequest.set('end');const endTimeline=await model.detailedTimelineInfo.get();const endPattern=await model.currentPattern.get();const solved=await expectedPlaybackPattern();model.timestampRequest.set('start');const timeline=await model.detailedTimelineInfo.get();const playing=await model.playingInfo.get();return {ok:result?.ok,error,method:engine.state().startMethod,atStart:timeline.atStart,playing:playing.playing,total:indexer.numAnimatedLeaves(),finishesSolved:endTimeline.atEnd&&endPattern.isIdentical(solved)}})()`);
    check("8 B: 完成状態で終了し、内部setupを手数へ含めず、終端で完成する", solvedEnd.ok && solvedEnd.method === "solved-end" && solvedEnd.atStart && !solvedEnd.playing && solvedEnd.total === 7 && solvedEnd.finishesSolved, solvedEnd);

    const reverse = await ev(`(async()=>{const engine=window.__step8Engine;const result=await engine.setReverse(true);const {createInitialSetup,loadKpuzzle,invertSequence}=await import('/src/core/initial-state.js');const {parseCommand}=await import('/src/core/notation.js');const {DEFAULT_ORIENTATION}=await import('/src/core/orientation.js');const {expectedPlaybackPattern}=await import('/src/core/playback.js');const command="R U R' U R U2 R'";const sequence=invertSequence(parseCommand(command).moves.map(m=>m.playback));const setup=await createInitialSetup({startMethod:'solved-end',initial:{mode:'auto',command:'',colors:null},orientation:DEFAULT_ORIENTATION,sequence,kpuzzle:await loadKpuzzle()});const model=engine.player.experimentalModel;const [timeline,indexer,pattern,expected,playing]=await Promise.all([model.detailedTimelineInfo.get(),model.indexer.get(),model.currentPattern.get(),expectedPlaybackPattern('',setup.setupAlg),model.playingInfo.get()]);return {ok:result.ok,reverse:engine.state().reverse,method:engine.state().startMethod,atStart:timeline.atStart,playing:playing.playing,total:indexer.numAnimatedLeaves(),matches:pattern.isIdentical(expected),setupAlg:setup.setupAlg}})()`);
    check("8 Q66: 逆再生切替で停止・先頭へ戻り、B初期状態を反転手順に合わせて再計算", reverse.ok && reverse.reverse && reverse.method === "solved-end" && reverse.atStart && !reverse.playing && reverse.total === 7 && reverse.matches, reverse);

    const commandMode = await ev(`(async()=>{const engine=window.__step8Engine;const result=await engine.setInitialState({mode:'command',command:'F R',colors:null});const model=engine.player.experimentalModel;const [timeline,indexer,playing]=await Promise.all([model.detailedTimelineInfo.get(),model.indexer.get(),model.playingInfo.get()]);return {ok:result.ok,method:engine.state().startMethod,atStart:timeline.atStart,playing:playing.playing,total:indexer.numAnimatedLeaves(),setupError:engine.state().setupError}})()`);
    check("8 C: command方式は登録手順と分離して適用し、setup手順を表示手数へ混ぜない", commandMode.ok && commandMode.method === "solved-end" && commandMode.atStart && !commandMode.playing && commandMode.total === 7 && !commandMode.setupError, commandMode);

    await ev(`(()=>{window.__step8Engine.dispose();window.__step8Root.remove();return true})()`);
    const playerSeedBefore = await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})`);
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: seedScriptId });
    seedScriptId = null;
    await navigate("#/play/tmp-a1?from=%2Fall");
    const waitStartControls = async (expected = null, reverseExpected = null) => {
      const deadline = Date.now() + 15000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>({status:document.querySelector('[data-role=cube-status]')?.dataset.state,disabled:[...document.querySelectorAll('input[data-role^=start-]')].map(e=>e.disabled),checked:document.querySelector('input[name=start-method]:checked')?.value,note:document.querySelector('[data-role=start-method-note]')?.textContent,reverse:document.querySelector('[data-role=reverse]')?.getAttribute('aria-checked')}))()`);
        const noteMatches = expected === null || (expected === "solved-end" && state.note.includes("実際に再生する手順")) || (expected === "solved-start" && state.note.includes("設定した初期方向")) || (expected === "registered" && state.note.includes("登録済みの初期状態"));
        if (state.status === "ready" && state.disabled.length === 3 && state.disabled.every((value) => !value) && (expected === null || state.checked === expected) && noteMatches && (reverseExpected === null || state.reverse === reverseExpected)) return state;
        await sleep(50);
      }
      throw new Error(`8 開始方法UIの準備待ちタイムアウト: ${JSON.stringify(state)}`);
    };
    const uiReady = await waitStartControls("registered", "false");
    const registeredDefaultExpression = `(async()=>{const {createInitialSetup,loadKpuzzle}=await import('/src/core/initial-state.js');const {parseCommand}=await import('/src/core/notation.js');const {expectedPlaybackPattern}=await import('/src/core/playback.js');const envelope=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)}));const data=envelope.data;const algorithm=data.algorithms.find(item=>item.id==='tmp-a1');const parsed=parseCommand(algorithm.command);const setup=await createInitialSetup({startMethod:'registered',initial:algorithm.initial,orientation:data.settings.orientation,sequence:parsed.moves.map(move=>move.playback),kpuzzle:await loadKpuzzle()});const player=document.querySelector('twisty-player');const model=player.experimentalModel;const [actual,timeline,playing,indexer,expected]=await Promise.all([model.currentPattern.get(),model.detailedTimelineInfo.get(),model.playingInfo.get(),model.indexer.get(),expectedPlaybackPattern('',setup.setupAlg)]);return {checked:document.querySelector('input[name=start-method]:checked')?.value,initialMode:algorithm.initial.mode,colorsPresent:Array.isArray(algorithm.initial.colors),setupOk:setup.ok,setupAlg:setup.setupAlg,patternMatches:actual.isIdentical(expected),atStart:timeline.atStart,playing:playing.playing,total:indexer.numAnimatedLeaves(),note:document.querySelector('[data-role=start-method-note]')?.textContent}})()`;
    const registeredDefault = await ev(registeredDefaultExpression);
    check("8 player UI: 非完成manual色配置をsolver Workerで解決して登録初期状態へ適用", uiReady.checked === "registered" && registeredDefault.checked === "registered" && registeredDefault.initialMode === "manual" && registeredDefault.colorsPresent && registeredDefault.setupOk && registeredDefault.setupAlg.length > 0 && registeredDefault.patternMatches && registeredDefault.atStart && !registeredDefault.playing && registeredDefault.total === 7 && registeredDefault.note.includes("登録済みの初期状態"), { ...uiReady, ...registeredDefault });
    await click('[data-role="reverse"]');
    await waitStartControls(null, "true");
    await click('[data-role="reverse"]');
    await waitStartControls(null, "false");
    await click('[data-role="start-solved-end"]');
    const solvedEndSelected = await waitStartControls("solved-end");
    await click('[data-role="start-solved-start"]');
    const solvedStartSelected = await waitStartControls("solved-start");
    await click('[data-role="start-registered"]');
    const registeredSelected = await waitStartControls("registered");
    const uiSelected = await ev(`(()=>({checked:document.querySelector('input[name=start-method]:checked')?.value,note:document.querySelector('[data-role=start-method-note]')?.textContent,position:document.querySelector('[data-role=position]')?.textContent}))()`);
    check("8 player UI: 逆再生切替後も3方式を順に選択でき、登録方式の説明と開始位置が同期", uiReady.status === "ready" && solvedEndSelected.checked === "solved-end" && solvedStartSelected.checked === "solved-start" && registeredSelected.checked === "registered" && uiSelected.checked === "registered" && uiSelected.note.includes("登録済み") && uiSelected.position === "現在位置: 0 / 7 手", uiSelected);
    await click('[data-role="start-solved-start"]');
    await waitStartControls("solved-start");
    await navigate("#/all");
    await navigate("#/play/tmp-a1?from=%2Fall");
    const reopenedDefault = await waitStartControls("registered", "false");
    const reopenedPattern = await ev(registeredDefaultExpression);
    check("8 player再入場: 前回の開始方式に関わらず登録初期状態を再適用し停止", reopenedDefault.checked === "registered" && reopenedPattern.checked === "registered" && reopenedPattern.setupOk && reopenedPattern.patternMatches && reopenedPattern.atStart && !reopenedPattern.playing, { ...reopenedDefault, ...reopenedPattern });
    await ev(`localStorage.setItem(${q(SEED_STORAGE_KEY)},${q(playerSeedBefore)});true`);
    await navigate("#/all");
    check("8 画面離脱時にplayerを破棄", await ev(`document.querySelectorAll('twisty-player').length`) === 0);

    await navigate("#/edit/tmp-a1?from=%2Fall");
    await click("[data-role=initial-link]");
    await ev(`document.querySelector('.initial-preview-stage').scrollIntoView({block:'center'});true`);
    const waitPreview = async (expected) => {
      const deadline = Date.now() + 20000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>({state:document.querySelector('[data-role=preview-status]')?.dataset.state,text:document.querySelector('[data-role=preview-status]')?.textContent,physical:document.querySelector('[data-role=count-status]')?.dataset.state,player:document.querySelectorAll('[data-role=preview] twisty-player').length}))()`);
        if (state.state === expected) return state;
        await sleep(50);
      }
      throw new Error(`8 初期状態preview待ちタイムアウト: ${JSON.stringify({ ...state, pageErrors })}`);
    };
    const waitManualPreview = async () => {
      const deadline = Date.now() + 20000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>{const stage=document.querySelector('.initial-preview-stage'),player=document.querySelector('[data-role=preview] twisty-player');const box=node=>{const r=node?.getBoundingClientRect();return r?[r.width,r.height]:null};return {state:document.querySelector('[data-role=preview-status]')?.dataset.state,mode:document.querySelector('input[data-role=mode]:checked')?.value,physical:document.querySelector('[data-role=count-status]')?.dataset.state,physicalText:document.querySelector('[data-role=count-status]')?.textContent,player:document.querySelectorAll('[data-role=preview] twisty-player').length,stage:box(stage),playerBox:box(player),canvas:player?.shadowRoot?.querySelectorAll('canvas').length,formMode:document.querySelector('[data-role=initial-mode]')?.textContent,storedMode:JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data.algorithms.find(item=>item.id==='tmp-a1').initial.mode}})()`);
        if (state.state === "ready" && state.physical === "ok") return state;
        await sleep(50);
      }
      throw new Error(`8 manual preview待ちタイムアウト: ${JSON.stringify({ ...state, pageErrors })}`);
    };
    const initialPreview = await waitManualPreview();
    const previewBox = await ev(`(()=>{const s=document.querySelector('.initial-preview-stage').getBoundingClientRect();const p=document.querySelector('[data-role=preview] twisty-player').getBoundingClientRect();return {stage:[s.width,s.height],player:[p.width,p.height]}})()`);
    check("8 初期状態画面: 保存済みmanualからfresh loadしpreviewが描画", initialPreview.player === 1 && previewBox.stage[0] > 0 && previewBox.stage[1] > 0 && previewBox.player[0] > 0 && previewBox.player[1] > 0, previewBox);
    const manualSetup = await ev(`(async()=>{const {createInitialSetup,loadKpuzzle}=await import('/src/core/initial-state.js');const {expectedPlaybackPattern}=await import('/src/core/playback.js');const data=JSON.parse(localStorage.getItem(${q(SEED_STORAGE_KEY)})).data;const initial=data.algorithms.find(item=>item.id==='tmp-a1').initial;const result=await createInitialSetup({startMethod:'registered',initial:{...initial,mode:'manual'},orientation:data.settings.orientation,sequence:[],kpuzzle:await loadKpuzzle()});const expected=await expectedPlaybackPattern('',result.setupAlg);const model=document.querySelector('[data-role=preview] twisty-player').experimentalModel;let matches=false;const deadline=Date.now()+5000;while(Date.now()<deadline){matches=(await model.currentPattern.get()).isIdentical(expected);if(matches)break;await new Promise(resolve=>setTimeout(resolve,50))}return {ok:result.ok,setupAlg:result.setupAlg,analysisOk:result.analysis?.ok,colors:initial.colors?.length,matches,physical:document.querySelector('[data-role=count-status]')?.dataset.state}})()`);
    check("8 manual preview fresh load: 非完成配置のsolver結果・KPatternが一致", manualSetup.ok && manualSetup.analysisOk && manualSetup.colors === 54 && manualSetup.matches && manualSetup.physical === "ok", manualSetup);
    const workerIsolation = await ev(`(async()=>{const original=Worker;await Promise.all([import('/src/core/cube-state.js'),import('/src/core/cube-state.js')]);const idempotent=Worker===original;const url=URL.createObjectURL(new Blob(['self.postMessage(import.meta.url.startsWith("blob:"))'],{type:'text/javascript'}));return await new Promise(resolve=>{let timer;let worker;const finish=message=>{clearTimeout(timer);worker?.terminate();URL.revokeObjectURL(url);resolve({idempotent,message})};try{worker=new Worker(url,{type:'module',name:'non-target-worker'});worker.onmessage=event=>finish(event.data);worker.onerror=event=>finish('error:'+event.message);timer=setTimeout(()=>finish('timeout'),5000)}catch(error){finish('error:'+error.message)}})})()`);
    check("8 Worker wrapper: 非対象Blob module/optionsを維持し、再importでも二重適用しない", workerIsolation.idempotent && workerIsolation.message === true, workerIsolation);
    await click('input[data-role="mode"][value="auto"]');
    const autoPreview = await waitPreview("ready");
    await click('input[data-role="mode"][value="manual"]');
    const switchedManualPreview = await waitManualPreview();
    check("8 preview方式切替: autoからmanualへ戻しても物理検証・描画がready", autoPreview.state === "ready" && switchedManualPreview.state === "ready" && switchedManualPreview.player === 1, { autoPreview, switchedManualPreview });
    const swappedColors = await ev(`(()=>{const names=['白','橙','緑','赤','青','黄'];const colorOf=index=>names.indexOf(document.querySelector('[data-role="net-cell"][data-index="'+index+'"]').getAttribute('aria-label').split(' ')[1]);return [colorOf(0),colorOf(18)]})()`);
    await click(`[data-role="palette-color"][data-color="${swappedColors[1]}"]`);
    await click('[data-role="net-cell"][data-index="0"]');
    const waitInvalid = async () => {
      const deadline = Date.now() + 15000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>({state:document.querySelector('[data-role=count-status]')?.dataset.state,text:document.querySelector('[data-role=count-status]')?.textContent,disabled:document.querySelector('[data-role=apply]')?.disabled}))()`);
        if (state.state === "error") return state;
        await sleep(50);
      }
      throw new Error(`8 手動状態の物理検証待ちタイムアウト: ${JSON.stringify(state)}`);
    };
    const invalidManual = await waitInvalid();
    check("8 手動配置: 色数不一致を反映拒否", invalidManual.text.includes("各色をちょうど9マス") && invalidManual.disabled, invalidManual);

    await click('input[data-role="mode"][value="command"]');
    await setField("[data-role=initial-command]", "F");
    const unusedInvalidAllowed = await ev(`!document.querySelector('[data-role=apply]').disabled`);
    await click('input[data-role="mode"][value="manual"]');
    const retainedInputs = await ev(`document.querySelector('[data-role=initial-command]').value`);
    check("8 方式切替: 非選択の不正manualは反映を妨げず、command入力を保持", unusedInvalidAllowed && retainedInputs === "F", { unusedInvalidAllowed, retainedInputs });
    await click("[data-role=cancel]");
    await click("[data-role=discard]");

    const physicalInvalidSeed = await manualInvalidSeedEnvelopeText({ listMode: "detail" });
    const physicalInvalidColors = JSON.parse(physicalInvalidSeed).data.algorithms.find((item) => item.id === "tmp-a1").initial.colors;
    const physicalInvalidCounts = Array.from({ length: 6 }, (_, color) => physicalInvalidColors.filter((value) => value === color).length);
    check("8 物理不正fixture: 各色9マスを維持", physicalInvalidCounts.every((count) => count === 9), physicalInvalidCounts);
    await ev(`localStorage.setItem(${q(SEED_STORAGE_KEY)},${q(physicalInvalidSeed)});true`);
    await navigate("#/all");
    await navigate("#/edit/tmp-a1?from=%2Fall");
    await click("[data-role=initial-link]");
    const waitPhysicalInvalid = async () => {
      const deadline = Date.now() + 15000;
      let state;
      while (Date.now() < deadline) {
        state = await ev(`(()=>({state:document.querySelector('[data-role=count-status]')?.dataset.state,text:document.querySelector('[data-role=count-status]')?.textContent,disabled:document.querySelector('[data-role=apply]')?.disabled,counts:[...document.querySelectorAll('[data-role=counts] [data-state]')].map(item=>item.dataset.state)}))()`);
        if (state.state === "error" && state.text.startsWith("物理的に不正な色配置です:")) return state;
        await sleep(50);
      }
      throw new Error(`8 各色9マスの物理不正検証待ちタイムアウト: ${JSON.stringify(state)}`);
    };
    const physicalInvalid = await waitPhysicalInvalid();
    check("8 手動配置: 各色9マスでも物理不正なら反映拒否", physicalInvalid.counts.length === 6 && physicalInvalid.counts.every((state) => state === "ok") && physicalInvalid.disabled, physicalInvalid);
  }

  if (step9Only) {
    await navigate("#/settings");
    const cubingResources = async () => ev(`performance.getEntriesByType('resource').map(entry=>entry.name).filter(name=>/cubestate[.]js|cubing_(alg|kpuzzle|search)[.]js|reference[.]js/i.test(name))`);
    const resourcesBeforeBackup = await cubingResources();
    check("9 UI 設定画面では3D物理検証モジュールを読み込まない", resourcesBeforeBackup.length === 0, resourcesBeforeBackup);
    const backupButtons = await ev(`JSON.stringify(['backup-export','backup-import','backup-text'].map(role=>{const button=document.querySelector('[data-role='+role+']');return {role,disabled:button.disabled}}))`).then(JSON.parse);
    check("9 UI バックアップ3操作が有効でファイル入力を備える", backupButtons.every((button) => !button.disabled)
      && await ev(`!!document.querySelector('[data-role=backup-file]')`), backupButtons);

    await ev(`(()=>{window.__backupBlobs=new Map();window.__backupDownloads=[];let next=0;URL.createObjectURL=blob=>{const url='blob:step9-'+(++next);window.__backupBlobs.set(url,blob);return url};URL.revokeObjectURL=()=>{};HTMLAnchorElement.prototype.click=function(){const blob=window.__backupBlobs.get(this.href);window.__backupDownloads.push({filename:this.download,type:blob?.type,text:blob?.text(),bytes:blob?.arrayBuffer().then(buffer=>[...new Uint8Array(buffer).slice(0,3)])})};return true})()`);
    await click("[data-role=backup-export]");
    await click("[data-role=backup-text]");
    const downloads = await ev(`(async()=>Promise.all(window.__backupDownloads.map(async item=>({...item,text:await item.text,bytes:await item.bytes}))))()`);
    const backupEnvelope = JSON.parse(downloads[0].text);
    const exportStatus = await ev(`document.querySelector('[data-role=backup-status]').textContent`);
    const downloadChecks = { count: downloads.length, jsonName: downloads[0].filename.endsWith(".json"), format: backupEnvelope.format,
      schemaVersion: backupEnvelope.schemaVersion, textName: downloads[1].filename.endsWith(".txt"), bom: JSON.stringify(downloads[1].bytes) === JSON.stringify([239, 187, 191]),
      title: downloads[1].text.includes("Cube アルゴリズム"), exportStatus };
    check("9 UI JSON/テキストを実Blob内容でダウンロードし、statusを表示", downloadChecks.count === 2
      && downloadChecks.jsonName && downloadChecks.format === "cube-algorithm-data" && downloadChecks.schemaVersion === SCHEMA_VERSION
      && downloadChecks.textName && downloadChecks.bom && downloadChecks.title && exportStatus.includes("出力しました"), downloadChecks);

    const initialData = backupEnvelope.data;
    const sourceGroup = initialData.groups[0];
    const sourceAlgorithm = initialData.algorithms.find((algorithm) => algorithm.groupId === sourceGroup.id);
    const conflictEnvelope = structuredClone(backupEnvelope);
    conflictEnvelope.data.groups = [{ ...sourceGroup }];
    conflictEnvelope.data.algorithms = [{ ...sourceAlgorithm, command: "F U", comment: "STEP9 overwrite" }];
    const setBackupFile = async (envelope, filename = "backup.json") => {
      const content = typeof envelope === "string" ? envelope : JSON.stringify(envelope);
      return ev(`(async()=>{const input=document.querySelector('[data-role=backup-file]');const file=new File([${q(content)}],${q(filename)},{type:'application/json'});const transfer=new DataTransfer();transfer.items.add(file);input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));const deadline=Date.now()+5000;let state;do{await new Promise(resolve=>setTimeout(resolve,50));state={disabled:document.querySelector('[data-role=backup-restore-confirm]').disabled,status:document.querySelector('[data-role=backup-status]').textContent};if(!state.disabled||state.status)break}while(Date.now()<deadline);return state})()`);
    };
    const readCurrentData = async () => ev(`JSON.parse(localStorage.getItem('cubeAlgorithm.data')).data`);
    const openImport = async () => click("[data-role=backup-import]");
    const baseline = await readCurrentData();
    const manualEnvelope = structuredClone(backupEnvelope);
    const solvedManual = await ev(`import('/src/core/cube-colors.js').then(module=>JSON.stringify(module.solvedColors()))`).then(JSON.parse);
    manualEnvelope.data.algorithms[0].initial = { mode: "manual", command: "", colors: solvedManual };
    await openImport();
    const manualFileReady = await setBackupFile(manualEnvelope, "manual-backup.json");
    const resourcesAfterManualValidation = await cubingResources();
    check("9 UI 手動色配置を検証するバックアップ時だけcubing物理検証を遅延読込", !manualFileReady.disabled
      && resourcesAfterManualValidation.some((name) => name.includes("cubestate.js"))
      && resourcesAfterManualValidation.some((name) => /cubing_(kpuzzle|search)[.]js/i.test(name)), resourcesAfterManualValidation);
    await click("[data-role=backup-restore-cancel]");
    check("9 UI 手動配置バックアップの検証だけでは保存データを変更しない", JSON.stringify(await readCurrentData()) === JSON.stringify(baseline));

    await openImport();
    const invalidUpload = await setBackupFile("{", "broken.json");
    const afterInvalidUpload = await readCurrentData();
    check("9 UI 破損JSONを拒否し復元を無効のまま既存データを保持", invalidUpload.disabled
      && (await ev(`document.querySelector('[data-role=backup-status]').textContent`)).includes("JSONとして読み取れません")
      && JSON.stringify(afterInvalidUpload) === JSON.stringify(baseline), invalidUpload);

    await openImport();
    await setBackupFile(conflictEnvelope);
    await click("[data-role=backup-restore-cancel]");
    const cancelPreserved = await readCurrentData();
    check("9 UI 復元キャンセルでパネルを閉じ既存データを維持", await ev(`document.querySelector('[data-role=backup-restore-panel]').hidden`)
      && JSON.stringify(cancelPreserved) === JSON.stringify(baseline), { panelHidden: true });

    await openImport();
    await setBackupFile(conflictEnvelope);
    await click("[data-role=backup-restore-confirm]");
    const afterSkip = await readCurrentData();
    const skipStatus = await ev(`document.querySelector('[data-role=backup-status]').textContent`);
    check("9 UI 追加復元skipは同名手順を保持し結果を表示", JSON.stringify(afterSkip) === JSON.stringify(baseline)
      && skipStatus.includes("スキップ 1手順"), skipStatus);

    await openImport();
    await setBackupFile(conflictEnvelope);
    await ev(`(()=>{const select=document.querySelector('[data-role=backup-conflict]');select.value='overwrite';select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    const overwriteReady = await ev(`({mode:document.querySelector('[data-role=backup-mode]').value,conflict:document.querySelector('[data-role=backup-conflict]').value,disabled:document.querySelector('[data-role=backup-restore-confirm]').disabled})`);
    await click("[data-role=backup-restore-confirm]");
    const afterOverwrite = await readCurrentData();
    const persistedAfterOverwrite = await ev(`JSON.parse(localStorage.getItem('cubeAlgorithm.data')).data`);
    const overwriteStatus = await ev(`document.querySelector('[data-role=backup-status]').textContent`);
    const originalAlgorithm = baseline.algorithms.find((algorithm) => algorithm.id === sourceAlgorithm.id);
    const overwrittenAlgorithm = afterOverwrite.algorithms.find((algorithm) => algorithm.id === sourceAlgorithm.id);
    check("9 UI 追加復元overwriteはIDを維持して同名手順を更新", overwrittenAlgorithm?.command === "F U"
      && overwrittenAlgorithm.id === originalAlgorithm.id && overwriteStatus.includes("上書き 1手順"),
    { overwriteReady, overwriteStatus, overwrittenAlgorithm, persistedCommand: persistedAfterOverwrite.algorithms.find((algorithm) => algorithm.id === sourceAlgorithm.id)?.command });

    await openImport();
    await setBackupFile(conflictEnvelope);
    await ev(`(()=>{const select=document.querySelector('[data-role=backup-mode]');select.value='replace';select.dispatchEvent(new Event('change',{bubbles:true}));window.__confirmCalls=[];window.confirm=message=>{window.__confirmCalls.push(message);return false};return true})()`);
    await click("[data-role=backup-restore-confirm]");
    const canceledReplace = await readCurrentData();
    const confirmed = await ev("window.__confirmCalls.length===1 && window.__confirmCalls[0].includes('既存データは失われます')");
    check("9 UI 上書き復元は確認ダイアログを出し、拒否時にデータを保持", confirmed
      && JSON.stringify(canceledReplace) === JSON.stringify(afterOverwrite), { confirmed });
    await ev("window.confirm=()=>true");
    await click("[data-role=backup-restore-confirm]");
    const replaced = await readCurrentData();
    const persistedAfterReplace = await ev(`JSON.parse(localStorage.getItem('cubeAlgorithm.data')).data`);
    const replaceStatus = await ev(`document.querySelector('[data-role=backup-status]').textContent`);
    check("9 UI 上書き確認後はバックアップ全体へ置換", replaced.groups.length === 1
      && replaced.algorithms.length === 1 && replaced.algorithms[0].command === "F U"
      && replaceStatus.includes("復元しました"), { groups: replaced.groups.length, algorithms: replaced.algorithms.length,
      persistedGroups: persistedAfterReplace.groups.length, persistedAlgorithms: persistedAfterReplace.algorithms.length, replaceStatus });
    await ev(`location.hash='#/edit/tmp-a1?from=%2Fall';true`);
    await sleep(160);
    const commandAfterReload = await ev(`document.querySelector('[data-role=command]')?.value`);
    check("9 UI 復元後の再表示で編集画面に保存済みコマンドを反映", commandAfterReload === "F U", commandAfterReload);
    check("9 UI ブラウザーのコンソール/ページ例外なし", pageErrors.length === 0, pageErrors);
  }

  if (!keyboardOnly && !step65Only && !step66Only && !step67Only && !step71Only && !step45FailureOnly && !step7bOnly && !step8Only && !step9Only && !pwaOnly && !thumbnailOnly && !thumbnailPerformanceOnly) {
  await navigate("#/all");
  await click("[data-role=mode-compact]");
  await click("[data-role=reorder-toggle]");
  await sleep(120);
  await click("[data-role=mode-detail]");
  await ev("window.scrollTo(0,0);true");
  await sleep(120);
  const box = await ev(`(()=>{const h=document.querySelector('.algo-row:first-child [data-role=drag-handle]').getBoundingClientRect();return {x:h.x+h.width/2,y:h.y+h.height/2,width:window.innerWidth,height:window.innerHeight,devicePixelRatio:window.devicePixelRatio,scrollY:window.scrollY,scrollHeight:document.documentElement.scrollHeight,scrollable:document.documentElement.scrollHeight>window.innerHeight+20}})()`);
  const originalOrder = await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(e=>e.dataset.id))`);
  const originalRaw = await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})`);
  await ev(`(()=>{const trace=window.__dragTrace55=[];const log=(type,extra={})=>trace.push({type,perf:performance.now(),wall:Date.now(),scrollY:window.scrollY,...extra});const request=window.requestAnimationFrame.bind(window);window.requestAnimationFrame=(callback)=>{let frameId;frameId=request(time=>{log('raf-run',{frameId,time});callback(time)});log('raf-request',{frameId});return frameId};const cancel=window.cancelAnimationFrame.bind(window);window.cancelAnimationFrame=frameId=>{log('raf-cancel',{frameId});return cancel(frameId)};const scroll=window.scrollBy.bind(window);window.scrollBy=(...args)=>{const before=window.scrollY;log('scrollBy-before',{args,before});const result=scroll(...args);log('scrollBy-after',{before,after:window.scrollY});return result};window.addEventListener('scroll',()=>log('scroll-event'),{passive:true});window.addEventListener('pointermove',e=>log('pointermove-capture',{pointerId:e.pointerId,clientY:e.clientY,eventTime:e.timeStamp,target:e.target?.dataset?.role}),true);window.addEventListener('pointermove',e=>log('pointermove-handled',{pointerId:e.pointerId,clientY:e.clientY,eventTime:e.timeStamp,target:e.target?.dataset?.role}));window.addEventListener('keydown',e=>log('keydown-capture',{key:e.key,eventTime:e.timeStamp}),true);window.addEventListener('keydown',e=>log('keydown-handled',{key:e.key,eventTime:e.timeStamp}));return true})()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y + 16, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.height - 1, button: "left", buttons: 1 });
  const downStart = await ev(`(()=>{const mark={perf:performance.now(),wall:Date.now(),scrollY:window.scrollY};window.__dragTrace55.push({type:'down-start',...mark});return mark})()`);
  await sleep(500);
  const downSample = await ev(`(()=>{const mark={perf:performance.now(),wall:Date.now(),scrollY:window.scrollY};window.__dragTrace55.push({type:'down-sample',...mark});return mark})()`);
  const downY = downSample.scrollY;
  const downMs = downSample.perf - downStart.perf;
  const centerSend = { wall: Date.now() };
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: Math.floor(box.height / 2), button: "left", buttons: 1 });
  const centerAck = await ev(`(()=>{const mark={type:'center-ack',perf:performance.now(),wall:Date.now(),scrollY:window.scrollY};window.__dragTrace55.push(mark);return mark})()`);
  const centerHandledY = await ev(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(window.scrollY))))`);
  const stoppedY = await ev("window.scrollY");
  const centerTrace = await ev(`JSON.stringify(window.__dragTrace55.filter(e=>['pointermove-capture','raf-cancel','pointermove-handled','center-ack','scrollBy-before','scrollBy-after','scroll-event','raf-request','raf-run'].includes(e.type)))`).then(JSON.parse);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: 1, button: "left", buttons: 1 });
  await sleep(320);
  const upY = await ev("window.scrollY");
  const cancelSend = { wall: Date.now() };
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  const cancelHandledY = await ev(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(window.scrollY))))`);
  const cancelY = await ev("window.scrollY");
  const cancelTrace = await ev(`JSON.stringify(window.__dragTrace55.filter(e=>['keydown-capture','keydown-handled','raf-cancel','scrollBy-before','scrollBy-after','scroll-event','raf-request','raf-run'].includes(e.type)))`).then(JSON.parse);
  const cancelCapture = cancelTrace.filter((event) => event.type === "keydown-capture" && event.key === "Escape" && event.wall >= cancelSend.wall - 100).at(-1);
  const centerCapture = centerTrace.find((event) => event.type === "pointermove-capture" && event.clientY === Math.floor(box.height / 2) && event.wall >= centerSend.wall - 100);
  const centerHandled = centerTrace.find((event) => event.type === "pointermove-handled" && event.clientY === Math.floor(box.height / 2) && event.wall >= centerSend.wall - 100);
  const centerCancel = centerTrace.find((event) => event.type === "raf-cancel" && centerCapture && event.perf >= centerCapture.perf && centerHandled && event.perf <= centerHandled.perf);
  const cancelHandled = cancelTrace.filter((event) => event.type === "keydown-handled" && event.key === "Escape" && event.wall >= cancelSend.wall - 100).at(-1);
  const cancelRafCancel = cancelTrace.find((event) => event.type === "raf-cancel" && cancelCapture && event.perf >= cancelCapture.perf && cancelHandled && event.perf <= cancelHandled.perf);
  const centerScrollAfterHandled = !!centerHandled && centerTrace.some((event) => event.type === "scrollBy-before" && event.perf > centerHandled.perf);
  const cancelScrollAfterHandled = !!cancelHandled && cancelTrace.some((event) => event.type === "scrollBy-before" && event.perf > cancelHandled.perf);
  const centerAckEvent = centerTrace.find((event) => event.type === "center-ack");
  const centerLastScroll = centerTrace.filter((event) => event.type === "scrollBy-before" && centerCapture && event.perf <= centerCapture.perf && event.wall >= centerSend.wall - 100).at(-1);
  const centerLastScrollAfter = centerTrace.find((event) => event.type === "scrollBy-after" && centerLastScroll && event.perf >= centerLastScroll.perf);
  const centerRafRequest = centerTrace.find((event) => event.type === "raf-request" && centerCancel && event.frameId === centerCancel.frameId);
  const centerLastRafRun = centerTrace.filter((event) => event.type === "raf-run" && centerCapture && event.perf <= centerCapture.perf && event.wall >= centerSend.wall - 100).at(-1);
  const cancelLastScroll = cancelTrace.filter((event) => event.type === "scrollBy-before" && cancelCapture && event.perf <= cancelCapture.perf && event.wall >= cancelSend.wall - 100).at(-1);
  const cancelLastScrollAfter = cancelTrace.find((event) => event.type === "scrollBy-after" && cancelLastScroll && event.perf >= cancelLastScroll.perf);
  const cancelRafRequest = cancelTrace.find((event) => event.type === "raf-request" && cancelRafCancel && event.frameId === cancelRafCancel.frameId);
  const cancelLastRafRun = cancelTrace.filter((event) => event.type === "raf-run" && cancelCapture && event.perf <= cancelCapture.perf && event.wall >= cancelSend.wall - 100).at(-1);
  const centerScrollEvents = centerTrace.filter((event) => event.type === "scroll-event" && event.wall >= centerSend.wall);
  const cancelScrollEvents = cancelTrace.filter((event) => event.type === "scroll-event" && event.wall >= cancelSend.wall);
  const centerEvidence = { centerSend, centerCapture, lastRafRunBeforeCapture: centerLastRafRun, centerRafRequest, centerRafCancel: centerCancel, centerHandled, centerAck: centerAckEvent, lastScrollByBeforeCapture: centerLastScroll, lastScrollByAfter: centerLastScrollAfter, scrollEvents: centerScrollEvents, scrollByAfterHandled: centerScrollAfterHandled, stoppedY, centerHandledY };
  const cancelEvidence = { cancelSend, cancelCapture, lastRafRunBeforeCapture: cancelLastRafRun, cancelRafRequest, cancelRafCancel, cancelHandled, lastScrollByBeforeCapture: cancelLastScroll, lastScrollByAfter: cancelLastScrollAfter, scrollEvents: cancelScrollEvents, scrollByAfterHandled: cancelScrollAfterHandled, upY, cancelY, cancelHandledY };
  const scrollState = {
    viewport: `${box.height}px`,
    document: `${box.scrollHeight}px`,
    scrollable: box.scrollable,
    downY,
    downMs: Math.round(downMs),
    downSpeedPxPerSecond: Math.round(downY * 1000 / downMs),
    stoppedY,
    upY,
    cancelY,
    centerHandledY,
    cancelHandledY,
    centerDispatchMs: centerCapture && centerHandled ? centerHandled.perf - centerCapture.eventTime : null,
    centerSendToHandledMs: centerHandled && centerSend ? centerHandled.wall - centerSend.wall : null,
    cancelDispatchMs: cancelCapture && cancelHandled ? cancelHandled.perf - cancelCapture.eventTime : null,
    centerRafCancelledInsideHandler: !!centerCancel,
    cancelRafCancelledInsideHandler: !!cancelRafCancel,
    centerScrollAfterHandled,
    cancelScrollAfterHandled,
    centerEvidence,
    cancelEvidence,
    orderPreserved: originalOrder === await ev(`JSON.stringify([...document.querySelectorAll('.algo-row')].map(e=>e.dataset.id))`),
    storagePreserved: originalRaw === await ev(`localStorage.getItem(${q(SEED_STORAGE_KEY)})`),
    dragActive: await ev("document.documentElement.classList.contains('drag-selecting')"),
  };
  check("5-5 画面上下端で自動スクロールし、端を離れると停止・取消後も停止", box.scrollable && downY > 20 && scrollState.downSpeedPxPerSecond <= 520 && centerCapture && centerHandled && centerCancel && !centerScrollAfterHandled && stoppedY === centerHandledY && upY < stoppedY && cancelCapture && cancelHandled && cancelRafCancel && !cancelScrollAfterHandled && cancelY === cancelHandledY && scrollState.orderPreserved && scrollState.storagePreserved && !scrollState.dragActive, { ...box, ...scrollState });
  if (scrollOnly) console.log(`TIMING ${JSON.stringify({ viewport: { width: box.width, height: box.height, devicePixelRatio: box.devicePixelRatio, scrollHeight: box.scrollHeight }, down: { start: downStart, sample: downSample, durationMs: downMs, speedPxPerSecond: downY * 1000 / downMs }, center: { send: centerSend, capture: centerCapture, lastRafRun: centerLastRafRun, rafRequest: centerRafRequest, rafCancel: centerCancel, handled: centerHandled, ack: centerAckEvent, lastScrollByBeforeCapture: centerLastScroll, lastScrollByAfter: centerLastScrollAfter, scrollByAfterHandled: centerScrollAfterHandled, scrollEvents: centerScrollEvents, handledY: centerHandledY, stableY: stoppedY }, cancel: { send: cancelSend, capture: cancelCapture, lastRafRun: cancelLastRafRun, rafRequest: cancelRafRequest, rafCancel: cancelRafCancel, handled: cancelHandled, lastScrollByBeforeCapture: cancelLastScroll, lastScrollByAfter: cancelLastScrollAfter, scrollByAfterHandled: cancelScrollAfterHandled, scrollEvents: cancelScrollEvents, upY, handledY: cancelHandledY, stableY: cancelY }, orderPreserved: scrollState.orderPreserved, storagePreserved: scrollState.storagePreserved, dragActive: scrollState.dragActive, pageErrors })}`);
  }
  if (!step45FailureOnly && !step7bOnly) check("ブラウザーのコンソール/ページ例外なし", pageErrors.length === 0, pageErrors);
  if (step7bOnly) check("7-B ブラウザーのコンソール/ページ例外なし", pageErrors.length === 0, pageErrors);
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

if (step65Only) console.log(`STEP65_RESULT total=${step65Total} failures=${step65Failures}`);
if (step66Only) console.log(`STEP66_RESULT total=${step66Total} failures=${step66Failures}`);
if (step67Only) console.log(`STEP67_RESULT total=${step67Total} failures=${step67Failures}`);
if (step71Only) console.log(`STEP71_RESULT total=${step71Total} failures=${step71Failures}`);
if (step45FailureOnly) console.log(`STEP45_FAILURE_RESULT total=${step45FailureTotal} failures=${step45FailureFailures}`);
if (step7bOnly) console.log(`STEP7B_RESULT total=${step7bTotal} failures=${step7bFailures}`);
if (step8Only) console.log(`STEP8_RESULT total=${step8Total} failures=${step8Failures}`);
if (step9Only) console.log(`STEP9_RESULT total=${step9Total} failures=${step9Failures}`);
if (pwaOnly) console.log(`PWA_RESULT total=${pwaTotal} failures=${pwaFailures}`);
if (thumbnailOnly) console.log(`THUMBNAIL_RESULT total=${thumbnailTotal} failures=${thumbnailFailures}`);
if (thumbnailPerformanceOnly) console.log(`THUMBNAIL_PERFORMANCE_RESULT total=${thumbnailPerformanceTotal} failures=${thumbnailPerformanceFailures}`);
console.log(failures.length ? `RESULT: FAIL (${failures.length} issues)` : "RESULT: PASS (targeted UI checks)");
process.exit(failures.length ? 1 : 0);