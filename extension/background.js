globalThis.importScripts?.("settings.js");

let incoming = [];
let switchTimer = null;
let work = Promise.resolve();
let debugEnabled = false;
let debugWork = Promise.resolve();
let debugBuffer = [];
let debugTimer;
const debugKey = "tradeDebugLog";
chrome.storage?.local?.get({ tradeDebugEnabled: false }).then(({ tradeDebugEnabled }) => {
  debugEnabled = tradeDebugEnabled;
}).catch(() => {});

function logTrade(event, tabId, id, fields = {}) {
  if (!debugEnabled) return;
  debugBuffer.push({ at: Date.now(), event, tabId, listing: id?.slice?.(0, 12), ...fields });
  debugTimer ??= setTimeout(flushTradeLog, 100);
}

function flushTradeLog() {
  if (debugTimer !== undefined) clearTimeout(debugTimer);
  debugTimer = undefined;
  const entries = debugBuffer;
  debugBuffer = [];
  if (!entries.length) return debugWork;
  debugWork = debugWork.then(async () => {
    const stored = await chrome.storage.session.get({ [debugKey]: [] });
    await chrome.storage.session.set({ [debugKey]: [...stored[debugKey], ...entries].slice(-1500) });
  }).catch(() => {});
  return debugWork;
}

chrome.tabs.onActivated?.addListener(({ tabId, windowId }) => logTrade("tab-activated", tabId, null, { windowId }));
const overlayHost = "com.poe2.grid_overlay";
let overlayPort = null;
let lastOverlayRequest = 0;
let listingHold = null;
let holdTimer = null;
let feedSending = false;
let feedDirty = false;
const feedEntries = new Map();
const feedTabs = new Map();
const clearedTabs = new Map();
const clearPrefix = "feed-cleared:";
const profileDefaults = { pauseUntil: 0, delays: globalThis.delayDefaults };
let overlaySettings = profileDefaults;
const defaultTabConfig = { enabled: false, autoClick: false };

chrome.storage?.session?.get(null).then((stored) => {
  for (const [key, cutoff] of Object.entries(stored)) {
    if (!key.startsWith(clearPrefix) || !cutoff || typeof cutoff.search !== "string") continue;
    const tabId = Number(key.slice(clearPrefix.length));
    if (clearedTabs.has(tabId)) continue;
    clearedTabs.set(tabId, cutoff);
    for (const [entryKey, entry] of feedEntries) {
      if (entry.tabId === tabId && feedTabs.get(tabId)?.search === cutoff.search
          && (entry.foundAt <= cutoff.at || entry.seeded)) feedEntries.delete(entryKey);
    }
  }
  if (feedTabs.size) sendFeed();
}).catch(() => {});

chrome.storage?.local?.get(profileDefaults).then((settings) => {
  overlaySettings = settings;
  if (feedTabs.size) sendFeed();
}).catch(() => {});
chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.tradeDebugEnabled) debugEnabled = changes.tradeDebugEnabled.newValue === true;
  if (area !== "local" || !changes.delays && !changes.pauseUntil) return;
  overlaySettings = {
    pauseUntil: changes.pauseUntil ? changes.pauseUntil.newValue ?? 0 : overlaySettings.pauseUntil,
    delays: changes.delays ? changes.delays.newValue ?? profileDefaults.delays : overlaySettings.delays,
  };
  if (feedTabs.size) sendFeed();
});

function configKey(tabId) {
  return `trade-tab:${tabId}`;
}

async function getTabConfig(tabId) {
  const key = configKey(tabId);
  const values = await chrome.storage.session.get({ [key]: defaultTabConfig });
  return values[key];
}

chrome.tabs.onRemoved?.addListener((tabId) => {
  chrome.storage.session.remove([configKey(tabId), clearPrefix + tabId]).catch(() => {});
  clearedTabs.delete(tabId);
  removeFeedTab(tabId);
});

function removeFeedTab(tabId) {
  if (listingHold?.tabId === tabId) releaseListingHold(listingHold);
  if (!feedTabs.delete(tabId)) return;
  for (const [key, entry] of feedEntries) {
    if (entry.tabId === tabId) feedEntries.delete(key);
  }
  sendFeed();
}

chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if (change.url && !change.url.startsWith("https://pathofexile2.com/trade/")) {
    removeFeedTab(tabId);
  }
});

