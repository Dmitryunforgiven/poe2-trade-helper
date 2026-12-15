const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const extension = path.join(__dirname, "../extension");
const executable = process.argv[2] || path.join(__dirname, "../dist/overlay/Poe2GridOverlay.exe");

async function browserBridge() {
  const id = "a".repeat(64);
  const origin = "https://pathofexile2.com";
  const messages = [];
  const listeners = {};
  const button = {
    textContent: "Travel to Hideout",
    closest: () => ({ dataset: { id } }),
  };
  class Element {
    closest() { return button; }
  }
  let fetches = 0;
  const response = {
    url: origin + "/api/trade/fetch/example?query=search-id&realm=poe2",
    ok: true,
    clone() {
      return {
        async json() {
          return {
            result: [{
              id,
              listing: { hideout_token: "unused", stash: { x: 4, y: 8 }, price: { amount: 3, currency: "exalted" }, fee: 56048 },
              item: { name: "Dusk", typeLine: "Staff", w: 1, h: 4, ilvl: 81,
                icon: "https://web.poecdn.com/image/example.png", rarity: "Rare",
                explicitMods: [{ description: "+90 to maximum Life" },
                  { description: "+367 to maximum Mana" }, { description: "74% increased Spell Damage" }],
                extended: {
                  hashes: { explicit: [["life", [0]], ["mana", [1, 2]], ["spell", []]] },
                  mods: { explicit: [{ tier: "P1" }, { tier: "P2" }, { tier: "P3" }] },
                },
                properties: [{ name: "Physical Damage", values: [["100-200", 0]] },
                  { name: "Attacks per Second", values: [["1.20", 0]] }],
              },
            }],
          };
        },
      };
    },
  };
  const window = {
    async fetch() { fetches++; return response; },
    addEventListener(type, cb) { listeners[type] = cb; },
    postMessage(data, target) {
      assert.equal(target, origin);
      assert.deepEqual(Object.keys(data.cells[0]).sort(), ["card", "fee", "h", "id", "mods", "name", "price", "quote", "w", "x", "y"]);
      assert.equal(data.cells[0].name, "Dusk Staff");
      assert.equal(data.cells[0].price, "3 exalted");
      listeners.message({ source: window, origin, data });
    },
  };
  const context = vm.createContext({
    window, Element, URL, atob, Blob, Response, DecompressionStream,
    Date: { now: () => 10000 },
    location: { origin, pathname: "/trade/search/poe2/Standard/example" },
    document: {
      hasFocus: () => true,
      addEventListener(type, cb) { listeners[type] = cb; },
    },
    chrome: { runtime: { async sendMessage(message) { messages.push({ ...message }); } } },
  });
  for (const name of ["overlay-bridge.js", "trade-response.js"]) {
    vm.runInContext(fs.readFileSync(path.join(extension, name), "utf8"), context);
  }
  assert.equal(await window.fetch(response.url), response);
  await new Promise(setImmediate);
  assert.deepEqual({ ...context.poeTradeQuotes.get(id) }, { amount: 3, currency: "exalted", receivedAt: 10000 });
  listeners.message({ source: window, origin, data: { type: "poe2-overlay-cells", cells: [{ id }] } });
  assert.equal(context.poeTradeQuotes.has(id), false);
  const detail = context.poeTradeListingDetails.get(id);
  assert.equal(detail.fee, "56,048");
  assert.equal(detail.card.icon, "https://web.poecdn.com/image/example.png");
  assert.equal(detail.card.lines.find(({ kind }) => kind === "metric").text, "Physical DPS: 180");
  assert.equal(detail.card.lines.find(({ kind }) => kind === "mod").text, "+90 to maximum Life");
  assert.equal(detail.card.lines.find(({ text }) => text === "+90 to maximum Life").tier, "P1");
  assert.equal(detail.card.lines.find(({ text }) => text === "+367 to maximum Mana").tier, "P2 + P3");
  assert.equal(detail.card.lines.find(({ text }) => text === "74% increased Spell Damage").tier, undefined);
  const withDom = context.tradeCardWithRenderedTiers(detail.card, {
    querySelectorAll: () => [{ textContent: "S174% increased Spell Damage" }],
  });
  assert.equal(withDom.lines.find(({ text }) => text === "74% increased Spell Damage").tier, "S1");
  assert.equal(context.matchingTradeMods(detail.mods, ["+# to maximum Mana"], withDom), "[P2 + P3] +367 to maximum Mana");
  const queryId = "H4sIAAAAAAAACnXR24rDIBAG4HeZ61BMzNFXWYrYOFmEVMM40i0h777YQtssWW88fI7K7wqRDacIaoWwsAseFEQcE5nLjLAVD4-gvlbg-4KgwHgLBUxuZqQM5614mQ-8sxWcBQWUPJ7yQbpsxFDKuqp6yGV_tCqFaLtWNkcopWz7QUhZH2kpZFcOshPDkXZiaERfi_aN-LPMbnT8781LxGTD6dlpn64XJB0mbTHiSIbR6muwEbZzAdbFnJcFxZQwr7wyeGajP-Yfw9Ewfge67-K_oVmCz--apvwDZMjxfgsZQthy-wVW3QWBwQEAAA";
  await context.decodeTradeQuery(queryId);
  assert.equal(context.describeTradeQuery(queryId).title, "Staff");
  assert.equal(context.describeTradeQuery(queryId).filters, "Rarity rare");
  assert.equal(context.matchingTradeMods(["+90 to maximum Life", "20% increased Damage"], ["+# to maximum Life"]),
    "+90 to maximum Life");
  assert.equal(fetches, 1);
  assert.deepEqual(messages, []);
  listeners.click({ target: new Element() });
  assert.deepEqual(messages, [{ type: "overlay-mark", startedAt: 10000, price: "", x: 4, y: 8, w: 1, h: 4 }]);
  await window.fetch(response.url);
  await new Promise(setImmediate);
  button.textContent = "In demand. Teleport anyway?";
  listeners.click({ target: new Element() });
  assert.equal(messages.length, 2);
  assert.equal(messages[1].type, "overlay-mark");
  assert.equal(messages[1].price, "3 exalted");
  button.textContent = "Direct Whisper";
  listeners.click({ target: new Element() });
  assert.equal(messages.length, 2);
}

