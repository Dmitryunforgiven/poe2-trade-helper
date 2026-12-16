const form = document.querySelector("#settings");
const autoclickSettings = document.querySelector("#autoclick-settings");
const fields = document.querySelector("#fields");
const minimum = document.querySelector("#minimum");
const maximum = document.querySelector("#maximum");
const cooldown = document.querySelector("#cooldown");
const enableTab = document.querySelector("#enable-tab");
const toggle = document.querySelector("#toggle");
const tabStatus = document.querySelector("#tab-status");
const saveStatus = document.querySelector("#save-status");
const feedName = document.querySelector("#feed-name");
const saveFeedName = document.querySelector("#save-feed-name");
let tabId;
let tabState = null;

const liveTabsButton = document.querySelector("#toggle-live-tabs");
const liveTabsStatus = document.querySelector("#live-tabs-status");
let enableAll = true;
let changingAll = false;
let liveRevision = 0;

async function refreshLiveTabs(enabled) {
  const revision = ++liveRevision;
  liveTabsButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "live-tab-settings", enabled });
    if (revision !== liveRevision) return;
    if (!result || result.error) throw new Error();
    enableAll = !result.total || result.enabled < result.total;
    liveTabsButton.textContent = enableAll ? "Enable all Live Search tabs" : "Disable all Live Search tabs";
    liveTabsButton.disabled = !result.total;
    liveTabsStatus.textContent = result.total
      ? result.enabled + " of " + result.total + " enabled across all windows."
      : result.unavailable ? "" : "No open Live Search tabs.";
    if (result.unavailable) liveTabsStatus.textContent += " Unavailable tabs: " + result.unavailable + ". Try Reconnect trade tabs.";
  } catch {
    if (revision === liveRevision) liveTabsStatus.textContent = "Could not check Live Search tabs. Reopen this menu.";
  }
}

liveTabsButton.addEventListener("click", async () => {
  changingAll = true;
  lockToggles();
  liveTabsStatus.textContent = "Updating Live Search tabs…";
  try {
    await refreshLiveTabs(enableAll);
    if (tabState) showStatus(await send("status"));
  } catch {
    tabState = null;
    tabStatus.textContent = "Reopen the menu to check this tab.";
  } finally {
    changingAll = false;
    updateToggles();
  }
});

refreshLiveTabs();

function initializePause() {
  const presets = Array.from(document.querySelectorAll("[data-pause-minutes]"));
  const cancel = document.querySelector("#pause-cancel");
  const status = document.querySelector("#pause-status");
  const time = document.querySelector("#pause-time");
  const error = document.querySelector("#pause-error");
  let until = 0;
  let timer;

  function render() {
    const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    const paused = seconds > 0;
    status.textContent = paused ? "Automation is paused across all tabs" : "Pause automation across all tabs";
    time.hidden = !paused;
    cancel.hidden = !paused;
    if (paused) {
      time.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    } else {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function showPause(value) {
    until = value;
    render();
    if (until > Date.now() && timer === undefined) timer = setInterval(render, 250);
  }

  async function setPause(minutes) {
    error.textContent = "";
    for (const button of [...presets, cancel]) button.disabled = true;
    try {
      const resumeAt = Date.now() + minutes * 60000;
      await chrome.storage.local.set({ pauseUntil: resumeAt });
      showPause(resumeAt);
    } catch {
      error.textContent = "Could not change the pause.";
    } finally {
      for (const button of [...presets, cancel]) button.disabled = false;
    }
  }

  for (const button of presets) {
    button.addEventListener("click", () => setPause(Number(button.dataset.pauseMinutes)));
  }
  cancel.addEventListener("click", () => setPause(0));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.pauseUntil) showPause(changes.pauseUntil.newValue ?? 0);
  });
  chrome.storage.local.get({ pauseUntil: 0 }).then(({ pauseUntil }) => showPause(pauseUntil))
    .catch(() => { error.textContent = "Could not load the pause state."; });
}