const liveTabUrl = /^https:\/\/pathofexile2\.com\/trade\/search\/poe2\/[^/]+\/[^/]+\/live\/?(?:[?#]|$)/;

// Run in the worker so closing the popup cannot interrupt a bulk change.
async function liveTabSettings(enabled) {
  const tabs = await chrome.tabs.query({ url: "https://pathofexile2.com/trade/search/poe2/*" });
  const targets = tabs.filter(tab => tab.id !== undefined && liveTabUrl.test(tab.url));
  const results = await Promise.all(targets.map(async tab => {
    const request = typeof enabled === "boolean"
      ? { type: "configure-tab", liveOnly: true, enabled, autoClick: false }
      : { type: "status" };
    try {
      const result = await sendListingRequest(tab.id, request);
      if (result?.live && typeof result.enabled === "boolean") return result;
    } catch { /* The tab closed or the extension has not attached yet. */ }
    return null;
  }));
  const available = results.filter(Boolean);
  return {
    total: available.length,
    enabled: available.filter(state => state.enabled).length,
    unavailable: targets.length - available.length,
  };
}

async function reconnectTradeTabs(seedExisting = false) {
  const tabs = await chrome.tabs.query({ url: "https://pathofexile2.com/trade/*", status: "complete" });
  const liveTabs = await Promise.all(tabs.filter((tab) => tab.id !== undefined).map(async (tab) => {
    try {
      try {
        const status = await chrome.tabs.sendMessage(tab.id, { type: "status" });
        if (typeof status?.live === "boolean") {
          if (seedExisting && status.enabled) await chrome.tabs.sendMessage(tab.id, { type: "feed-seed" });
          return status.live && status.enabled;
        }
      } catch {
        // Tabs open during an extension reload have no current content script.
      }
      const target = { tabId: tab.id };
      await chrome.scripting.executeScript({ target, files: ["overlay-bridge.js", "settings.js", "content.js"] });
      await chrome.scripting.executeScript({ target, world: "MAIN", files: ["trade-response.js"] });
      await chrome.scripting.insertCSS({ target, files: ["trade-focus.css"] });
      const { live, enabled } = await chrome.tabs.sendMessage(tab.id, { type: "status" });
      if (live && enabled) await chrome.tabs.sendMessage(tab.id, { type: "feed-seed" });
      return live && enabled;
    } catch (error) {
      if (chrome.runtime.id) console.debug("PoE2 Live Travel: could not reconnect to a trade tab.", error);
    }
  }));
  return liveTabs.filter(Boolean).length;
}

for (const event of [chrome.runtime.onInstalled, chrome.runtime.onStartup]) {
  event?.addListener(() => reconnectTradeTabs().catch(() => {}));
}

const focusChecks = new Map();
let checkSequence = 0;
let focusChangedAt = -1;
let focusGeneration = 0;

function browserForeground() {
  const port = getOverlayPort();
  const requestId = String(++checkSequence);
  const started = Date.now();
  return new Promise((resolve) => {
    const finish = (allowed) => {
      clearTimeout(timer);
      focusChecks.delete(requestId);
      const age = Date.now() - started;
      resolve(allowed === true && age >= 0 && age < 200);
    };
    const timer = setTimeout(() => finish(false), 200);
    focusChecks.set(requestId, finish);
    const browser = globalThis.navigator?.userAgent?.includes("Edg/") ? "msedge" : "chrome";
    port.postMessage({ kind: "foreground", requestId, browser });
  });
}

async function canAutoClick(tabId, windowId, foundAt, quote) {
  const reject = (reason) => {
    logTrade("authorization-denied", tabId, null, { foundAt, reason });
    return false;
  };
  if (!Number.isFinite(foundAt) || foundAt <= focusChangedAt) return reject("listing-predates-window-focus");
  const generation = focusGeneration;
  const [config, tab, browser] = await Promise.all([
    getTabConfig(tabId), chrome.tabs.get(tabId), chrome.windows.get(windowId),
  ]);
  if (!config.enabled || !config.autoClick) return reject("auto-disabled");
  if (!withinPriceLimit(quote, config.priceLimits)) return reject("price-outside-limit");
  if (!tab.active || tab.windowId !== browser.id || browser.focused !== true || browser.state === "minimized") {
    return reject("browser-or-tab-inactive");
  }
  if (generation !== focusGeneration) return reject("window-focus-changed");
  if (!await browserForeground()) return reject("windows-foreground-denied-or-timeout");
  if (generation !== focusGeneration) return reject("window-focus-changed");
  return true;
}

function getOverlayPort() {
  if (overlayPort) return overlayPort;
  const port = chrome.runtime.connectNative(overlayHost);
  overlayPort = port;
  port.onMessage.addListener((result) => {
    if (result.kind === "foreground" && port === overlayPort) {
      focusChecks.get(result.requestId)?.(result.allowed);
    } else if (result.kind === "mark" && result.startedAt === lastOverlayRequest) {
      recordOverlay(result.delivered
        ? "The overlay received the listing coordinates."
        : "The overlay rejected the coordinates. Check the connection and grid calibration.");
    } else if (result.kind === "feed") {
      feedSending = false;
      if (feedDirty) sendFeed();
    } else if (result.kind === "open-listing") {
      enqueue(() => openFromFeed(result.listing));
    } else if (result.kind === "overlay-action" && port === overlayPort) {
      handleOverlayAction(port, result.action);
    }
  });
  port.onDisconnect.addListener(() => {
    if (overlayPort !== port) return;
    overlayPort = null;
    for (const finish of focusChecks.values()) finish(false);
    feedSending = false;
    if (chrome.runtime.lastError) recordOverlay("The browser lost its connection to the overlay.");
  });
  return port;
}

function sendFeed() {
  feedDirty = true;
  if (feedSending) return;
  const cutoff = Date.now() - 60000;
  const tabs = Array.from(feedTabs.values()).sort((a, b) => a.tabId - b.tabId).slice(0, 100);
  const included = new Set(tabs.map(({ tabId }) => tabId));
  const listings = Array.from(feedEntries.values())
    .filter(({ tabId, foundAt, state }) => included.has(tabId) && foundAt >= cutoff && state !== "gone")
    .sort((a, b) => b.foundAt - a.foundAt).slice(0, 40);
  try {
    const browser = globalThis.navigator?.userAgent?.includes("Edg/") ? "msedge" : "chrome";
    getOverlayPort().postMessage({ kind: "feed", tabs, listings, browser, settings: overlaySettings });
    feedSending = true;
    feedDirty = false;
  } catch {
    overlayPort = null;
  }
}

// Republish active tabs when the companion starts after the extension.
globalThis.setInterval?.(() => { if (feedTabs.size || feedDirty) sendFeed(); }, 5000);

function queueFeed(entry) {
  const key = `${entry.tabId}:${entry.id}`;
  feedEntries.set(key, entry);
  while (feedEntries.size > 120) feedEntries.delete(feedEntries.keys().next().value);
}

function changeFeedState(tabId, id, state) {
  const entry = feedEntries.get(`${tabId}:${id}`);
  if (entry && entry.state !== state) queueFeed({ ...entry, state });
}

async function handleOverlayAction(port, action) {
  if (typeof action?.requestId !== "string") return;
  let error;
  try { await applyOverlayAction(action); }
  catch (failure) { error = failure.message || "Could not apply the setting."; }
  try { port.postMessage({ kind: "control-result", requestId: action.requestId, error }); }
  catch { /* The companion can reconnect and read the current state. */ }
}

async function applyOverlayAction(action) {
  if (action.type === "pause") {
    if (![0, 25, 50, 120].includes(action.minutes)) throw new Error("Invalid pause duration.");
    await chrome.storage.local.set({ pauseUntil: action.minutes ? Date.now() + action.minutes * 60000 : 0 });
    return;
  }
  if (action.type === "delays") {
    const { delays } = action;
    if (!delays || !validDelayRange(delays) || !validCooldown(delays.cooldownSeconds)) {
      throw new Error("Check the delay range and cooldown.");
    }
    await chrome.storage.local.set({ delays });
    return;
  }
  const tab = feedTabs.get(action.tabId);
  if (!tab || tab.search !== action.search) throw new Error("This trade tab has changed or closed.");
  if (action.type === "clear-tab") {
    const cutoff = { search: tab.search, at: Date.now() };
    clearedTabs.set(tab.tabId, cutoff);
    for (const [key, entry] of feedEntries) {
      if (entry.tabId === tab.tabId) feedEntries.delete(key);
    }
    sendFeed();
    await chrome.storage.session.set({ [clearPrefix + tab.tabId]: cutoff });
  } else if (action.type === "live-search") {
    const result = await chrome.tabs.sendMessage(tab.tabId,
      { type: "set-live-search", search: tab.search, live: action.live === true });
    if (!result?.ok) throw new Error("Live Search could not change. Check the trade page.");
  } else if (action.type === "tab-config") {
    const config = await getTabConfig(tab.tabId);
    const { enabled = config.enabled, autoClick = config.autoClick, feedName = config.feedName } = action;
    const priceLimits = normalizePriceLimits(action.priceLimits ?? config.priceLimits);
    if (enabled && autoClick && !Object.keys(priceLimits).length) {
      throw new Error("Set a maximum for at least one currency.");
    }
    const result = await chrome.tabs.sendMessage(tab.tabId,
      { type: "configure-tab", search: tab.search, enabled, autoClick, feedName, priceLimits });
    if (!result || result.error) throw new Error("Could not save this trade tab's settings.");
  } else {
    throw new Error("Unknown overlay action.");
  }
}

async function openFromFeed(listing) {
  if (!listing) return;
  const entry = feedEntries.get(`${listing.tabId}:${listing.id}`);
  if (!feedTabs.get(listing.tabId)?.live || !entry || ["gone", "loading"].includes(entry.state)
      || entry.foundAt !== listing.foundAt
      || Date.now() - entry.foundAt > 60000) return;
  const request = { id: entry.id, foundAt: entry.foundAt, manual: true };
  try {
    if (!await sendListingRequest(entry.tabId, { ...request, type: "listing-ready" })) {
      changeFeedState(entry.tabId, entry.id, "gone");
      sendFeed();
      return;
    }
    if (entry.state === "demand") holdListing(entry.tabId, entry.id, Date.now() + 20000);
    const tab = await chrome.tabs.update(entry.tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    if (await sendListingRequest(entry.tabId, { ...request, type: "show-listing" })) return;
  } catch {
    // The tab or listing may have closed between validation and activation.
  }
  if (listingHold?.tabId === entry.tabId && listingHold.id === entry.id) releaseListingHold(listingHold);
  changeFeedState(entry.tabId, entry.id, "gone");
  sendFeed();
}

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== "focus-travel-button") return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id !== undefined) await chrome.tabs.sendMessage(tab.id, { type: "focus-travel-button" });
  } catch {
    // The active tab may not be a trade page.
  }
});

