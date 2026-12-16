const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const extension = path.join(__dirname, "../extension");
const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
assert.deepEqual(manifest.host_permissions, ["https://pathofexile2.com/*"]);
for (const script of manifest.content_scripts) {
  assert.deepEqual(script.matches, ["https://pathofexile2.com/trade/*"]);
}
const scripts = ["settings.js", "content.js"].map((file) => fs.readFileSync(path.join(extension, file), "utf8"));
const route = "/trade/search/poe2/Conquerors%20of%20Wraeclast/example";
const location = { pathname: route };
const timers = new Map();
const events = new Map();
let sequence = 0;
let observe;
let onMessage;
let onStorage;
let rows = [];
let liveControl = null;
let focused = true;
let windowFocused = true;
let beforePermission;
let tabConfig = { enabled: false, autoClick: false };
let now = 10000;
let lock = Promise.resolve();
const stored = { delays: { minDelay: 250, maxDelay: 250, cooldownSeconds: 0 } };
const notices = [];
const quotes = new Map();
const defaultLimits = { exalted: 20, divine: 20, chaos: 20 };
const document = {
  body: { closest: () => null },
  visibilityState: "visible",
  hasFocus: () => focused,
  addEventListener: (type, cb) => events.set(type, cb),
  querySelector: (selector) => selector === "button.livesearch-btn" ? liveControl : null,
  querySelectorAll: () => rows,
};

const context = vm.createContext({
  location,
  document,
  poeTradeQuotes: quotes,
  Date: { now: () => now },
  navigator: {
    locks: {
      request(_name, callback) {
        const result = lock.then(callback);
        lock = result.catch(() => {});
        return result;
      },
    },
  },
  window: { addEventListener: (type, cb) => events.set(type, cb) },
  MutationObserver: class {
    constructor(callback) { observe = callback; }
    observe() {}
    disconnect() {}
  },
  chrome: {
    runtime: {
      onMessage: { addListener: (cb) => { onMessage = cb; } },
      async sendMessage(message) {
        if (message.type === "get-tab-config") return tabConfig;
        if (message.type === "save-tab-config") {
          tabConfig = { priceLimits: message.priceLimits, enabled: message.enabled, autoClick: message.enabled && message.autoClick };
          return tabConfig;
        }
        if (message.type === "can-auto-click") {
          beforePermission?.();
          return windowFocused && tabConfig.enabled && tabConfig.autoClick;
        }
        notices.push(message);
      },
    },
    storage: {
      onChanged: { addListener: (cb) => { onStorage = cb; } },
      local: {
        async get(defaults) { return { ...defaults, ...stored }; },
        async set(values) { Object.assign(stored, values); },
      },
    },
  },
  setTimeout(callback, delay) {
    timers.set(++sequence, { callback, delay, due: now + delay });
    return sequence;
  },
  clearTimeout: (id) => timers.delete(id),
  queueMicrotask,
});

for (const script of scripts) vm.runInContext(script, context);

function message(type, delays = { minDelay: 250, maxDelay: 250 }, fields = {}) {
  let state;
  onMessage({ ...fields, type, delays }, {}, (value) => { state = value; });
  return state;
}

function status() {
  return new Promise((resolve) => onMessage({ type: "status" }, {}, resolve));
}

function configure(enabled, autoClick = false, range = { minDelay: 250, maxDelay: 250 }) {
  if (autoClick) {
    stored.delays = { ...stored.delays, ...range };
    onStorage({ delays: { newValue: stored.delays } }, "local");
  }
  return new Promise((resolve) => onMessage({ type: "configure-tab", enabled, autoClick, priceLimits: defaultLimits }, {}, resolve));
}

function listing(id, label = "Travel to Hideout") {
  quotes.set(id, { currency: "exalted", amount: 1, receivedAt: now });
  let row;
  const button = {
    textContent: label,
    disabled: false,
    clicks: 0,
    focuses: 0,
    getClientRects: () => [{}],
    matches() { return this.disabled; },
    click() { this.clicks++; },
    closest(selector) {
      if (selector === "button.direct-btn") return this;
      return selector.startsWith(".resultset") ? row : null;
    },
    setAttribute() {},
    removeAttribute() {},
    blur() { if (document.activeElement === this) document.activeElement = null; },
    focus() { this.focuses++; document.activeElement = this; },
  };
  row = {
    dataset: { id }, isConnected: true, button, scrolls: 0,
    scrollIntoView() { this.scrolls++; },
    matches: () => true,
    contains: (element) => element === button,
    querySelectorAll: () => [button],
  };
  return row;
}

async function runTimers() {
  const next = Math.min(...Array.from(timers.values(), ({ due }) => due));
  if (Number.isFinite(next)) await advance(next - now);
}

async function advance(ms) {
  const target = now + ms;
  while (timers.size) {
    const [id, timer] = Array.from(timers).sort((a, b) => a[1].due - b[1].due)[0];
    if (timer.due > target) break;
    now = timer.due;
    timers.delete(id);
    await timer.callback();
  }
  now = target;
}