initializePause();

function initializeTravelKey() {
  const bind = document.querySelector("#bind-travel-key");
  const clear = document.querySelector("#clear-travel-key");
  const status = document.querySelector("#travel-key-status");
  let binding = null;
  let recording = false;
  let saving = false;
  let pendingRelease = "";

  function render() {
    bind.textContent = recording ? "Press a key…" : binding ? "Change key" : "Set key";
    clear.disabled = saving || !binding;
    status.textContent = recording ? "Waiting for a single key" : binding?.label ?? "Enter only";
  }

  async function save(next) {
    recording = false;
    saving = true;
    render();
    try {
      await chrome.storage.local.set({ travelKey: next });
      binding = next;
    } catch {
      status.textContent = "Could not save the key.";
      return;
    } finally {
      saving = false;
      clear.disabled = !binding;
    }
    render();
  }

  bind.addEventListener("click", () => {
    if (saving) return;
    recording = true;
    render();
  });
  bind.addEventListener("blur", () => {
    if (!recording) return;
    recording = false;
    render();
  });
  bind.addEventListener("keydown", async (event) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const next = travelKeyFromEvent(event);
    if (next) {
      pendingRelease = event.code;
      await save(next);
    }
  });
  bind.addEventListener("keyup", (event) => {
    if (!pendingRelease || event.code !== pendingRelease) return;
    pendingRelease = "";
    event.preventDefault();
    event.stopPropagation();
  });
  clear.addEventListener("click", () => save(null));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.travelKey) return;
    binding = normalizeTravelKey(changes.travelKey.newValue);
    render();
  });
  chrome.storage.local.get({ travelKey: null }).then(({ travelKey }) => {
    binding = normalizeTravelKey(travelKey);
    bind.disabled = false;
    render();
  }).catch(() => { status.textContent = "Could not load the key."; });
}

initializeTravelKey();

async function send(type, data) {
  const result = await chrome.tabs.sendMessage(tabId, { type, ...data });
  if (!result || result.error) throw new Error("The trade tab did not accept the setting.");
  return result;
}

const priceForm = document.querySelector("#prices");
const priceFields = document.querySelector("#price-fields");
const priceStatus = document.querySelector("#price-status");
const priceInputs = tradeCurrencies.map(key => document.querySelector("#limit-" + key));
let priceEdited = false;

function readLimits() {
  if (!priceForm.reportValidity()) return null;
  const limits = {};
  for (const [index, input] of priceInputs.entries()) {
    if (!input.value) continue;
    if (!Number.isSafeInteger(input.valueAsNumber) || input.valueAsNumber < 1) {
      priceStatus.textContent = "Enter positive whole numbers only.";
      return null;
    }
    limits[tradeCurrencies[index]] = input.valueAsNumber;
  }
  return limits;
}

priceForm.addEventListener("input", () => {
  priceEdited = true;
  priceStatus.textContent = "Unsaved changes. Saved limits still apply.";
});

async function applyLimits(autoClick, limits) {
  const state = await send("configure-tab", {
    enabled: tabState.enabled, autoClick, priceLimits: limits,
  });
  priceEdited = false;
  showStatus(state);
  priceStatus.textContent = Object.keys(limits).length ? "Limits saved for this tab." : "Limits cleared. Auto-teleport is off.";
}

priceForm.addEventListener("submit", async event => {
  event.preventDefault();
  const limits = readLimits();
  if (!tabState || !limits) return;
  lockToggles();
  try {
    await applyLimits(tabState.autoClick && Object.keys(limits).length > 0, limits);
  } catch {
    priceStatus.textContent = "Could not save limits.";
  } finally {
    updateToggles();
  }
});