function recordOverlay(state) {
  chrome.storage.session.set({ overlayDelivery: state }).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!sender.tab && message.type === "trade-debug-read") {
    flushTradeLog().then(() => chrome.storage.session.get({ [debugKey]: [] }))
      .then((stored) => reply(stored[debugKey]), () => reply(null));
    return true;
  }
  if (!sender.tab && message.type === "trade-debug-clear") {
    if (debugTimer !== undefined) clearTimeout(debugTimer);
    debugTimer = undefined;
    debugBuffer = [];
    debugWork = debugWork.then(() => chrome.storage.session.remove(debugKey)).catch(() => {});
    debugWork.then(() => reply(true));
    return true;
  }
  if (sender.tab && sender.frameId === 0) {
    const tabId = sender.tab.id;
    if (message.type === "trade-debug") {
      logTrade(String(message.event).slice(0, 60), tabId, message.id, {
        reason: typeof message.reason === "string" ? message.reason.slice(0, 60) : undefined,
        delay: Number.isFinite(message.delay) ? message.delay : undefined,
      });
      return;
    } else if (message.type === "feed-tab") {
      if (message.available === false || message.available !== true && !message.enabled) {
        removeFeedTab(tabId);
        return;
      }
      if (typeof message.search !== "string") return;
      const { search, live } = message;
      const previous = feedTabs.get(tabId);
      const tab = {
        tabId, search, live: live === true, enabled: message.enabled === true, autoClick: message.autoClick === true,
        priceLimits: normalizePriceLimits(message.priceLimits),
        canLive: message.canLive === true, feedName: typeof message.feedName === "string" ? message.feedName.slice(0, 64) : "",
        title: typeof message.title === "string" ? message.title.slice(0, 64) : "",
        filters: typeof message.filters === "string" ? message.filters.slice(0, 600) : "",
      };
      const needsSync = tab.enabled && tab.live && (!previous?.enabled || !previous.live || previous.search !== search);
      if (JSON.stringify(previous) === JSON.stringify(tab)) {
        reply?.({ needsSync: false });
        return;
      }
      if (previous?.search !== search || !live || !tab.enabled) {
        for (const [key, entry] of feedEntries) {
          if (entry.tabId === tabId) feedEntries.delete(key);
        }
      }
      feedTabs.set(tabId, tab);
      reply?.({ needsSync });
      chrome.runtime.sendMessage?.({ type: "trade-tab-status", tab })?.catch(() => {});
      sendFeed();
    } else if (message.type === "feed-listed" && feedTabs.get(tabId)?.live && feedTabs.get(tabId).enabled
        && Array.isArray(message.listings)) {
      const cleared = clearedTabs.get(tabId);
      for (const entry of message.listings.slice(0, 40)) {
        if (typeof entry?.id !== "string" || !/^[a-f0-9]{64}$/i.test(entry.id)
            || !Number.isFinite(entry.foundAt) || typeof entry.name !== "string") continue;
        if (cleared?.search === feedTabs.get(tabId).search
            && (entry.foundAt <= cleared.at || entry.seeded || entry.state === "visible")) continue;
        const key = `${tabId}:${entry.id}`;
        const previous = feedEntries.get(key);
        queueFeed({
          tabId, id: entry.id, foundAt: entry.foundAt, name: entry.name.slice(0, 160),
          price: typeof entry.price === "string" ? entry.price.slice(0, 60) : "",
          fee: typeof entry.fee === "string" ? entry.fee.slice(0, 25) : undefined,
          card: entry.card,
          seeded: entry.seeded === true || entry.state === "visible",
          stats: typeof entry.stats === "string" ? entry.stats.slice(0, 180) : undefined,
          state: previous?.foundAt === entry.foundAt && ["gone", "demand", "visible"].includes(previous.state)
            ? previous.state : ["demand", "visible", "loading"].includes(entry.state) ? entry.state : "ready",
        });
      }
      sendFeed();
    } else if (message.type === "feed-gone" && Array.isArray(message.ids)) {
      for (const id of message.ids.slice(0, 120)) changeFeedState(tabId, id, "gone");
      sendFeed();
    } else if (message.type === "feed-status" && ["demand", "gone"].includes(message.state)) {
      changeFeedState(tabId, message.id, message.state);
      sendFeed();
    } else if (message.type === "hold-listing" && Number.isFinite(message.until)) {
      holdListing(tabId, message.id, message.until);
    } else if (message.type === "release-listing" && listingHold?.tabId === tabId
        && listingHold.id === message.id) {
      releaseListingHold(listingHold);
    }
  }
  if ((message.type === "overlay-mark" || message.type === "overlay-clear")
      && sender.tab && sender.frameId === 0) {
    logTrade(message.type, sender.tab.id);
    if (message.startedAt < lastOverlayRequest) return;
    lastOverlayRequest = message.startedAt;
    try {
      if (message.type === "overlay-clear") {
        recordOverlay("The loaded listing data has no grid coordinates.");
        overlayPort?.postMessage({ kind: "clear", startedAt: message.startedAt });
      } else {
        const { x, y, w, h, startedAt } = message;
        recordOverlay("Coordinates found. Waiting for the overlay.");
        const price = typeof message.price === "string" && message.price.length <= 60 ? message.price : "";
        getOverlayPort().postMessage({ kind: "mark", x, y, w, h, startedAt, price });
      }
    } catch {
      overlayPort = null;
      recordOverlay("Could not send coordinates to the overlay.");
    }
    return;
  }
  if (message.type !== "new-listing" || !sender.tab || sender.frameId !== 0
      || typeof message.id !== "string" || !Number.isFinite(message.foundAt)) return;

  const alternatives = Array.isArray(message.alternatives) ? message.alternatives.slice(0, 7) : [];
  logTrade("listing-queued", sender.tab.id, message.id, { foundAt: message.foundAt, alternatives: alternatives.length });
  for (const candidate of [...alternatives.reverse(), message]) {
    if (typeof candidate?.id !== "string" || !Number.isFinite(candidate.foundAt)) continue;
    incoming.unshift({ tabId: sender.tab.id, id: candidate.id, foundAt: candidate.foundAt,
      shown: candidate.focusedLocally === true });
  }
  incoming.sort((a, b) => b.foundAt - a.foundAt);
  incoming.length = Math.min(incoming.length, 32);
  if (switchTimer !== null) return;
  switchTimer = setTimeout(() => {
    const batch = incoming;
    incoming = [];
    switchTimer = null;
    enqueue(() => selectListing(batch));
  }, 75);
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.tab && sender.frameId === 0) {
    const tabId = sender.tab.id;
    if (message.type === "get-tab-config") {
      getTabConfig(tabId).then(reply).catch(() => reply(defaultTabConfig));
      return true;
    }
    if (message.type === "save-tab-config") {
      const priceLimits = normalizePriceLimits(message.priceLimits);
      if (message.enabled && message.autoClick && !Object.keys(priceLimits).length) {
        reply({ error: true });
        return;
      }
      const config = {
        priceLimits,
        enabled: message.enabled === true,
        autoClick: message.enabled === true && message.autoClick === true,
        feedName: typeof message.feedName === "string" ? message.feedName.trim().slice(0, 64) : "",
      };
      chrome.storage.session.set({ [configKey(tabId)]: config }).then(() => reply(config))
        .catch(() => reply({ error: true }));
      return true;
    }
    if (message.type === "can-auto-click") {
      canAutoClick(tabId, sender.tab.windowId, message.foundAt, message.quote).then(reply, () => reply(false));
      return true;
    }
  }
  if (message.type === "live-tab-settings" && !sender.tab) {
    liveTabSettings(message.enabled).then(reply, () => reply({ error: true }));
    return true;
  }
  if (message.type === "reconnect-trade-tabs" && !sender.tab) {
    reconnectTradeTabs(true).then((count) => reply({ count })).catch(() => reply({ error: true }));
    return true;
  }
  if ((message.type !== "overlay-test" && message.type !== "overlay-demo") || sender.tab) return;
  const command = message.type === "overlay-demo"
    ? { kind: "mark", price: "20 divine", x: 4, y: 8, w: 1, h: 4, startedAt: Date.now() }
    : { kind: "ping" };
  chrome.runtime.sendNativeMessage(overlayHost, command, (result) => {
    const error = chrome.runtime.lastError;
    reply({
      connected: !error && result?.ok === true,
      calibrated: result?.calibrated === true,
      delivered: result?.delivered === true,
    });
  });
  return true;
});