async function nativePipe() {
  const options = {
    windowsHide: true,
    env: { ...process.env, POE2_GRID_TEST_PIPE: "Poe2GridOverlay.Test." + process.pid },
  };
  const display = spawn(executable, ["--test-display"], options);
  const displayDone = new Promise((resolve) => display.on("close", resolve));
  await new Promise((resolve, reject) => {
    display.stdout.once("data", resolve);
    display.once("error", reject);
  });
  const child = spawn(executable, ["chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"], options);
  const startedAt = Date.now();
  const listing = {
    tabId: 7, id: "a".repeat(64), foundAt: startedAt, name: "Dusk Staff", price: "3 exalted", state: "ready", stats: "+90 Life",
    fee: "56,048", card: { title: "Dusk", baseType: "Staff", rarity: "Rare", lines: [
      { kind: "metric", text: "Physical DPS: 180" }, { kind: "mod", text: "+367 to maximum Mana", tier: "P2 + P3" },
    ] },
  };
  const tab = { tabId: 7, search: "/staff", title: "Staves", filters: "Rarity rare", live: true, priceLimits: { divine: 20, exalted: 100 } };
  const write = (message) => {
    const body = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([header, body]));
  };
  for (const message of [
    { kind: "mark", price: "3 exalted", startedAt, x: 4, y: 8, w: 1, h: 4 },
    { kind: "mark", startedAt: startedAt - 10000, x: 4, y: 8, w: 1, h: 4 },
    { kind: "mark", startedAt, x: 23, y: 0, w: 2, h: 1 },
    { kind: "mark", startedAt, x: -1, y: 0, w: 1, h: 1 },
    { kind: "ping" },
    { kind: "foreground", browser: "unknown", requestId: "test" },
    { kind: "feed", tabs: [], listings: [] },
    { kind: "feed", tabs: [tab], listings: [listing] },
  ]) write(message);
  const messages = await new Promise((resolve, reject) => {
    let remaining = Buffer.alloc(0);
    const received = [];
    const timeout = setTimeout(() => { child.kill(); reject(new Error("Native host timed out")); }, 10000);
    child.stdout.on("data", (chunk) => {
      remaining = Buffer.concat([remaining, chunk]);
      while (remaining.length >= 4 && remaining.length >= 4 + remaining.readUInt32LE()) {
        const end = 4 + remaining.readUInt32LE();
        const message = JSON.parse(remaining.subarray(4, end));
        received.push(message);
        if (message.kind === "overlay-action") {
          assert.equal(message.action.type, "clear-tab");
          assert.equal(message.action.tabId, 7);
          write({ kind: "control-result", requestId: message.action.requestId });
        }
        remaining = remaining.subarray(end);
      }
      if (received.some(({ kind }) => kind === "control-result")) child.stdin.end();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) reject(new Error("Native host exited with " + code));
      else resolve(received);
    });
  });
  assert.deepEqual(messages.find(m => m.kind === "foreground"), { kind: "foreground", requestId: "test", allowed: false });
  assert.deepEqual(messages.filter(m => m.kind === "mark").map(m => m.delivered), [true, false, false, false]);
  for (const kind of ["ping", "feed", "control-result"]) {
    assert.equal(messages.find((message) => message.kind === kind)?.delivered, true);
  }
  assert.deepEqual(messages.find(({ kind }) => kind === "open-listing").listing, listing);
  assert.equal(await displayDone, 0);
}

Promise.all([browserBridge(), nativePipe()]).then(() => {
  console.log("Overlay bridge and native messaging checks passed.");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
