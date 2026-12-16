// Deterministic Chrome adapter. Runs the shipped scripts in separate VM globals.
// No browser profile, network, real click, or production native host is available.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const extension = path.join(__dirname, "../extension");
const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json")));
const flush = () => new Promise(resolve => setImmediate(resolve));

function event() {
  const handlers = [];
  return {
    addListener(fn) { handlers.push(fn); },
    emit(...args) { return handlers.map(fn => fn(...args)); },
    message(data, sender = {}) {
      return new Promise(resolve => {
        const reply = result => resolve(structuredClone(result));
        if (!this.emit(structuredClone(data), sender, reply).includes(true)) resolve();
      });
    },
  };
}

function target() {
  const events = {};
  return {
    addEventListener(type, fn) { (events[type] ??= event()).addListener(fn); },
    emit(type, data) { events[type]?.emit(data); },
  };
}

function browser({ edge = false, cooldown = 0, latency = 1 } = {}) {
  let now = 100000, next = 0, active, sequence = 0;
  const timers = new Map(), pages = new Map();
  const messages = event(), updated = event(), focus = event(), changes = event();
  const packets = [], clicks = [], raised = [], port = { onMessage: event(), onDisconnect: event() };
  const state = { focused: true, verdict: true, latency, fetches: 0 };
  const clock = {
    Date: { now: () => now },
    setTimeout(fn, delay) {
      timers.set(++next, { fn, at: now + delay });
      return next;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  async function advance(ms) {
    const end = now + ms;
    await flush();
    for (let count = 0; count < 2000; count++) {
      const first = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!first || first[1].at > end) { now = end; return; }
      now = first[1].at;
      timers.delete(first[0]);
      first[1].fn();
      await flush();
    }
    throw new Error("Unbounded timer loop");
  }
  function area(name, values = {}) {
    return {
      async get(defaults) { return structuredClone({ ...defaults, ...values }); },
      async set(items) {
        Object.assign(values, structuredClone(items));
        changes.emit(Object.fromEntries(Object.entries(items).map(([k, newValue]) => [k, { newValue }])), name);
      },
      async remove(keys) { for (const key of keys) delete values[key]; },
    };
  }
  const storage = {
    onChanged: changes, session: area("session"),
    local: area("local", { delays: { minDelay: 250, maxDelay: 250, cooldownSeconds: cooldown } }),
  };
  port.postMessage = data => {
    packets.push(structuredClone(data));
    if (data.kind === "feed") queueMicrotask(() => port.onMessage.emit({ kind: "feed" }));
    if (data.kind === "foreground" && state.verdict !== null) {
      const reply = { ...data, allowed: state.verdict };
      clock.setTimeout(() => port.onMessage.emit(reply), state.latency);
    }
  };
  function run(ctx, file) {
    vm.runInContext(fs.readFileSync(path.join(extension, file), "utf8"), ctx, { filename: file });
  }
  function tabInfo(id) {
    return { id, active: active === id, windowId: 7, url: pages.get(id).url };
  }
  function activate(id) {
    if (id === active) return;
    const old = pages.get(active);
    active = id;
    old?.visibility(false);
    pages.get(id).visibility(true);
  }
  function foreground(value) {
    state.focused = value;
    focus.emit(value ? 7 : -1);
    pages.get(active).window.emit(value ? "focus" : "blur");
  }
  const info = async () => ({ id: 7, focused: state.focused, state: "normal" });
  const worker = vm.createContext({
    ...clock, navigator: { userAgent: edge ? "Edg/123" : "Chrome/123" },
    chrome: {
      storage, runtime: { onMessage: messages, connectNative: () => port, sendMessage: async () => {} },
      windows: { WINDOW_ID_NONE: -1, onFocusChanged: focus, get: info, getLastFocused: info,
        async update(id) { raised.push(id); foreground(true); } },
      tabs: {
        onUpdated: updated, get: async id => tabInfo(id),
        query: async () => [...pages.keys()].map(tabInfo),
        async update(id) { activate(id); return tabInfo(id); },
        sendMessage: (id, data) => pages.get(id).send(data),
      },
    },
  });
  worker.importScripts = file => run(worker, file);
  run(worker, manifest.background.service_worker);

  let lock = Promise.resolve();
  function open(id, live = true) {
    active ??= id;
    const origin = "https://pathofexile2.com", search = "/trade/search/poe2/league/q" + id;
    const location = { origin, pathname: search + (live ? "/live" : "") };
    const rows = [], incoming = event(), window = target();
    let observe, result;
    class Element {}
    const document = Object.assign(target(), {
      body: { closest: () => null }, visibilityState: id === active ? "visible" : "hidden",
      hasFocus: () => active === id && state.focused,
      querySelectorAll: () => rows,
      querySelector: () => null,
    });
    document.activeElement = document.body;
    function focusElement(element) {
      const previous = document.activeElement;
      if (previous === element) return;
      document.activeElement = element;
      document.emit("focusout", { target: previous, relatedTarget: element });
      document.emit("focusin", { target: element, relatedTarget: previous });
    }

    function createButton(row, disabled, textContent = "Travel to Hideout") {
      const attributes = new Map();
      return Object.assign(new Element(), {
        setAttribute(name, value) { attributes.set(name, value); },
        removeAttribute(name) { attributes.delete(name); },
        hasAttribute: name => attributes.has(name),
        disabled, isConnected: true, textContent,
        closest(selector) { return selector === "button.direct-btn" ? this : selector.startsWith(".resultset") ? row : null; },
        matches() { return this.disabled; },
        getClientRects() { return document.hasFocus() && this.isConnected ? [{}] : []; },
        focus() { focusElement(this); },
        blur() { if (document.activeElement === this) focusElement(document.body); },
        click() {
          clicks.push({ tab: id, row: row.dataset.id, at: now, focused: document.hasFocus() });
          document.emit("click", { target: this, isTrusted: false });
        },
      });
    }
    window.postMessage = data => queueMicrotask(() => window.emit("message", { source: window, origin, data }));
    window.fetch = async url => {
      state.fetches++;
      const snapshot = result;
      return { ok: true, url, clone: () => ({ json: async () => ({ result: snapshot }) }) };
    };
    const page = {
      window, document, rows, search, get url() { return origin + location.pathname; },
      send: data => incoming.message(data),
      configure: (priceLimits = {}, autoClick = false) => page.send({ type: "configure-tab", enabled: true, autoClick, priceLimits }),
      sound() { updated.emit(id, { audible: true }, tabInfo(id)); },
      visibility(visible) {
        document.visibilityState = visible ? "visible" : "hidden";
        document.emit("visibilitychange");
        window.emit(visible ? "focus" : "blur");
      },
      focusElement,
      key(key, code, options = {}) {
        let prevented = false;
        const { type = "keydown", ...fields } = options;
        document.emit(type, {
          key, code, target: document.activeElement, isTrusted: true, repeat: false,
          preventDefault() { prevented = true; }, stopImmediatePropagation() {}, ...fields,
        });
        return prevented;
      },
      navigate(pathname) {
        location.pathname = pathname;
        window.emit("popstate");
      },
      remove(row) {
        const index = rows.indexOf(row);
        if (index < 0) throw new Error("Cannot remove a fixture row that is not on this page");
        rows.splice(index, 1);
        row.isConnected = row.button.isConnected = false;
        row.button.blur();
        observe();
      },
      replaceButton(row, { disabled = false, label = row.button.textContent } = {}) {
        const previous = row.button;
        previous.isConnected = false;
        previous.blur();
        row.button = createButton(row, disabled, label);
        observe();
        return previous;
      },
      async quote(row, amount, currency = "divine") {
        result = [{ id: row.dataset.id, item: { name: "Test", typeLine: "Ring", w: 1, h: 1 },
          listing: { price: amount == null ? null : { amount, currency }, fee: 1, hideout_token: "mock", stash: { x: 2, y: 3 } } }];
        await window.fetch(origin + "/api/trade/fetch/fixture");
        await flush();
      },
      async add(amount, currency, { disabled = false, beforeRow = false, append = false } = {}) {
        const row = { dataset: { id: (++sequence).toString(16).padStart(64, "0") }, isConnected: true,
          matches: () => true, scrollIntoView() {}, contains: el => el === row.button,
          querySelectorAll: selector => selector === "button.direct-btn" ? [row.button] : [] };
        row.button = createButton(row, disabled);
        if (beforeRow) await page.quote(row, amount, currency);
        if (append) rows.push(row);
        else rows.unshift(row);
        observe();
        if (!beforeRow && amount !== undefined) await page.quote(row, amount, currency);
        return row;
      },
      render() { observe(); },
    };
    pages.set(id, page);
    const isolated = vm.createContext({
      ...clock, window, document, location, Element, URL, queueMicrotask,
      MutationObserver: class { constructor(fn) { observe = fn; } observe() {} },
      navigator: { locks: { request(_name, fn) { return lock = lock.then(fn); } } },
      chrome: { storage, runtime: { onMessage: incoming,
        sendMessage: data => messages.message(data, { tab: tabInfo(id), frameId: 0 }) } },
    });
    const main = vm.createContext({ ...clock, window, location, URL });
    for (const entry of manifest.content_scripts) {
      for (const file of entry.js) run(entry.world === "MAIN" ? main : isolated, file);
    }
    return page;
  }
  return { open, advance, foreground, activate, clicks, packets, raised, state,
    get active() { return active; },
    all: enabled => messages.message({ type: "live-tab-settings", enabled }),
    openListing: listing => port.onMessage.emit({ kind: "open-listing", listing }),
    latestFeed: () => packets.findLast(p => p.kind === "feed"),
    setKey: () => storage.local.set({ travelKey: { code: "KeyG", label: "G" } }),
    disconnect: () => port.onDisconnect.emit(),
    overlay: action => vm.runInContext("applyOverlayAction", worker)(action),
  };
}
module.exports = browser;