// Wake a background live search before its result rows finish rendering.
let lastSound = 0;
let soundTarget = null;
chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
  if (change.audible !== true || !liveTabUrl.test(tab.url)) return;
  const sequence = ++lastSound;
  const foundAt = Date.now();
  logTrade("live-sound", tabId);
  (async () => {
    const config = await getTabConfig(tabId);
    if (!config.enabled || !await mayShow({ foundAt })) return;
    // Only an eligible sound can supersede an earlier one.
    if (sequence <= (soundTarget?.sequence ?? 0) || holdingListing() || Date.now() - foundAt > 1500) return;
    soundTarget = { tabId, foundAt, sequence };
    if (!tab.active) await chrome.tabs.update(tabId, { active: true });
    if (sequence === soundTarget?.sequence) await sendListingRequest(tabId, { type: "live-sound", foundAt });
  })().catch(() => {});
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  focusGeneration++;
  focusChangedAt = Date.now();
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  enqueue(() => resumeLatest(false));
});

function enqueue(task) {
  work = work.then(task).catch((error) => console.warn("PoE2 Live Travel: could not show listing.", error));
}

async function mayShow(candidate) {
  const { pauseUntil } = await chrome.storage.local.get({ pauseUntil: 0 });
  return Date.now() >= pauseUntil && candidate.foundAt >= pauseUntil;
}