function showStatus(state) {
  if (!priceEdited) priceInputs.forEach((input, i) => {
    input.value = state.priceLimits?.[tradeCurrencies[i]] ?? "";
  });
  tabState = state;
  if (document.activeElement !== feedName) feedName.value = state.feedName ?? "";
  updateToggles();
  tabStatus.textContent = !state.enabled ? "Disabled on this tab."
    : !state.live ? "Enabled on this tab. Waiting for Live Search."
      : state.autoClick ? "Auto-teleport is on. Requires browser focus and Windows confirmation."
        : "Manual mode. Review the listing and confirm on the focused button.";
}

function updateToggles() {
  if (changingAll) return lockToggles();
  enableTab.checked = Boolean(tabState?.enabled);
  toggle.checked = Boolean(tabState?.autoClick);
  priceFields.disabled = !tabState;
  enableTab.disabled = !tabState;
  toggle.disabled = !tabState?.enabled;
  feedName.disabled = saveFeedName.disabled = !tabState;
}

function lockToggles() {
  priceFields.disabled = true;
  enableTab.disabled = true;
  toggle.disabled = true;
  feedName.disabled = saveFeedName.disabled = true;
}

document.querySelector("#feed-name-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!tabState) return;
  const name = feedName.value;
  lockToggles();
  try {
    showStatus(await send("configure-tab", { enabled: tabState.enabled, autoClick: tabState.autoClick, feedName: name }));
  } catch {
    tabStatus.textContent = "Could not save the listings group name.";
  } finally {
    updateToggles();
  }
});

async function saveDelays() {
  const delays = {
    minDelay: minimum.valueAsNumber,
    maxDelay: maximum.valueAsNumber,
    cooldownSeconds: cooldown.valueAsNumber,
  };
  if (!validDelayRange(delays)) {
    saveStatus.textContent = "Enter a range from 0 to 60,000 ms, with From ≤ To.";
    return null;
  }
  if (!validCooldown(delays.cooldownSeconds)) {
    saveStatus.textContent = "Enter a whole number from 0 to 3,600 seconds.";
    return null;
  }
  await chrome.storage.local.set({ delays });
  saveStatus.textContent = "Settings saved.";
  return delays;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await saveDelays();
  } catch {
    saveStatus.textContent = "Could not save settings.";
  }
});

enableTab.addEventListener("change", async () => {
  const enabled = enableTab.checked;
  lockToggles();
  try {
    showStatus(await send("configure-tab", { enabled, autoClick: false }));
  } catch {
    tabStatus.textContent = "Could not change the setting for this tab.";
  } finally {
    updateToggles();
  }
});

toggle.addEventListener("change", async () => {
  const autoClick = toggle.checked;
  try {
    if (autoClick && !form.checkValidity()) {
      autoclickSettings.open = true;
      form.reportValidity();
      return;
    }

    const limits = autoClick ? readLimits() : null;
    if (autoClick && !limits) return;
    if (autoClick && !Object.keys(limits).length) {
      priceStatus.textContent = "Set at least one maximum before enabling auto-teleport.";
      return;
    }
    lockToggles();
    if (autoClick && !await saveDelays()) {
      autoclickSettings.open = true;
      return;
    }
    if (autoClick) await applyLimits(true, limits);
    else showStatus(await send("configure-tab", { enabled: true, autoClick: false }));
  } catch {
    tabStatus.textContent = "This tab is unavailable. Reload the page and reopen the extension.";
  } finally {
    updateToggles();
  }
});

async function initialize() {
  try {
    const { delays } = await chrome.storage.local.get({ delays: delayDefaults });
    showDelays(delays);
    fields.disabled = false;
  } catch {
    saveStatus.textContent = "Could not load settings.";
    return;
  }

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = activeTab.id;
    showStatus(await send("status"));
  } catch {
    tabStatus.textContent = "Open PoE2 Trade. If the tab is already open, reload it.";
  }
}