async function test() {
  assert.equal((await status()).enabled, false);
  const activation = await configure(true);
  assert.equal(activation.enabled, true);
  assert.equal(activation.autoClick, false);
  assert.equal(activation.live, false);
  const outsideLive = listing("outside-live");
  rows = [outsideLive];
  observe();
  assert.equal(timers.size, 0);
  location.pathname += "/live";
  const existing = listing("existing");
  rows = [existing];
  assert.equal((await configure(true, true)).autoClick, true);

  const first = listing("first");
  const second = listing("second", "Direct Whisper");
  rows = [first, second, existing];
  observe();
  assert.deepEqual([...timers.values()].map(({ delay }) => delay), [250]);
  await runTimers();
  assert.equal(first.button.clicks, 1);
  assert.equal(existing.button.clicks, 0);
  assert.equal(second.button.clicks, 0);
  first.button.textContent = "Teleport anyway?";
  second.button.textContent = "Travel to Hideout";
  observe();
  await runTimers();
  assert.equal(first.button.clicks, 2);
  await runTimers();
  assert.equal(second.button.clicks, 1);

  const removed = listing("removed");
  const replaced = listing("first");
  const delayed = listing("delayed");
  delayed.button.disabled = true;
  rows = [replaced, removed, delayed];
  observe();
  assert.equal(timers.size, 1);
  rows = [delayed, replaced];
  delayed.button.disabled = false;
  observe();
  assert.equal(timers.size, 1);
  vm.runInContext("Math.random = () => 0.99999", context);
  onStorage({ delays: { newValue: { minDelay: 100, maxDelay: 350 } } }, "local");
  assert.deepEqual([...timers.values()].map(({ delay }) => delay), [350]);
  await runTimers();
  assert.equal(delayed.button.clicks, 1);
  assert.equal(removed.button.clicks, 0);
  assert.equal(replaced.button.clicks, 0);

  const canceled = listing("canceled");
  rows.unshift(canceled);
  observe();
  assert.equal(timers.size, 1);
  location.pathname = route;
  events.get("popstate")();
  assert.equal(timers.size, 0);
  assert.equal(canceled.button.clicks, 0);
  assert.equal((await status()).live, false);
  assert.equal((await status()).enabled, true);

  location.pathname += "/live";
  assert.equal((await configure(true, true, { minDelay: 0, maxDelay: 0 })).autoClick, true);
  const immediate = listing("immediate");
  rows.unshift(immediate);
  observe();
  assert.deepEqual([...timers.values()].map(({ delay }) => delay), [0]);
  assert.equal((await configure(true)).autoClick, false);
  assert.equal(timers.size, 0);
  assert.equal(immediate.button.clicks, 0);

  assert.equal((await configure(true, true)).autoClick, true);
  const beforeBlur = listing("before-blur");
  rows.unshift(beforeBlur);
  observe();
  assert.equal(timers.size, 1);
  focused = false;
  events.get("blur")();
  assert.equal(timers.size, 0);
  const whileBlurred = listing("while-blurred");
  rows.unshift(whileBlurred);
  observe();
  assert.equal(timers.size, 0);

  // A listing can arrive between the last background scan and the focus event.
  const justBeforeFocus = listing("just-before-focus");
  rows.unshift(justBeforeFocus);
  focused = true;
  events.get("focus")();
  assert.equal(timers.size, 0);
  assert.equal(beforeBlur.button.clicks, 0);
  assert.equal(whileBlurred.button.clicks, 0);
  assert.equal(justBeforeFocus.button.clicks, 0);

  const afterFocus = listing("after-focus");
  rows.unshift(afterFocus);
  observe();
  await runTimers();
  assert.equal(afterFocus.button.clicks, 1);

  const beforeHide = listing("before-hide");
  rows.unshift(beforeHide);
  observe();
  assert.equal(timers.size, 1);
  document.visibilityState = "hidden";
  events.get("visibilitychange")();
  assert.equal(timers.size, 0);
  document.visibilityState = "visible";
  events.get("visibilitychange")();
  assert.equal(beforeHide.button.clicks, 0);

  const atTimeout = listing("at-timeout");
  rows.unshift(atTimeout);
  observe();
  assert.equal(timers.size, 1);
  focused = false;
  await runTimers();
  assert.equal(atTimeout.button.clicks, 0);

  focused = true;
  events.get("focus")();
  const batch = [listing("batch-1"), listing("batch-2"), listing("batch-3")];
  rows.unshift(...batch);
  observe();
  assert.equal(timers.size, 1);
  await advance(249);
  assert.deepEqual(batch.map(({ button }) => button.clicks), [0, 0, 0]);
  await advance(1);
  assert.deepEqual(batch.map(({ button }) => button.clicks), [1, 0, 0]);
  await advance(249);
  assert.deepEqual(batch.map(({ button }) => button.clicks), [1, 0, 0]);
  await advance(251);
  assert.deepEqual(batch.map(({ button }) => button.clicks), [1, 1, 1]);

  stored.delays.cooldownSeconds = 3;
  await advance(3000);
  const limited = [listing("limited-1"), listing("limited-2"), listing("limited-3")];
  rows.unshift(...limited);
  observe();
  await advance(250);
  assert.deepEqual(limited.map(({ button }) => button.clicks), [1, 0, 0]);
  await advance(2999);
  assert.deepEqual(limited.map(({ button }) => button.clicks), [1, 0, 0]);
  await advance(1);
  assert.deepEqual(limited.map(({ button }) => button.clicks), [1, 1, 0]);
  await advance(250);
  rows = rows.filter((row) => row !== limited[2]);
  observe();
  await advance(3000);
  assert.deepEqual(limited.map(({ button }) => button.clicks), [1, 1, 0]);

  await configure(true);
  location.pathname = route;
  observe();
  location.pathname += "/live";
  observe();
  notices.length = 0;
  observe();
  assert.equal(notices.length, 0);
  focused = false;
  document.visibilityState = "hidden";
  const background = listing("background-candidate");
  background.button.disabled = true;
  background.button.getClientRects = () => focused ? [{}] : [];
  rows.unshift(background);
  observe();
  assert.equal(notices.length, 0);
  const foundAt = now;
  await advance(120);
  background.button.disabled = false;
  observe();
  assert.equal(notices.length, 1);
  const notice = notices[0];
  assert.equal(notice.id, "background-candidate");
  assert.equal(notice.foundAt, foundAt);
  assert.equal(timers.size, 0);
  assert.equal(message("listing-ready", undefined, { ...notice, backgroundSelection: true }), true);
  assert.equal(message("show-listing", undefined, { ...notice, backgroundSelection: true }), true);
  assert.equal(background.scrolls, 1);
  assert.equal(background.button.focuses, 0);
  focused = true;
  document.visibilityState = "visible";
  events.get("focus")();
  assert.equal(document.activeElement, background.button);
  const searchField = { closest() { return this; } };
  document.activeElement = searchField;
  assert.equal(message("show-listing", undefined, notice), true);
  assert.equal(document.activeElement, searchField);
  document.activeElement = null;
  assert.equal(message("show-listing", undefined, notice), true);
  assert.equal(document.activeElement, background.button);
  assert.equal(background.button.clicks, 0);
  document.activeElement = searchField;
  assert.equal(message("focus-travel-button"), true);
  assert.equal(document.activeElement, background.button);
  assert.equal(background.button.clicks, 0);
  background.button.disabled = true;
  assert.equal(message("focus-travel-button"), false);
  background.button.disabled = false;
  await advance(60001);
  assert.equal(message("listing-ready", undefined, { id: notice.id, foundAt: notice.foundAt }), false);
  assert.equal(background.button.clicks, 0);

  focused = true;
  document.visibilityState = "visible";
  assert.equal((await configure(true, true)).autoClick, true);
  const pendingPause = listing("queued-before-global-pause");
  rows.unshift(pendingPause);
  observe();
  assert.equal(timers.size, 1);
  stored.pauseUntil = now + 25000;
  onStorage({ pauseUntil: { newValue: stored.pauseUntil } }, "local");
  assert.equal(timers.size, 0);
  const insidePause = listing("global-pause-listing");
  const noticesBeforePause = notices.length;
  rows.unshift(insidePause);
  observe();
  await advance(1000);
  assert.equal(notices.length, noticesBeforePause);
  assert.equal(insidePause.button.clicks + pendingPause.button.clicks, 0);

  stored.pauseUntil = now;
  onStorage({ pauseUntil: { newValue: stored.pauseUntil } }, "local");
  await advance(1);
  const afterResume = listing("after-global-resume");
  rows.unshift(afterResume);
  observe();
  await advance(250);
  assert.equal(afterResume.button.clicks, 1);
  assert.equal(insidePause.button.clicks + pendingPause.button.clicks, 0);

  stored.delays.cooldownSeconds = 0;
  const unfocusedBrowser = listing("browser-window-in-background");
  rows.unshift(unfocusedBrowser);
  observe();
  windowFocused = false;
  await advance(250);
  assert.equal(unfocusedBrowser.button.clicks, 0);
  windowFocused = true;
  const rejected = notices.find(item => item.id === unfocusedBrowser.dataset.id);
  message("show-listing", undefined, { ...rejected, autoEligible: true });
  await advance(300);
  assert.equal(unfocusedBrowser.button.clicks, 0, "delayed selection cannot retry a denied click");

  let permissionChecks = 0;
  const interrupted = listing("lost-focus-during-permission");
  rows.unshift(interrupted);
  observe();
  const interruptedNotice = notices.find(item => item.id === interrupted.dataset.id);
  beforePermission = () => {
    permissionChecks++;
    // The browser may dispatch blur before hasFocus() reflects the change.
    events.get("blur")();
    events.get("focus")();
  };
  await advance(250);
  beforePermission = null;
  assert.equal(permissionChecks, 1);
  message("show-listing", undefined, { ...interruptedNotice, autoEligible: true });
  await advance(500);
  assert.equal(interrupted.button.clicks, 0);

  const canceledByBlur = listing("queued-before-transient-blur");
  rows.unshift(canceledByBlur);
  observe();
  const oldNotice = notices.find(item => item.id === canceledByBlur.dataset.id);
  events.get("blur")();
  events.get("focus")();
  message("show-listing", undefined, { ...oldNotice, autoEligible: true });
  await advance(500);
  assert.equal(canceledByBlur.button.clicks, 0);

  const expired = listing("stale-permission");
  rows.unshift(expired);
  observe();
  beforePermission = () => { permissionChecks++; now += 240; };
  await advance(500);
  beforePermission = null;
  assert.equal(permissionChecks, 2);
  assert.equal(expired.button.clicks, 0);
  await configure(true);
  const firstInTab = listing("first-in-the-active-tab");
  rows.unshift(firstInTab);
  observe();
  assert.equal(document.activeElement, firstInTab.button);
  assert.equal(notices.at(-1).focusedLocally, true);
  const newerInTab = listing("newer-in-the-active-tab");
  rows.unshift(newerInTab);
  observe();
  assert.equal(document.activeElement, newerInTab.button);
  assert.equal(notices.at(-1).focusedLocally, true);
  const keyed = listing("single-key-travel");
  rows.unshift(keyed);
  observe();
  const keyEvent = (overrides = {}, type = "keydown") => {
    let consumed = false;
    events.get(type)({
      key: "g", code: "KeyG", isTrusted: true, target: document.activeElement,
      preventDefault() { consumed = true; }, stopImmediatePropagation() {}, ...overrides,
    });
    return consumed;
  };
  keyed.button.focus();
  assert.equal(keyEvent(), false);
  onStorage({ travelKey: { newValue: { code: "KeyG", label: "G" } } }, "local");
  assert.equal(keyEvent({ ctrlKey: true }), false);
  assert.equal(keyEvent({ key: "Enter", code: "Enter" }), false);
  assert.equal(keyed.button.clicks, 0);
  focused = false;
  assert.equal(keyEvent(), false);
  focused = true;
  document.activeElement = { closest: () => null };
  assert.equal(keyEvent(), false);
  keyed.button.focus();
  assert.equal(keyEvent(), true);
  assert.equal(keyed.button.clicks, 1);
  assert.equal(notices.at(-1).type, "new-listing");
  assert.equal(keyEvent({ repeat: true }), true);
  assert.equal(keyed.button.clicks, 1);
  assert.equal(keyEvent({}, "keyup"), true);
  const afterTravel = listing("newer-after-travel-with-browser-focused");
  rows.unshift(afterTravel);
  observe();
  assert.equal(document.activeElement, afterTravel.button);
  assert.equal(notices.at(-1).focusedLocally, true);
  keyed.button.textContent = "Teleport anyway?";
  observe();
  assert.equal(document.activeElement, keyed.button);
  assert.equal(keyEvent(), true);
  assert.equal(keyed.button.clicks, 2);
  assert.equal(notices.at(-1).type, "release-listing");
  assert.equal(keyEvent({}, "keyup"), true);
  onStorage({ travelKey: { newValue: null } }, "local");
  assert.equal(keyEvent(), false);
  const demanded = listing("manual-in-demand");
  rows.unshift(demanded);
  observe();
  assert.equal(document.activeElement, demanded.button);
  events.get("click")({ isTrusted: true, target: demanded.button });
  assert.equal(notices.at(-1).type, "new-listing");
  demanded.button.textContent = "Teleport anyway?";
  observe();
  assert.equal(document.activeElement, demanded.button);
  assert.equal(demanded.button.focuses, 2);
  assert.equal(demanded.button.clicks, 0);
  assert.equal(notices.at(-1).state, "demand");
  let blockedRepeat = false;
  events.get("keydown")({
    key: "Enter", repeat: true, target: demanded.button,
    preventDefault() { blockedRepeat = true; },
  });
  assert.equal(blockedRepeat, true);
  events.get("click")({ isTrusted: true, target: demanded.button });
  assert.equal(notices.at(-1).type, "release-listing");

  const alreadyVisible = listing("existing-live-row");
  alreadyVisible.querySelector = (selector) => ({
    innerText: selector.includes("item-popup") ? "  Dusk\n Staff  " : "Asking Price: 3 Exalted Orbs",
  });
  rows.unshift(alreadyVisible);
  assert.equal(message("feed-seed"), true);
  const seeded = notices.at(-1);
  assert.equal(seeded.type, "feed-listed");
  assert.equal(seeded.listings[0].name, "Dusk Staff");
  assert.equal(seeded.listings[0].price, "3 Exalted Orbs");
  assert.equal(seeded.listings[0].state, "visible");
  const noticeCount = notices.length;
  observe();
  assert.equal(notices.length, noticeCount);

  const removedFromFeed = (id) => notices.some((notice) => notice.type === "feed-gone" && notice.ids.includes(id));
  alreadyVisible.button.textContent = "";
  observe();
  await advance(599);
  assert.equal(removedFromFeed(alreadyVisible.dataset.id), false);
  await advance(1);
  assert.equal(removedFromFeed(alreadyVisible.dataset.id), true);

  const confirmationRow = listing("briefly-missing");
  confirmationRow.querySelector = alreadyVisible.querySelector;
  rows.unshift(confirmationRow);
  observe();
  events.get("click")({ isTrusted: true, target: confirmationRow.button });
  confirmationRow.button.textContent = "";
  observe();
  await advance(900);
  confirmationRow.button.textContent = "Teleport anyway?";
  observe();
  await advance(1500);
  assert.equal(removedFromFeed(confirmationRow.dataset.id), false);

  liveControl = {
    style: {},
    get textContent() { return location.pathname.endsWith("/live") ? "− Deactivate Live Search" : "+ Activate Live Search"; },
    matches: () => false,
    click() {
      location.pathname = location.pathname.endsWith("/live") ? route : route + "/live";
    },
  };
  const setLive = (live) => new Promise((resolve) =>
    onMessage({ type: "set-live-search", search: route, live }, {}, resolve));
  assert.equal((await setLive(false)).ok, true);
  assert.equal((await status()).live, false);
  const firstLiveResult = listing("first-result-in-same-render-as-live-start");
  firstLiveResult.querySelector = alreadyVisible.querySelector;
  rows.unshift(firstLiveResult);
  assert.equal((await setLive(true)).ok, true);
  assert.equal((await status()).live, true);
  const firstResult = notices.find((notice) => notice.type === "new-listing" && notice.id === firstLiveResult.dataset.id);
  assert.ok(firstResult);
  rows.shift();
  observe();
  assert.equal(removedFromFeed(firstLiveResult.dataset.id), false);
  await advance(100);
  rows.unshift(firstLiveResult);
  observe();
  assert.equal(message("listing-ready", undefined, firstResult), true);
  firstLiveResult.button.isConnected = false;
  firstLiveResult.isConnected = false;
  const replacement = listing(firstLiveResult.dataset.id);
  document.activeElement = document.body;
  rows[0] = replacement;
  observe();
  assert.equal(document.activeElement, replacement.button);

  await advance(5);
  document.activeElement = document.body;
  message("live-sound", undefined, { foundAt: now });
  assert.equal(document.activeElement, document.body, "sound alone cannot focus the previous row");
  const waitingForLayout = listing("waiting-for-layout");
  waitingForLayout.button.getClientRects = () => [];
  rows.unshift(waitingForLayout);
  observe();
  const late = notices.find(item => item.id === waitingForLayout.dataset.id);
  await advance(40);
  waitingForLayout.button.getClientRects = () => [{}];
  await advance(100);
  assert.equal(document.activeElement, waitingForLayout.button, "focus retries without another mutation");
  const newest = listing("freshest-action");
  rows.unshift(newest);
  observe();
  assert.equal(message("show-listing", undefined, late), false);
  assert.equal(document.activeElement, newest.button);
  assert.equal(newest.button.clicks, 0);

  focused = false;
  document.visibilityState = "hidden";
  events.get("visibilitychange")();
  await advance(10);
  const onActivation = listing("ready-before-tab-activation");
  rows.unshift(onActivation);
  observe();
  assert.equal(document.activeElement, newest.button);
  focused = true;
  document.visibilityState = "visible";
  events.get("visibilitychange")();
  assert.equal(document.activeElement, onActivation.button);
  assert.equal(onActivation.button.clicks, 0);

  // A background search can keep a previously focused button in the DOM.
  focused = false;
  document.visibilityState = "hidden";
  events.get("visibilitychange")();
  await advance(180000);
  const fresh = listing("listed-just-now");
  rows.unshift(fresh);
  observe();
  await advance(2000);
  focused = true;
  document.visibilityState = "visible";
  events.get("visibilitychange")();
  assert.equal(document.activeElement === fresh.button, true, "activation left focus on the three-minute-old listing");
  document.activeElement = onActivation.button;
  events.get("focus")();
  assert.equal(document.activeElement === fresh.button, true, "a connected button is not proof of keyboard focus");
  document.activeElement = onActivation.button;
  events.get("focusin")({ target: onActivation.button });
  await Promise.resolve();
  assert.equal(document.activeElement, fresh.button, "late focus restoration must not select the previous listing");
  events.get("pointerdown")({ isTrusted: true });
  document.activeElement = onActivation.button;
  events.get("focusin")({ target: onActivation.button });
  await Promise.resolve();
  assert.equal(document.activeElement, onActivation.button, "respect an explicit choice");
  assert.equal(onActivation.button.clicks + fresh.button.clicks, 0);

  const stillLoading = listing("new-button-loading");
  stillLoading.button.disabled = true;
  rows.unshift(stillLoading);
  observe();
  assert.notEqual(document.activeElement, onActivation.button, "do not leave Enter on an old listing during loading");
  stillLoading.button.disabled = false;
  observe();
  assert.equal(document.activeElement, stillLoading.button);
  assert.equal(stillLoading.button.clicks, 0);

  focused = false;
  document.visibilityState = "hidden";
  events.get("visibilitychange")();
  const waitingForPaint = listing("visible-after-activation");
  waitingForPaint.button.getClientRects = () => [];
  rows.unshift(waitingForPaint);
  // Activate before the mutation observer reports the new row.
  focused = true;
  document.visibilityState = "visible";
  events.get("visibilitychange")();
  assert.notEqual(document.activeElement, stillLoading.button);
  waitingForPaint.button.getClientRects = () => [{}];
  await advance(100);
  assert.equal(document.activeElement, waitingForPaint.button);
  document.activeElement = searchField;
  events.get("focus")();
  assert.equal(document.activeElement, searchField);
  document.activeElement = document.body;

  await checkPrices();

  const bulk = enabled => new Promise(resolve => onMessage({
    type: "configure-tab", liveOnly: true, enabled, autoClick: true,
  }, {}, resolve));
  await configure(true, true);
  assert.equal((await bulk(true)).autoClick, true, "existing auto-click stays unchanged");
  const pendingBulk = listing("before-bulk-disable");
  rows.unshift(pendingBulk);
  observe();
  assert.equal((await bulk(false)).enabled, false);
  await advance(1000);
  assert.equal(pendingBulk.button.clicks, 0);
  assert.equal((await bulk(true)).autoClick, false, "bulk activation uses manual mode");
  location.pathname = route;
  assert.equal((await bulk(false)).error, true, "ignore a tab that left Live Search during the operation");
  assert.equal((await status()).enabled, true);

  await checkBulkLiveTabs();
  await checkAutoSwitch();
  await checkReconnectLiveTabs();
  await checkPerTabConfiguration();
  await checkPopupWithoutCommands();
  location.pathname = route + "/live";
  observe();
  onStorage({ tradeDebugEnabled: { newValue: true } }, "local");
  const diagnosticSearch = { closest: () => true };
  document.activeElement = diagnosticSearch;
  const whileEditing = listing("while-editing");
  rows.unshift(whileEditing);
  observe();
  const editingNotice = notices.find((entry) => entry.type === "new-listing" && entry.id === whileEditing.dataset.id);
  assert.equal(document.activeElement, diagnosticSearch);
  assert.equal(message("show-listing", undefined, editingNotice), true);
  const clickControl = (title) => events.get("click")({
    isTrusted: true, target: { closest: (selector) => selector === "button.direct-btn" ? null : { title } },
  });
  clickControl("Search");
  document.activeElement = document.body;
  events.get("focusout")({ target: diagnosticSearch });
  await Promise.resolve();
  assert.equal(document.activeElement, whileEditing.button);
  clickControl("Refresh");
  events.get("keydown")({ key: "Tab", code: "Tab", isTrusted: true });
  events.get("keydown")({ key: "private typed text", code: "KeyA", isTrusted: true });
  assert.ok(notices.some((entry) => entry.event === "user-control-click" && entry.reason === "search"));
  assert.ok(notices.some((entry) => entry.event === "user-control-click" && entry.reason === "refresh"));
  assert.ok(notices.some((entry) => entry.event === "keydown" && entry.reason === "Tab"));
  assert.equal(JSON.stringify(notices).includes("private typed text"), false);
  document.activeElement = null;
  focused = false;
  events.get("blur")();
  focused = true;
  events.get("focus")();
  const afterUserTabSwitch = listing("after-user-tab-switch");
  rows.unshift(afterUserTabSwitch);
  observe();
  assert.equal(document.activeElement, afterUserTabSwitch.button);
  onStorage({ tradeDebugEnabled: { newValue: false } }, "local");
  const debugCount = notices.filter((entry) => entry.type === "trade-debug").length;
  clickControl("Refresh");
  assert.equal(notices.filter((entry) => entry.type === "trade-debug").length, debugCount);

  await checkDebugLog();
  console.log("Live Search behavior checks passed.");
}