function holdingListing() {
  return listingHold && Date.now() < listingHold.until;
}

function holdListing(tabId, id, until) {
  if (holdTimer !== null) clearTimeout(holdTimer);
  const hold = { tabId, id, until: Math.min(until, Date.now() + 20000) };
  listingHold = hold;
  holdTimer = setTimeout(() => releaseListingHold(hold), Math.max(0, hold.until - Date.now()));
}

function releaseListingHold(hold) {
  if (listingHold !== hold) return;
  clearTimeout(holdTimer);
  holdTimer = null;
  listingHold = null;
  enqueue(() => resumeLatest(false));
}

async function resumeLatest(allowAutoClick = true) {
  await selectListing([], allowAutoClick);
}

async function selectListing(batch, allowAutoClick = true) {
  const { latestListing, lastShownListing, pendingListings } = await chrome.storage.session.get({
    latestListing: null, lastShownListing: null, pendingListings: [],
  });
  const lastShown = latestListing?.shown ? latestListing : lastShownListing;
  const unique = new Map();
  for (const candidate of [...batch, ...pendingListings]) {
    const key = `${candidate.tabId}:${candidate.id}:${candidate.foundAt}`;
    if (!unique.has(key) && (!lastShown || candidate.foundAt >= lastShown.foundAt)
        && Date.now() - candidate.foundAt <= 60000) unique.set(key, candidate);
  }
  const candidates = Array.from(unique.values()).sort((a, b) => b.foundAt - a.foundAt).slice(0, 32);
  const deferred = [];
  for (const candidate of candidates) {
    const result = await showLatestListing(candidate, allowAutoClick);
    logTrade("selection-result", candidate.tabId, candidate.id, { result });
    if (result === "unavailable") continue;
    if (result === "deferred") {
      deferred.push(candidate);
      continue;
    }
    const shown = { ...candidate, shown: true };
    await chrome.storage.session.set({
      latestListing: shown, lastShownListing: shown, pendingListings: deferred,
    });
    return;
  }
  if (batch.length || pendingListings.length) {
    await chrome.storage.session.set({
      latestListing: deferred.length ? { ...deferred[0], shown: false } : lastShown,
      pendingListings: deferred,
    });
  }
}