function showDelays(delays) {
  const range = validDelayRange(delays) ? delays : delayDefaults;
  minimum.value = range.minDelay;
  maximum.value = range.maxDelay;
  cooldown.value = validCooldown(range.cooldownSeconds) ? range.cooldownSeconds : delayDefaults.cooldownSeconds;
}

initialize();

chrome.runtime.onMessage?.addListener((message) => {
  if (message.type !== "trade-tab-status") return;
  if (!changingAll) refreshLiveTabs();
  if (tabState && message.tab?.tabId === tabId) showStatus(message.tab);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.delays) showDelays(changes.delays.newValue ?? delayDefaults);
});

const reconnect = document.querySelector("#reconnect-tabs");
reconnect.addEventListener("click", async () => {
  const status = document.querySelector("#reconnect-status");
  reconnect.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "reconnect-trade-tabs" });
    status.textContent = result.error ? "Could not reconnect the trade tabs."
      : result.count ? `Live Search tabs connected: ${result.count}.` : "No active Live Search tabs found.";
  } catch {
    status.textContent = "Could not reconnect the trade tabs.";
  } finally {
    status.hidden = false;
    reconnect.disabled = false;
    if (!changingAll) refreshLiveTabs();
  }
});

async function testOverlay(demo) {
  const status = document.querySelector("#overlay-status");
  try {
    const { connected, calibrated, delivered } = await chrome.runtime.sendMessage({
      type: demo ? "overlay-demo" : "overlay-test",
    });
    status.textContent = !connected ? "The overlay is not registered with this browser."
      : !calibrated ? "Calibrate the shop grid."
        : !delivered ? "Open the updated PoE2 Grid Overlay app."
          : demo ? "Test highlight sent. Switch to the game."
            : "The overlay is running and the grid is calibrated.";
  } catch {
    status.textContent = "Could not check the connection.";
  }
}

document.querySelector("#overlay-test").addEventListener("click", () => testOverlay(false));
document.querySelector("#overlay-demo").addEventListener("click", () => testOverlay(true));
chrome.storage.session.get("overlayDelivery").then(({ overlayDelivery }) => {
  if (overlayDelivery) document.querySelector("#overlay-delivery").textContent = overlayDelivery;
}).catch(() => {});

const debugEnabled = document.querySelector("#debug-enabled");
const debugStatus = document.querySelector("#debug-status");
chrome.storage.local.get({ tradeDebugEnabled: false }).then(({ tradeDebugEnabled }) => {
  debugEnabled.checked = tradeDebugEnabled;
}).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.tradeDebugEnabled) {
    debugEnabled.checked = changes.tradeDebugEnabled.newValue === true;
  }
});
debugEnabled.addEventListener("change", async () => {
  try {
    await chrome.storage.local.set({ tradeDebugEnabled: debugEnabled.checked });
    debugStatus.textContent = debugEnabled.checked ? "Logging is on." : "Logging is off.";
  } catch {
    debugStatus.textContent = "Could not save diagnostics settings.";
  }
});
document.querySelector("#debug-export").addEventListener("click", async () => {
  try {
    const tradeDebugLog = await chrome.runtime.sendMessage({ type: "trade-debug-read" });
    if (!Array.isArray(tradeDebugLog)) throw new Error();
    if (!tradeDebugLog.length) {
      debugStatus.textContent = "No recorded events.";
      return;
    }
    const output = { version: chrome.runtime.getManifest().version, exportedAt: new Date().toISOString(), events: tradeDebugLog };
    const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `poe2-trade-debug-${Date.now()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    debugStatus.textContent = `Exported ${tradeDebugLog.length} events.`;
  } catch {
    debugStatus.textContent = "Could not download diagnostics.";
  }
});
document.querySelector("#debug-clear").addEventListener("click", async () => {
  try {
    if (!await chrome.runtime.sendMessage({ type: "trade-debug-clear" })) throw new Error();
    debugStatus.textContent = "Log cleared.";
  } catch {
    debugStatus.textContent = "Could not clear the log.";
  }
});