async function checkDebugLog() {
  const values = {};
  const listeners = [];
  let settingsChanged;
  const chrome = {
    runtime: { onMessage: { addListener: (listener) => listeners.push(listener) } },
    storage: {
      local: { async get(defaults) { return defaults; } },
      session: {
        async get(defaults) { return { ...defaults, ...values }; },
        async set(items) { Object.assign(values, items); },
        async remove(key) { delete values[key]; },
      },
      onChanged: { addListener(listener) { settingsChanged = listener; } },
    },
    tabs: {},
    windows: { onFocusChanged: { addListener() {} } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(extension, "background.js"), "utf8"), {
    chrome, setTimeout, clearTimeout,
  });
  const record = () => listeners[0]({ type: "trade-debug", event: "keydown", reason: "Tab" },
    { tab: { id: 8 }, frameId: 0 });
  const call = (type) => new Promise((resolve) => listeners[0]({ type }, {}, resolve));
  await Promise.resolve();
  record();
  assert.equal((await call("trade-debug-read")).length, 0);
  settingsChanged({ tradeDebugEnabled: { newValue: true } }, "local");
  for (let index = 0; index < 1502; index++) record();
  const result = await call("trade-debug-read");
  assert.equal(result.length, 1500);
  assert.equal(result.at(-1).tabId, 8);
  assert.equal(result.at(-1).reason, "Tab");
  record();
  await call("trade-debug-clear");
  assert.equal((await call("trade-debug-read")).length, 0);
}