async function sendListingRequest(tabId, request) {
  let timeout;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, request, { frameId: 0 }),
      new Promise((resolve) => {
        timeout = setTimeout(() => {
          logTrade("request-timeout", tabId, request.id, { request: request.type });
          resolve(false);
        }, 750);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function showLatestListing(candidate, allowAutoClick = true) {
  const result = (outcome, reason) => {
    logTrade("selection-check", candidate.tabId, candidate.id, { reason });
    return outcome;
  };
  if (Date.now() - candidate.foundAt > 60000) return result("unavailable", "expired");
  if (!await mayShow(candidate)) return result("unavailable", "paused");

  try {
    const config = await getTabConfig(candidate.tabId);
    if (!config.enabled) return result("unavailable", "disabled");
    if (holdingListing()) return result("deferred", "demand-hold");
    if (candidate.shown && (await chrome.tabs.get(candidate.tabId)).active) return "shown";
    let browserWindow = config.autoClick ? await chrome.windows.getLastFocused() : null;
    if (browserWindow && candidate.receivedWhileFocused === undefined) {
      candidate.receivedWhileFocused = browserWindow.focused;
    }
    if (browserWindow?.focused === false) return result("deferred", "browser-background");
    const request = { id: candidate.id, foundAt: candidate.foundAt };
    const ready = await sendListingRequest(candidate.tabId, { ...request, type: "listing-ready" });
    if (!ready) return "unavailable";

    const currentConfig = await getTabConfig(candidate.tabId);
    if (!currentConfig.enabled || currentConfig.autoClick !== config.autoClick) return "unavailable";
    if (browserWindow) browserWindow = await chrome.windows.getLastFocused();
    if (!await mayShow(candidate)) return "unavailable";
    if (browserWindow?.focused === false || holdingListing()) return "deferred";
    // A slow readiness reply must not undo a newer sound switch.
    if (soundTarget && soundTarget.tabId !== candidate.tabId && candidate.foundAt <= soundTarget.foundAt
        && Date.now() - soundTarget.foundAt < 1500) return "unavailable";
    const tab = await chrome.tabs.update(candidate.tabId, { active: true });
    if (!tab) return "unavailable";

    if (!await mayShow(candidate)) return "unavailable";
    if (holdingListing()) return "deferred";
    const shown = await sendListingRequest(candidate.tabId, {
      ...request, type: "show-listing",
      autoEligible: config.autoClick && browserWindow?.id === tab.windowId && allowAutoClick
        && candidate.foundAt > focusChangedAt && candidate.receivedWhileFocused === true,
    });
    return shown ? "shown" : "unavailable";
  } catch {
    return "unavailable";
  }
}