async function checkPrices() {
  const limits = (priceLimits, autoClick = true) => new Promise(resolve => onMessage({
    type: "configure-tab", enabled: true, autoClick, priceLimits,
  }, {}, resolve));
  const price = (id, currency, amount) => quotes.set(id, { currency, amount, receivedAt: now });
  const add = (id, currency, amount) => {
    const row = listing(id);
    rows.unshift(row);
    if (currency) price(id, currency, amount);
    else quotes.delete(id);
    observe();
    return row.button;
  };
  await limits(defaultLimits, false);
  const manual = add("manual-only", "divine", 20);
  await advance(500);
  assert.equal(document.activeElement, manual);
  await limits(defaultLimits);
  for (const currency of ["exalted", "divine", "chaos"]) {
    for (const amount of [19, 20, 21, 0, -1, 1.5]) {
      const button = add(currency + amount, currency, amount);
      await advance(500);
      assert.equal(button.clicks, Number(amount === 19 || amount === 20), currency + " " + amount);
    }
  }
  assert.equal(manual.clicks, 0);
  await limits({ divine: 20 });
  const skipped = add("blank-limit", "chaos", 1);
  const unknown = add("unsupported", "mirror", 1);
  const unpriced = add("no-price");
  const stale = add("stale-quote", "divine", 1);
  quotes.get("stale-quote").receivedAt = now - 61000;
  const pending = add("price-increased", "divine", 20);
  price("price-increased", "divine", 21);
  await advance(500);
  assert.equal(skipped.clicks + unknown.clicks + unpriced.clicks + stale.clicks + pending.clicks, 0);
  price("no-price", "divine", 20);
  events.get("message")({ source: context.window, origin: location.origin, data: { type: "poe2-overlay-cells" } });
  await advance(500);
  assert.equal(unpriced.clicks, 1, "late price wakes an eligible row");
  const changing = add("price-during-approval", "divine", 20);
  beforePermission = () => price("price-during-approval", "divine", 21);
  await advance(500);
  beforePermission = null;
  assert.equal(changing.clicks, 0);
  const reduced = add("limit-lowered", "divine", 20);
  await limits({ divine: 19 });
  await advance(500);
  assert.equal(reduced.clicks, 0);
}

async function checkPerTabConfiguration() {
  const saved = {};
  const listeners = [];
  let browserFocused = false;
  let changeFocus;
  let onCheck;
  let windowState = "normal";
  const chrome = {
    runtime: { onMessage: { addListener(callback) { listeners.push(callback); } } },
    storage: {
      session: {
        async get(defaults) { return { ...defaults, ...saved }; },
        async set(items) { Object.assign(saved, items); },
      },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: { addListener(fn) { changeFocus = fn; } },
      async get(id) { return { id, focused: browserFocused, state: windowState }; },
    },
    tabs: { async get(id) { return { id, active: id === 4, windowId: 7 }; } },
  };
  let permitted = false;
  let ignoreCheck = false;
  chrome.runtime.connectNative = () => {
    let receive;
    return {
      onMessage: { addListener(fn) { receive = fn; } },
      onDisconnect: { addListener() {} },
      postMessage(message) {
        onCheck?.();
        if (!ignoreCheck) receive({ ...message, allowed: permitted });
      },
    };
  };
  const workerContext = vm.createContext({ chrome, Date, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(path.join(extension, "background.js"), "utf8"), workerContext);
  vm.runInContext(scripts[0], workerContext);
  function call(id, message) {
    return new Promise((resolve) => {
      for (const listener of listeners) listener(message, { tab: { id, windowId: 7 }, frameId: 0 }, resolve);
    });
  }
  assert.equal((await call(4, { type: "get-tab-config" })).enabled, false);
  await call(4, { type: "save-tab-config", enabled: true, autoClick: false });
  assert.equal((await call(4, { type: "get-tab-config" })).autoClick, false);
  assert.equal((await call(5, { type: "get-tab-config" })).enabled, false);
  assert.equal((await call(4, { type: "save-tab-config", enabled: true, autoClick: true })).error, true);
  await call(4, { type: "save-tab-config", enabled: true, autoClick: true, priceLimits: { exalted: 20 } });
  await call(5, { type: "save-tab-config", enabled: true, autoClick: true, priceLimits: defaultLimits });
  assert.equal(await call(4, { type: "can-auto-click", quote: { currency: "exalted", amount: 20 }, foundAt: Date.now() }), false);
  browserFocused = true;
  assert.equal(await call(4, { type: "can-auto-click", quote: { currency: "exalted", amount: 20 }, foundAt: Date.now() }), false);
  permitted = true;
  assert.equal(await call(4, { type: "can-auto-click", quote: { currency: "exalted", amount: 20 }, foundAt: Date.now() }), true);
  assert.equal(await call(5, { type: "can-auto-click", quote: { currency: "exalted", amount: 20 }, foundAt: Date.now() }), false);
  const check = { type: "can-auto-click", quote: { currency: "exalted", amount: 20 }, foundAt: Date.now() };
  assert.equal(await call(4, { ...check, quote: { currency: "exalted", amount: 21 } }), false);
  assert.equal(await call(4, { ...check, quote: { currency: "chaos", amount: 1 } }), false);
  assert.equal(await call(4, { ...check, quote: undefined }), false);
  ignoreCheck = true;
  assert.equal(await call(4, check), false, "missing native response must time out closed");
  ignoreCheck = false;
  windowState = "minimized";
  assert.equal(await call(4, check), false);
  windowState = "normal";
  onCheck = () => changeFocus(-1);
  assert.equal(await call(4, check), false, "window changed while the native verdict was pending");
  onCheck = null;
  changeFocus(7);
  assert.equal(await call(4, check), false, "an old listing cannot cross a window focus change");
  assert.equal(await call(4, { type: "can-auto-click" }), false);
}

async function checkBulkLiveTabs() {
  const base = "https://pathofexile2.com" + route;
  const tabs = [
    { id: 1, windowId: 7, url: base + "/live" },
    { id: 2, windowId: 8, url: base + "/live/?a=1" },
    { id: 3, windowId: 7, url: base },
    { id: 4, windowId: 8, url: base + "/live" },
  ];
  const enabled = new Set([1, 3]);
  const listeners = [];
  const chrome = {
    runtime: { onMessage: { addListener(fn) { listeners.push(fn); } } },
    windows: { onFocusChanged: { addListener() {} } },
    tabs: {
      async query(filter) {
        assert.equal(filter.currentWindow, undefined);
        assert.equal(filter.active, undefined);
        return tabs;
      },
      async sendMessage(id, request) {
        if (id === 4) throw new Error("tab closed");
        if (request.type === "configure-tab") {
          assert.equal(request.liveOnly, true);
          assert.equal(request.autoClick, false);
          assert.equal(request.feedName, undefined);
          if (request.enabled) enabled.add(id);
          else enabled.delete(id);
        }
        return { live: true, enabled: enabled.has(id) };
      },
    },
  };
  const ctx = vm.createContext({ chrome, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(path.join(extension, "background.js"), "utf8"), ctx);
  const run = enabled => new Promise(resolve => {
    for (const handler of listeners) handler({ type: "live-tab-settings", enabled }, {}, result => resolve({ ...result }));
  });
  assert.deepEqual(await run(), { total: 2, enabled: 1, unavailable: 1 });
  assert.deepEqual(await run(true), { total: 2, enabled: 2, unavailable: 1 });
  assert.deepEqual(await run(false), { total: 2, enabled: 0, unavailable: 1 });
  assert.deepEqual([...enabled], [3]);
  tabs.length = 0;
  assert.deepEqual(await run(), { total: 0, enabled: 0, unavailable: 0 });
}

async function checkReconnectLiveTabs() {
  const operations = [];
  let attached = false;
  const chrome = {
    runtime: { onMessage: { addListener() {} } },
    windows: { onFocusChanged: { addListener() {} } },
    tabs: {
      async query(filter) {
        assert.equal(filter.url, "https://pathofexile2.com/trade/*");
        return [{ id: 42 }];
      },
      async sendMessage(id, message) {
        operations.push(message.type);
        assert.equal(id, 42);
        if (!attached) throw new Error("Extension context invalidated.");
        return { live: true, enabled: true };
      },
    },
    scripting: {
      async executeScript(request) {
        operations.push(request.world ?? "ISOLATED");
        assert.equal(request.target.tabId, 42);
        attached = true;
      },
      async insertCSS(request) {
        operations.push(request.files[0]);
      },
    },
  };
  const workerContext = vm.createContext({ chrome });
  vm.runInContext(fs.readFileSync(path.join(extension, "background.js"), "utf8"), workerContext);
  assert.equal(await vm.runInContext("reconnectTradeTabs()", workerContext), 1);
  assert.deepEqual(operations, ["status", "ISOLATED", "MAIN", "trade-focus.css", "status", "feed-seed"]);
  operations.length = 0;
  assert.equal(await vm.runInContext("reconnectTradeTabs(true)", workerContext), 1);
  assert.deepEqual(operations, ["status", "feed-seed"]);
}

async function checkPopupWithoutCommands() {
  const popup = fs.readFileSync(path.join(extension, "popup.js"), "utf8");
  const elements = new Map();
  const storedPrefs = {};
  const requests = [];
  let config = { enabled: false, autoClick: false, live: false };
  const chrome = {
    get commands() { throw new Error("The popup must not query commands"); },
    runtime: {
      async sendMessage(message) {
        assert.equal(message.type, "live-tab-settings");
        if (typeof message.enabled === "boolean") {
          config = { ...config, enabled: message.enabled, autoClick: false };
          return { total: 3, enabled: message.enabled ? 3 : 0, unavailable: 0 };
        }
        return { total: 3, enabled: 1, unavailable: 0 };
      },
    },
    storage: {
      local: { async get(defaults) { return { ...defaults, ...storedPrefs }; }, async set(values) { Object.assign(storedPrefs, values); } },
      session: { async get() { return {}; } },
      onChanged: { addListener() {} },
    },
    tabs: {
      async query() { return [{ id: 8 }]; },
      async sendMessage(id, { type, enabled, autoClick, priceLimits }) {
        requests.push({ id, type });
        if (type === "configure-tab") config = { ...config, enabled, autoClick, priceLimits: priceLimits ?? config.priceLimits };
        return config;
      },
    },
  };
  const popupContext = vm.createContext({
    chrome, clearInterval,
    document: {
      querySelectorAll: () => [],
      querySelector(selector) {
        if (!elements.has(selector)) {
          elements.set(selector, {
            textContent: "",
            checkValidity() { return this.valid !== false; },
            reportValidity() { this.reported = true; return this.checkValidity(); },
            get valueAsNumber() { return Number(this.value); },
            addEventListener(type, cb) { this[type] = cb; },
          });
        }
        return elements.get(selector);
      },
    },
  });
  vm.runInContext(scripts[0], popupContext);
  vm.runInContext(popup, popupContext);
  await new Promise(setImmediate);
  const bind = elements.get("#bind-travel-key");
  const clearKey = elements.get("#clear-travel-key");
  bind.click();
  const record = (key, code, ctrlKey = false) => bind.keydown({
    key, code, ctrlKey, preventDefault() {}, stopPropagation() {},
  });
  await record("Control", "ControlLeft", true);
  assert.equal(storedPrefs.travelKey, undefined);
  await record("F8", "F8");
  assert.equal(storedPrefs.travelKey.code, "F8");
  assert.equal(elements.get("#travel-key-status").textContent, "F8");
  await clearKey.click();
  assert.equal(storedPrefs.travelKey, null);
  assert.equal(typeof elements.get("#overlay-test").click, "function");
  const toggle = elements.get("#toggle");
  const enable = elements.get("#enable-tab");
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, true);
  assert.deepEqual(requests, [{ id: 8, type: "status" }]);
  assert.equal(enable.disabled, false);
  enable.checked = true;
  await enable.change();
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.checked, false);
  const form = elements.get("#settings");
  const disclosure = elements.get("#autoclick-settings");
  form.valid = false;
  toggle.checked = true;
  await toggle.change();
  assert.equal(disclosure.open, true);
  assert.equal(form.reported, true);
  assert.equal(toggle.checked, false);
  assert.equal(requests.length, 2);
  form.valid = true;
  toggle.checked = true;
  await toggle.change();
  assert.equal(toggle.checked, false);
  assert.match(elements.get("#price-status").textContent, /at least one/);
  elements.get("#limit-divine").value = "20";
  toggle.checked = true;
  await toggle.change();
  assert.equal(toggle.checked, true);
  assert.deepEqual({ ...config.priceLimits }, { divine: 20 });
  toggle.checked = false;
  await toggle.change();
  assert.equal(toggle.checked, false);
  assert.deepEqual(requests.map(({ type }) => type),
    ["status", "configure-tab", "configure-tab", "configure-tab"]);
  const prices = elements.get("#prices");
  const save = () => prices.submit({ preventDefault() {} });
  for (const invalid of ["0", "-1", "1.5", "9007199254740992"]) {
    elements.get("#limit-chaos").value = invalid;
    await save();
    assert.equal(requests.length, 4);
    assert.deepEqual({ ...config.priceLimits }, { divine: 20 });
  }
  elements.get("#limit-chaos").value = "5";
  elements.get("#limit-exalted").value = "100";
  await save();
  assert.deepEqual({ ...config.priceLimits }, { divine: 20, chaos: 5, exalted: 100 });
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  await toggle.change();
  assert.equal(toggle.checked, true);
  for (const key of ["chaos", "divine", "exalted"]) elements.get("#limit-" + key).value = "";
  await save();
  assert.deepEqual({ ...config.priceLimits }, {});
  assert.equal(toggle.checked, false);
  const all = elements.get("#toggle-live-tabs");
  config.live = true;
  assert.equal(all.textContent, "Enable all Live Search tabs");
  assert.match(elements.get("#live-tabs-status").textContent, /1 of 3/);
  await all.click();
  assert.equal(all.textContent, "Disable all Live Search tabs");
  assert.equal(enable.checked, true);
  await all.click();
  assert.equal(enable.checked, false);
  assert.equal(toggle.disabled, true);
  assert.match(elements.get("#live-tabs-status").textContent, /0 of 3/);
}

async function checkAutoSwitch() {
  const switches = [];
  const session = Object.fromEntries([1, 2, 3, 4, 5, 6].map((id) => [`trade-tab:${id}`, { enabled: true, autoClick: true }]));
  const profile = { pauseUntil: 0 };
  let browserFocused = false;
  const listeners = [];
  let onFocus;
  let fireTimer;
  let releaseHoldTimer;
  let requestTimeout;
  let duringReadiness;
  let onUpdated;
  let automaticClickEligible;
  let focusedWindowId = 6;
  let onCommand;
  let nativeMessage;
  let storageChanged;
  const nativePackets = [];
  const chrome = {
    runtime: {
      onMessage: { addListener(callback) { listeners.push(callback); } },
      connectNative() {
        return {
          postMessage(command) { nativePackets.push(command); },
          onMessage: { addListener(callback) { nativeMessage = callback; } },
          onDisconnect: { addListener() {} },
        };
      },
    },
    commands: { onCommand: { addListener(callback) { onCommand = callback; } } },
    storage: {
      local: {
        async get(defaults) { return { ...defaults, ...profile }; },
        async set(values) {
          Object.assign(profile, values);
          storageChanged(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), "local");
        },
      },
      onChanged: { addListener(callback) { storageChanged = callback; } },
      session: {
        async get(defaults) { return { ...defaults, ...session }; },
        async set(values) { Object.assign(session, values); },
      },
    },
    tabs: {
      onUpdated: { addListener(fn) { onUpdated = fn; } },
      async query() { return [{ id: 2 }]; },
      async get(id) { return { id, active: id === 2 }; },
      async sendMessage(id, message) {
        switches.push([id, message.type, message.id]);
        if (message.id === "frozen") return new Promise(() => {});
        if (message.id === "candidate-during-next-batch" && message.type === "listing-ready") duringReadiness();
        if (message.type === "show-listing") automaticClickEligible = message.autoEligible;
        return message.id !== "removed";
      },
      async update(id, options) {
        switches.push([id, options.active]);
        return { windowId: 7 };
      },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: { addListener(callback) { onFocus = callback; } },
      async getLastFocused() { return { id: focusedWindowId, focused: browserFocused }; },
      async update(id, options) { switches.push([id, options.focused]); },
    },
  };
  const worker = fs.readFileSync(path.join(extension, "background.js"), "utf8");
  function onListing(message, sender) {
    for (const listener of listeners) listener(message, sender);
  }
  const workerContext = vm.createContext({
    chrome,
    Date: { now: () => now },
    setTimeout(callback, delay) {
      if (delay === 75) { fireTimer = callback; return 1; }
      if (delay === 750) { requestTimeout = callback; return 3; }
      releaseHoldTimer = callback;
      return 2;
    },
    clearTimeout(id) {
      if (id === 2) releaseHoldTimer = null;
      if (id === 3) requestTimeout = null;
    },
  });
  vm.runInContext(worker, workerContext);
  vm.runInContext(fs.readFileSync(path.join(extension, "settings.js"), "utf8"), workerContext);
  onListing({ type: "new-listing", id: "first", foundAt: now - 1 }, { tab: { id: 1 }, frameId: 0 });
  onListing({ type: "new-listing", id: "latest", foundAt: now }, { tab: { id: 2 }, frameId: 0 });
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches, []);
  assert.equal(session.latestListing.id, "latest");

  browserFocused = true;
  onFocus(6);
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches, [[2, "listing-ready", "latest"], [2, true], [2, "show-listing", "latest"]]);
  assert.equal(session.latestListing.shown, true);

  onFocus(7);
  await vm.runInContext("work", workerContext);
  assert.equal(switches.length, 3);

  onListing({ type: "new-listing", id: "local", foundAt: ++now, focusedLocally: true },
    { tab: { id: 2 }, frameId: 0 });
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.equal(session.latestListing.id, "local");
  assert.equal(switches.length, 3);

  now++;
  onListing({ type: "new-listing", id: "removed", foundAt: now }, { tab: { id: 3 }, frameId: 0 });
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.slice(3), [[3, "listing-ready", "removed"]]);

  profile.pauseUntil = now + 25000;
  now++;
  onListing({ type: "new-listing", id: "paused-tab-1", foundAt: now }, { tab: { id: 1 }, frameId: 0 });
  onListing({ type: "new-listing", id: "paused-tab-2", foundAt: now + 1 }, { tab: { id: 2 }, frameId: 0 });
  fireTimer();
  await vm.runInContext("work", workerContext);
  onFocus(6);
  await vm.runInContext("work", workerContext);
  assert.equal(switches.length, 4);

  const duringPause = now;
  profile.pauseUntil = now + 10;
  now = profile.pauseUntil + 1;
  onListing({ type: "new-listing", id: "late-paused-event", foundAt: duringPause }, { tab: { id: 1 }, frameId: 0 });
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.equal(switches.length, 4);
  onListing({ type: "new-listing", id: "new-after-pause", foundAt: now }, { tab: { id: 2 }, frameId: 0 });
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.slice(4), [
    [2, "listing-ready", "new-after-pause"], [2, true], [2, "show-listing", "new-after-pause"],
  ]);
  const count = switches.length;
  await onCommand("focus-travel-button");
  assert.deepEqual(switches.slice(count), [[2, "focus-travel-button", undefined]]);

  const id = "b".repeat(64);
  const sender = { tab: { id: 9 }, frameId: 0 };
  const group = { type: "feed-tab", enabled: true, search: "/rare-staves", title: "Staves", filters: "Rarity rare" };
  onListing({ ...group, live: false }, sender);
  assert.equal(nativePackets.at(-1).tabs[0].live, false);
  assert.equal(nativePackets.at(-1).listings.length, 0);
  nativeMessage({ kind: "feed" });
  onListing({ ...group, live: true }, sender);
  nativeMessage({ kind: "feed" });
  onListing({
    type: "feed-listed",
    listings: [{ id, foundAt: now, name: "Dusk Staff", price: "3 exalted", state: "demand" }],
  }, sender);
  const packet = nativePackets.at(-1);
  assert.equal(packet.kind, "feed");
  assert.equal(packet.listings[0].name, "Dusk Staff");
  assert.equal(packet.tabs[0].title, "Staves");
  browserFocused = false;
  nativeMessage({ kind: "open-listing", listing: packet.listings[0] });
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.slice(-4), [[9, "listing-ready", id], [9, true], [7, true], [9, "show-listing", id]]);
  onListing({ type: "new-listing", id: "arrived-during-hold", foundAt: ++now }, { tab: { id: 3 }, frameId: 0 });
  fireTimer();
  browserFocused = true;
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.at(-1), [9, "show-listing", id]);
  now += 20000;
  releaseHoldTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.at(-1), [3, "show-listing", "arrived-during-hold"]);
  assert.equal(automaticClickEligible, false);
  const otherSender = { tab: { id: 10 }, frameId: 0 };
  const otherGroup = { ...group, search: "/rings", title: "Rings", live: true };
  nativeMessage({ kind: "feed" });
  onListing(otherGroup, otherSender);
  assert.deepEqual(Array.from(nativePackets.at(-1).tabs, ({ tabId }) => tabId), [9, 10]);
  nativeMessage({ kind: "feed" });
  const published = nativePackets.length;
  onListing(otherGroup, otherSender);
  assert.equal(nativePackets.length, published);
  onListing({ ...group, enabled: false }, sender);
  assert.deepEqual(Array.from(nativePackets.at(-1).tabs, ({ tabId }) => tabId), [10]);
  assert.equal(nativePackets.at(-1).listings.length, 0);
  nativeMessage({ kind: "open-listing", listing: packet.listings[0] });
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.at(-1), [3, "show-listing", "arrived-during-hold"]);
  nativeMessage({ kind: "feed" });
  onListing({ ...otherGroup, enabled: false }, otherSender);
  assert.equal(nativePackets.at(-1).tabs.length, 0);

  nativeMessage({ kind: "feed" });
  onListing({ ...group, enabled: true, live: true }, sender);
  onListing(otherGroup, otherSender);
  const postItem = (source, id, foundAt, state = "ready") =>
    onListing({ type: "feed-listed", listings: [{ id, foundAt, state, name: "Test item" }] }, source);
  postItem(sender, id, now, "loading");
  postItem(otherSender, id, now);
  nativeMessage({ kind: "feed" });
  assert.equal(nativePackets.at(-1).listings.length, 2);
  assert.equal(nativePackets.at(-1).listings.find(entry => entry.tabId === 9).state, "loading");
  postItem(sender, id, now);
  nativeMessage({ kind: "feed" });
  assert.equal(nativePackets.at(-1).listings.find(entry => entry.tabId === 9).state, "ready");
  const action = vm.runInContext("applyOverlayAction", workerContext);
  await action({ type: "clear-tab", tabId: 9, search: "/rare-staves" });
  postItem(sender, id, now);
  nativeMessage({ kind: "feed" });
  assert.deepEqual(Array.from(nativePackets.at(-1).listings, ({ tabId }) => tabId), [10]);
  postItem(sender, "c".repeat(64), ++now);
  nativeMessage({ kind: "feed" });
  assert.deepEqual(Array.from(nativePackets.at(-1).listings, ({ tabId }) => tabId), [9, 10]);
  await action({ type: "pause", minutes: 25 });
  nativeMessage({ kind: "feed" });
  assert.equal(nativePackets.at(-1).settings.pauseUntil, now + 25 * 60000);
  const delays = { minDelay: 200, maxDelay: 400, cooldownSeconds: 6 };
  await action({ type: "delays", delays });
  nativeMessage({ kind: "feed" });
  assert.deepEqual(nativePackets.at(-1).settings.delays, delays);
  storageChanged({ pauseUntil: { newValue: 0 } }, "local");
  nativeMessage({ kind: "feed" });
  assert.equal(nativePackets.at(-1).settings.pauseUntil, 0);
  onListing({ type: "feed-gone", ids: ["c".repeat(64)] }, sender);
  nativeMessage({ kind: "feed" });
  assert.deepEqual(Array.from(nativePackets.at(-1).listings, ({ tabId }) => tabId), [10]);

  profile.pauseUntil = 0;
  session["trade-tab:10"] = { enabled: true, autoClick: false };
  for (const focused of [false, true]) {
    browserFocused = focused;
    const before = switches.length;
    const id = focused ? "manual-browser-focused" : "manual-game-focused";
    onListing({ type: "new-listing", id, foundAt: ++now }, otherSender);
    fireTimer();
    await vm.runInContext("work", workerContext);
    assert.deepEqual(switches.slice(before), [[10, "listing-ready", id], [10, true], [10, "show-listing", id]]);
    assert.equal(automaticClickEligible, false);
  }
  const before = switches.length;
  onListing({ type: "new-listing", id: "removed", foundAt: ++now,
    alternatives: [{ id: "available", foundAt: now }] }, otherSender);
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.slice(before), [[10, "listing-ready", "removed"],
    [10, "listing-ready", "available"], [10, true], [10, "show-listing", "available"]]);

  const send = (tabId, id) => onListing({ type: "new-listing", id, foundAt: ++now },
    { tab: { id: tabId }, frameId: 0 });
  for (const id of [1, 2, 3, 4, 5, 6]) session[`trade-tab:${id}`] = { enabled: true, autoClick: false };
  browserFocused = false;
  for (const id of [1, 2, 3, 4, 5]) send(id, `live-tab-${id}`);
  send(6, "frozen");
  fireTimer();
  await new Promise(setImmediate);
  assert.deepEqual(switches.at(-1), [6, "listing-ready", "frozen"]);
  requestTimeout(false);
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.at(-1), [5, "show-listing", "live-tab-5"]);

  duringReadiness = () => send(1, "removed");
  send(4, "candidate-during-next-batch");
  fireTimer();
  await vm.runInContext("work", workerContext);
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.slice(-2), [
    [4, "show-listing", "candidate-during-next-batch"], [1, "listing-ready", "removed"],
  ]);

  session["trade-tab:6"].autoClick = true;
  send(3, "manual-with-auto-in-background");
  send(6, "auto-with-browser-unfocused");
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.at(-1), [3, "show-listing", "manual-with-auto-in-background"]);
  browserFocused = true;
  onFocus(7);
  await vm.runInContext("work", workerContext);
  assert.deepEqual(switches.at(-1), [6, "show-listing", "auto-with-browser-unfocused"]);
  assert.equal(automaticClickEligible, false);

  browserFocused = false;
  const live = { url: "https://pathofexile2.com/trade/search/poe2/league/query/live", active: false };
  const start = switches.length;
  onUpdated(3, { audible: false }, live);
  onUpdated(3, { audible: true }, { ...live, url: live.url.slice(0, -5) });
  onUpdated(42, { audible: true }, live);
  await new Promise(setImmediate);
  assert.equal(switches.length, start);
  onUpdated(3, { audible: true }, live);
  onUpdated(42, { audible: true }, live); // Disabled tabs cannot cancel an enabled sound.
  await new Promise(setImmediate);
  assert.deepEqual(switches.slice(start), [[3, true], [3, "live-sound", undefined]]);
  const afterSound = switches.length;
  profile.pauseUntil = now + 100;
  onUpdated(4, { audible: true }, live);
  await new Promise(setImmediate);
  assert.equal(switches.length, afterSound);
  profile.pauseUntil = 0;
  onUpdated(4, { audible: true }, live);
  onUpdated(5, { audible: true }, live);
  await new Promise(setImmediate);
  assert.deepEqual(switches.at(-1), [5, "live-sound", undefined]);

  now += 2000;
  browserFocused = true;
  focusedWindowId = 7;
  send(6, "crosses-focus-change");
  onFocus(-1);
  onFocus(7);
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.equal(automaticClickEligible, false);
  send(6, "fresh-foreground");
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.equal(automaticClickEligible, true);
  focusedWindowId = 8;
  send(6, "other-browser-window");
  fireTimer();
  await vm.runInContext("work", workerContext);
  assert.equal(automaticClickEligible, false);
}

test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
