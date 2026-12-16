(() => {
  if (globalThis.poeTravelContentReady) return;
  globalThis.poeTravelContentReady = true;
  const livePath = /^\/trade\/search\/poe2\/[^/]+\/[^/]+\/live\/?$/;
  const rowSelector = ".resultset .row[data-id]:not(.exchange)";
  const interactiveSelector = "button, a[href], input, textarea, select, option, label, summary, audio, video, "
    + "[contenteditable], [tabindex], [role], [aria-label], [aria-controls], [title]";
  const seen = new Set();
  const attempted = new Set();
  const pending = new Map();
  const known = new Set();
  const candidates = new Map();
  const actionLossGrace = 600;
  const confirmationGrace = 2000;
  let feedCleanup = null;
  let trackedPath = null;
  let listingScan = 0;
  let active = null;
  let armedPath = null;
  let enabled = false;
  let autoClick = false;
  let priceLimits = {};
  let feedName = "";
  let feedSignature = "";
  let feedLabels = [];
  let decodedPath = null;
  let wasForeground = false;
  let lostFocusAt = -1;
  let focusRetry = null;
  let restoreFocusUntil = 0;
  let pauseUntil = 0;
  let shownListing = null;
  let newestAction = null;
  let confirmation = null;
  const autoConfirmations = new Map();
  let travelKey = null;
  let travelKeyDown = "";
  let manualFocusUntil = 0;
  let pendingFocus = null;
  let backgroundClick = null;
  let debugEnabled = false;
  let delays = delayDefaults;

  const observer = new MutationObserver(() => {
    updateConfirmation();
    trackRecentListings();
    focusAfterActivation();
    scan();
  });

  function getRows() {
    return document.querySelectorAll(rowSelector);
  }

  function getTravelButton(row, visible = true) {
    return findAction(row, (label) => label === "travel to hideout", visible);
  }

  function getDemandButton(row, visible = true) {
    return findAction(row, (label) => /teleport anyway|\bin demand\b/.test(label), visible);
  }

  function isUnavailable(row) {
    return row.classList?.contains("gone") || Array.from(row.querySelectorAll("button.direct-btn")).some((button) =>
      /no longer available|unavailable|expired|item sold/i.test(
        [button.textContent, button.title].filter(Boolean).join(" ")
      )
    );
  }

  function findAction(row, accepts, visible) {
    const buttons = row.querySelectorAll("button.direct-btn");
    return Array.from(buttons).find((button) => {
      const label = button.textContent.replace(/\s+/g, " ").trim().toLowerCase();
      return (accepts(label) || (!label && accepts((button.getAttribute?.("aria-label") || button.title || "").trim().toLowerCase())))
        && !button.matches(":disabled, [aria-disabled='true']")
        && (!visible || button.getClientRects().length > 0);
    });
  }

  function notify(message) {
    try { return chrome.runtime?.sendMessage(message).catch(() => {}); }
    catch { /* The extension may have been reloaded while this tab stayed open. */ }
  }

  function log(event, id, reason, delay) {
    if (debugEnabled) notify({ type: "trade-debug", event, id, reason, delay });
  }

  function listingDetails(id, row) {
    const saved = typeof poeTradeListingDetails !== "undefined" && poeTradeListingDetails.get(id);
    const header = !saved?.name && row.querySelector?.(".item-popup__header, .itemName, .item-name");
    const name = saved?.name || (header?.innerText || header?.textContent || "").replace(/\s+/g, " ").trim();
    if (!name) return null;
    const cost = !saved?.price && row.querySelector?.(".price, [data-field='price']");
    const costText = cost?.innerText || cost?.textContent || "";
    const price = saved?.price || costText.split(/\bfee\s*:/i)[0].replace(/^\s*asking price\s*:?\s*/i, "")
      .replace(/\s+/g, " ").trim();
    const fee = saved?.fee || (typeof tradeFee === "function" ? tradeFee(
      (row.innerText || row.textContent || "").match(/\bfee\s*:\s*(\d+(?:[ ,.'’\u00a0\u202f]\d{3})*)/i)?.[1]) : "");
    const baseCard = saved?.card ?? (typeof tradeCard === "function" ? tradeCard({
      icon: row.querySelector?.("img[src*='/image/'], img[src*='/gen/']")?.src,
      lines: (row.querySelector?.(".item-popup")?.innerText ?? "").split(/\n+/).map((text) => ({ kind: "property", text })),
    }) : undefined);
    const card = typeof tradeCardWithRenderedTiers === "function" ? tradeCardWithRenderedTiers(baseCard, row) : baseCard;
    return { name: name.slice(0, 160), price: price.slice(0, 60), fee, card,
      stats: saved ? matchingTradeMods(saved.mods, feedLabels, card) : undefined };
  }

  function seedFeed() {
    if (!enabled || !livePath.test(location.pathname) || Date.now() < pauseUntil) return;
    const foundAt = Date.now();
    const listings = [];
    for (const row of Array.from(getRows()).slice(0, 12)) {
      const id = row.dataset.id;
      if (candidates.has(id) || !getTravelButton(row)) continue;
      const details = listingDetails(id, row);
      if (!details) continue;
      known.add(id);
      candidates.set(id, { foundAt, row, announced: true, switchReported: true, seeded: true, hadAction: true,
        details: JSON.stringify({ ...details, state: "visible" }) });
      listings.push({ id, foundAt, state: "visible", ...details });
    }
    if (listings.length) notify({ type: "feed-listed", listings });
  }

  function currentConfirmation() {
    if (confirmation && (confirmation.path !== location.pathname || confirmation.until <= Date.now())) {
      endConfirmation();
    }
    return confirmation;
  }

  function endConfirmation() {
    if (!confirmation) return;
    confirmation.button?.removeAttribute("data-poe2-demand-focus");
    log("confirmation-ended", confirmation.id);
    if (confirmation.button) notify({ type: "release-listing", id: confirmation.id });
    confirmation = null;
  }

  function updateConfirmation() {
    let waiting = currentConfirmation();
    if (!waiting?.button) {
      for (const [id, request] of autoConfirmations) {
        if (request.path !== location.pathname || request.until <= Date.now()) {
          autoConfirmations.delete(id);
          continue;
        }
        const row = Array.from(getRows()).find((item) => item.dataset.id === id);
        if (!row || !getDemandButton(row)) continue;
        endConfirmation();
        confirmation = waiting = request;
        autoConfirmations.delete(id);
        break;
      }
    }
    if (!waiting) return;
    const row = Array.from(getRows()).find((item) => item.dataset.id === waiting.id);
    if (!row) return;
    if (isUnavailable(row)) {
      waiting.button?.blur();
      notify({ type: "feed-status", id: waiting.id, state: "gone" });
      endConfirmation();
      return;
    }
    const button = getDemandButton(row);
    if (!button) {
      if (waiting.button && getTravelButton(row, false)) endConfirmation();
      return;
    }
    const focused = document.activeElement;
    if (isForeground() && waiting.focusedButton !== button && (!focused || focused === document.body
        || focused === waiting.original || focused === waiting.button || focused === waiting.replacedFocus
        || row.contains(focused))) {
      button.setAttribute("data-poe2-demand-focus", "");
      button.focus({ preventScroll: true });
      if (document.activeElement === button) waiting.focusedButton = button;
    }
    if (waiting.button !== button) {
      if (!waiting.button) {
        waiting.until = Date.now() + 20000;
        notify({ type: "hold-listing", id: waiting.id, until: waiting.until });
      }
      waiting.button?.removeAttribute("data-poe2-demand-focus");
      waiting.button = button;
      log("demand-visible", waiting.id, waiting.automatic ? "auto" : "manual");
      notify({ type: "feed-status", id: waiting.id, state: "demand" });
    }
  }

  function trackManualTravel(row, button) {
    if (button === getDemandButton(row) && confirmation?.id === row.dataset.id) {
      endConfirmation();
    } else if (button === getTravelButton(row)) {
      endConfirmation();
      const until = Date.now() + confirmationGrace;
      confirmation = { id: row.dataset.id, path: location.pathname, original: button, until };
      attempted.add(row.dataset.id);
      clearPending();
    }
  }

  document.addEventListener("click", (event) => {
    const saved = backgroundClick?.mouseButton === 0 ? backgroundClick : null;
    if (saved) backgroundClick = null;
    if (!enabled || !livePath.test(location.pathname) || !event.isTrusted || !isForeground()) return;
    if (saved && event.button === 0 && event.detail > 0 && !hasTravelKeyModifiers(event)
        && !event.target.closest?.(interactiveSelector)) {
      setTimeout(() => restoreFocusAfterClick(saved), 0);
    }
    const button = event.target.closest?.("button.direct-btn");
    const row = button?.closest(rowSelector);
    if (row) {
      log("user-listing-click", row.dataset.id, button === getDemandButton(row) ? "demand" : "listing-button");
      trackManualTravel(row, button);
    } else {
      const control = event.target.closest?.("button, [role='button'], a, [title], [aria-label]");
      if (control) {
        const label = [control.textContent, control.title, control.getAttribute?.("aria-label")].join(" ");
        log("user-control-click", null, /live search/i.test(label) ? "live-search"
          : /\bsearch\b/i.test(label) ? "search" : /refresh|reload|retry/i.test(label) ? "refresh" : "other");
      } else {
        log("user-page-click");
      }
    }
  }, true);

  function isSideButton(button) {
    return button === 3 || button === 4;
  }

  function rememberMouseFocus(event) {
    if (!event.isTrusted) return;
    restoreFocusUntil = 0;
    backgroundClick = null;
    const sideButton = isSideButton(event.button);
    if (!enabled || Date.now() < pauseUntil || !livePath.test(location.pathname) || !isForeground()
        || event.isPrimary === false || (event.pointerType && event.pointerType !== "mouse")
        || (!sideButton && (event.button !== 0 || hasTravelKeyModifiers(event)
          || event.target?.closest?.(interactiveSelector)))) return;
    const button = document.activeElement?.closest?.("button.direct-btn");
    const row = button?.closest(rowSelector);
    if (sideButton) log("side-mouse-button", row?.dataset.id, event.button === 3 ? "x1-pressed" : "x2-pressed");
    if (!row || (button !== getTravelButton(row) && button !== getDemandButton(row))) return;
    backgroundClick = { button, row, path: location.pathname, scan: listingScan, focus: pendingFocus, lostFocusAt,
      mouseButton: event.button };
    if (sideButton) {
      const saved = backgroundClick;
      setTimeout(() => {
        if (backgroundClick === saved) restoreFocusAfterClick(saved);
      }, 0);
    }
  }

  function releaseSideButton(event) {
    if (!event.isTrusted || !isSideButton(event.button) || backgroundClick?.mouseButton !== event.button) return;
    const saved = backgroundClick;
    log("side-mouse-button", saved.row.dataset.id, event.button === 3 ? "x1-released" : "x2-released");
    backgroundClick = null;
    setTimeout(() => restoreFocusAfterClick(saved), 0);
  }

  document.addEventListener("pointerdown", rememberMouseFocus, true);
  // Mouse events also cover pressing a side button while another mouse button is held.
  document.addEventListener("mousedown", (event) => {
    if (isSideButton(event.button) && backgroundClick?.mouseButton !== event.button) rememberMouseFocus(event);
  }, true);
  document.addEventListener("pointerup", releaseSideButton, true);
  document.addEventListener("mouseup", releaseSideButton, true);
  document.addEventListener("auxclick", releaseSideButton, true);
  document.addEventListener("pointercancel", () => { backgroundClick = null; }, true);
  document.addEventListener("focusin", (event) => {
    if (Date.now() >= restoreFocusUntil || !pendingFocus || event.target === pendingFocus.button
        || !event.target?.closest?.("button.direct-btn")) return;
    // Chrome can restore the old button after visibilitychange and window focus.
    Promise.resolve().then(() => {
      if (Date.now() < restoreFocusUntil && document.activeElement === event.target) focusAfterActivation();
    });
  }, true);

  document.addEventListener("keydown", (event) => {
    if (debugEnabled && enabled && event.isTrusted && !event.repeat) {
      const key = travelKey && event.code === travelKey.code ? "travel-key" : event.code === "Space" ? "Space"
        : /^(?:Enter|Escape|Tab|Arrow(Up|Down|Left|Right)|Home|End|Page(Up|Down)|F(?:[1-9]|1\d|2[0-4]))$/.test(event.key)
          ? event.key : "other";
      const modifiers = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta"]
        .filter(Boolean);
      log("keydown", null, [...modifiers, key].join("+"));
    }
    if (event.isTrusted && /^(?:Tab|Escape|Arrow(?:Up|Down|Left|Right)|Home|End|Page(?:Up|Down))$/.test(event.key)) {
      restoreFocusUntil = 0;
      backgroundClick = null;
    }
    if (!event.repeat && event.code === travelKeyDown) travelKeyDown = "";
    if (!enabled || !livePath.test(location.pathname)) return;
    const enter = event.key === "Enter";
    if (enter ? !event.repeat
      : !travelKey || !event.isTrusted || event.code !== travelKey.code || hasTravelKeyModifiers(event) || !isForeground()) return;
    const target = enter ? event.target : document.activeElement;
    const button = target?.closest?.("button.direct-btn");
    const row = button?.closest(rowSelector);
    if (!row || (button !== getTravelButton(row) && button !== getDemandButton(row))) return;
    event.preventDefault();
    if (enter) return;
    event.stopImmediatePropagation();
    if (event.repeat) return;
    travelKeyDown = event.code;
    log("user-travel-key", row.dataset.id);
    trackManualTravel(row, button);
    button.click();
  }, true);

  document.addEventListener("keyup", (event) => {
    if (!event.isTrusted || !travelKeyDown || event.code !== travelKeyDown) return;
    travelKeyDown = "";
    log("travel-key-up");
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  function trackRecentListings() {
    if (feedCleanup !== null) clearTimeout(feedCleanup);
    feedCleanup = null;
    const path = location.pathname;
    const live = livePath.test(path);
    publishFeedTab();
    if (trackedPath !== path) {
      const startingLive = live && trackedPath?.replace(/\/$/, "") === currentSearch();
      trackedPath = path;
      log("route-changed", null, live ? "live" : "not-live");
      autoConfirmations.clear();
      shownListing = null;
      newestAction = null;
      pendingFocus = null;
      manualFocusUntil = 0;
      endConfirmation();
      const gone = Array.from(candidates, ([id, entry]) => entry.announced ? id : null).filter(Boolean);
      if (gone.length) notify({ type: "feed-gone", ids: gone });
      if (!startingLive) known.clear();
      candidates.clear();
      attempted.clear();
      if (!startingLive) {
        for (const row of getRows()) known.add(row.dataset.id);
        if (enabled && live) seedFeed();
        return;
      }
    }
    if (!enabled || !live) {
      if (!live) {
        known.clear();
        for (const row of getRows()) known.add(row.dataset.id);
      }
      return;
    }

    const rows = new Map(Array.from(getRows(), (row) => [row.dataset.id, row]));
    const now = Date.now();
    const detectedInScan = ++listingScan;
    const paused = now < pauseUntil;
    if (paused) {
      for (const id of rows.keys()) known.add(id);
    }
    let checkAgain = Infinity;
    let newestEntry = null;
    const actionableListings = [];
    const gone = [];
    const feed = [];
    for (const [id, candidate] of candidates) {
      if (rows.has(id)) candidate.rowMissingSince = undefined;
      else {
        candidate.row = null;
        candidate.rowMissingSince ??= now;
      }
      const removalAt = candidate.rowMissingSince == null ? Infinity : candidate.rowMissingSince + actionLossGrace;
      const expired = now - candidate.foundAt > 60000;
      if (expired || removalAt <= now) {
        if (candidate.announced && !candidate.gone) gone.push(id);
        candidates.delete(id);
        if (!expired && !candidate.gone && !paused) known.delete(id);
      } else if (candidate.announced) {
        checkAgain = Math.min(checkAgain, removalAt);
      }
    }
    for (const [id, row] of rows) {
      if (!known.has(id)) {
        candidates.set(id, { foundAt: now, detectedInScan, row });
        log("listing-detected", id);
      }
      const candidate = candidates.get(id);
      known.add(id);
      if (candidate) {
        candidate.row = row;
        const demand = getDemandButton(row, false);
        const travel = getTravelButton(row, false);
        const actionable = demand || travel;
        if (candidate.gone) {
          if (!actionable || isUnavailable(row)) continue;
          candidate.gone = false;
          candidate.switchReported = candidate.seeded === true;
          candidate.details = null;
          if (!candidate.seeded) {
            candidate.foundAt = now;
            candidate.detectedInScan = detectedInScan;
          }
        }
        let removalAt = Infinity;
        if (actionable) {
          candidate.hadAction = true;
          candidate.missingSince = undefined;
        } else if (candidate.hadAction) {
          candidate.missingSince ??= now;
          const waiting = currentConfirmation();
          const grace = waiting?.id === id && !waiting.button ? confirmationGrace : actionLossGrace;
          removalAt = candidate.missingSince + grace;
        }
        if (isUnavailable(row) || removalAt <= now) {
          candidate.gone = true;
          if (candidate.announced) gone.push(id);
          if (confirmation?.id === id) endConfirmation();
          continue;
        }
        if (!candidate.seeded && (!newestEntry || compareRecency(candidate, newestEntry) > 0)) newestEntry = candidate;
        checkAgain = Math.min(checkAgain, removalAt);
        if (paused && !candidate.announced) continue;
        if (!paused && actionable && !candidate.switchReported) {
          candidate.switchReported = true;
          actionableListings.push({ id, foundAt: candidate.foundAt });
          log("listing-action-ready", id, demand ? "demand" : "travel");
        }
        const detail = listingDetails(id, row);
        if (!detail) continue;
        const state = demand ? "demand" : actionable ? candidate.seeded ? "visible" : "ready" : "loading";
        const signature = JSON.stringify({ ...detail, state });
        if (candidate.details === signature) continue;
        candidate.announced = true;
        candidate.details = signature;
        feed.push({ id, foundAt: candidate.foundAt, state, seeded: candidate.seeded, ...detail });
      }
    }
    clearStaleTravelFocus(newestEntry);
    if (actionableListings.length) {
      actionableListings.sort((a, b) => compareRecency(candidates.get(b.id), candidates.get(a.id)));
      const [newest, ...alternatives] = actionableListings;
      // A late button on an older row must not displace a newer usable row.
      if (!newerActionAvailable(newest)) {
        newestAction = newest;
        const focusedLocally = focusFreshListing(newest);
        notify({ type: "new-listing", ...newest, focusedLocally: focusedLocally && !autoClick,
          alternatives: alternatives.slice(0, 7) });
      }
    }
    if (feed.length) notify({ type: "feed-listed", listings: feed });
    if (gone.length) notify({ type: "feed-gone", ids: gone });
    if (Number.isFinite(checkAgain) && checkAgain > now) {
      feedCleanup = setTimeout(trackRecentListings, checkAgain - now);
    }
  }

  function publishFeedTab(resend = false) {
    const search = currentSearch();
    const id = search.split("/").at(-1);
    const onTrade = /^\/trade\/search\/poe2\/[^/]+(?:\/[^/]+)?$/.test(search);
    if (onTrade && decodedPath !== search && typeof decodeTradeQuery === "function") {
      decodedPath = search;
      decodeTradeQuery(id).then(() => {
        publishFeedTab();
        refreshFeedDetails();
      });
    }
    const details = typeof describeTradeQuery === "function"
      ? describeTradeQuery(id) : { title: "", filters: "", labels: [] };
    feedLabels = details.labels;
    const state = {
      type: "feed-tab", available: onTrade, enabled: enabled && onTrade, autoClick, priceLimits,
      live: livePath.test(location.pathname), search, feedName, canLive: availableSearchAction() !== null,
      title: feedName || details.title, filters: [feedName && details.title, details.filters].filter(Boolean).join(" · "),
    };
    const signature = JSON.stringify(state);
    if (!resend && signature === feedSignature) return;
    feedSignature = signature;
    notify(state)?.then((reply) => {
      if (reply?.needsSync && currentSearch() === search) refreshFeedDetails(true);
    });
  }

  function refreshFeedDetails(force = false) {
    if (!enabled || !livePath.test(location.pathname)) return;
    const listings = [];
    for (const [id, entry] of candidates) {
      if (!entry.announced || entry.gone || !entry.row?.isConnected) continue;
      const details = listingDetails(id, entry.row);
      if (!details) continue;
      const state = getDemandButton(entry.row) ? "demand"
        : getTravelButton(entry.row) ? entry.seeded ? "visible" : "ready" : "loading";
      const signature = JSON.stringify({ ...details, state });
      if (!force && entry.details === signature) continue;
      entry.details = signature;
      listings.push({ id, foundAt: entry.foundAt, state, seeded: entry.seeded, ...details });
    }
    if (listings.length) notify({ type: "feed-listed", listings });
  }

  function getCandidateRow(message, manual = false) {
    if (!enabled || (!manual && (Date.now() < pauseUntil || message.foundAt < pauseUntil))
        || !livePath.test(location.pathname) || trackedPath !== location.pathname
        || Date.now() - message.foundAt > 60000) return null;
    const candidate = candidates.get(message.id);
    if (!candidate || candidate.gone || candidate.foundAt !== message.foundAt) return null;
    const row = candidate.row?.isConnected ? candidate.row
      : Array.from(getRows()).find((item) => item.dataset.id === message.id);
    return row?.isConnected && row.matches(rowSelector) && row.dataset.id === message.id ? row : null;
  }

  function compareRecency(a, b) {
    return a.foundAt - b.foundAt || (a.detectedInScan ?? 0) - (b.detectedInScan ?? 0);
  }

  function newerActionAvailable(request) {
    if (!newestAction || newestAction.id === request.id) return false;
    if (compareRecency(candidates.get(newestAction.id) ?? newestAction, candidates.get(request.id) ?? request) <= 0) return false;
    const row = getCandidateRow(newestAction);
    return Boolean(row && !isUnavailable(row) && (getTravelButton(row, false) || getDemandButton(row, false)));
  }

  function clearStaleTravelFocus(entry) {
    if (!entry) return;
    if (!isForeground() || Date.now() < manualFocusUntil || Date.now() < pauseUntil
        || currentConfirmation() || isEditing()) return;
    const previous = document.activeElement?.closest?.("button.direct-btn");
    const previousRow = previous?.closest(rowSelector);
    if (!previousRow || getTravelButton(previousRow, false) !== previous) return;
    const previousEntry = candidates.get(previousRow.dataset.id);
    if (entry.row === previousRow || (previousEntry && compareRecency(entry, previousEntry) <= 0)
        || getTravelButton(entry.row) || getDemandButton(entry.row)) return;
    // Keep an older button from receiving Enter while a newer result is loading.
    if (pendingFocus?.request.id === previousRow.dataset.id) pendingFocus = null;
    if (shownListing?.id === previousRow.dataset.id) shownListing = null;
    log("stale-focus-cleared", previousRow.dataset.id, "newer-listing-loading");
    previous.blur();
  }

  function focusTravelButton(row) {
    if (!isForeground() || !row || isUnavailable(row)) return null;
    const button = getDemandButton(row) || getTravelButton(row);
    if (!button) return null;
    button.focus({ preventScroll: true });
    const focused = document.activeElement === button;
    log("focus-attempt", row.dataset.id, focused ? "focused" : "rejected");
    return focused ? button : null;
  }

  function restoreFocusAfterClick(saved) {
    if (!enabled || !isForeground() || location.pathname !== saved.path || Date.now() < pauseUntil
        || lostFocusAt !== saved.lostFocusAt
        || pendingFocus !== saved.focus || window.getSelection?.()?.isCollapsed === false) return;
    const activeElement = document.activeElement;
    if (activeElement && activeElement !== document.body && activeElement !== document.documentElement) return;
    const { row, button } = saved;
    if (!row.isConnected || !button.isConnected || isUnavailable(row)
        || (button !== getTravelButton(row) && button !== getDemandButton(row))) return;
    for (const candidate of candidates.values()) {
      if (candidate.detectedInScan > saved.scan && !candidate.gone && candidate.row?.isConnected) return;
    }
    if (focusTravelButton(row)) {
      log(isSideButton(saved.mouseButton) ? "focus-restored-after-side-button" : "focus-restored-after-page-click", row.dataset.id);
    }
  }

  function focusFreshListing(request) {
    if (!isForeground()) return false;
    const waiting = currentConfirmation();
    if (waiting?.button) return false;
    const row = getCandidateRow(request);
    if (!row) return false;
    shownListing = { id: request.id, path: location.pathname };
    row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const editing = isEditing();
    if (editing) log("focus-deferred", request.id, "editing");
    const button = editing ? null : focusTravelButton(row);
    rememberFocus(request, button);
    if (button && waiting) waiting.replacedFocus = button;
    return Boolean(button);
  }

  // A tab can become visible before its buttons have layout. Retry even
  // when the next paint does not cause a DOM mutation.
  function rememberFocus(request, button) {
    if (!request.manual && pendingFocus?.request.foundAt > request.foundAt) return;
    pendingFocus = { request, button, retries: 0 };
    restoreFocusUntil = Date.now() + 1500;
    if (focusRetry !== null) clearTimeout(focusRetry);
    focusRetry = null;
    if (!button) retryFocus();
  }

  function retryFocus() {
    if (!pendingFocus || focusRetry !== null || pendingFocus.retries >= 6) return;
    const delay = 25 * 2 ** pendingFocus.retries++;
    log("focus-retry-scheduled", pendingFocus.request.id, null, delay);
    focusRetry = setTimeout(() => {
      focusRetry = null;
      focusAfterActivation();
    }, delay);
  }

  function onActivation() {
    if (enabled && isForeground() && livePath.test(location.pathname)) {
      trackRecentListings();
      restoreFocusUntil = Date.now() + 1500;
      // Use the full lifetime of a live candidate. The worker may have already
      // shown it while this tab was hidden, or its message may never arrive.
      if (newestAction && newestAction.id !== shownListing?.id && Date.now() >= manualFocusUntil
          && getCandidateRow(newestAction)) focusFreshListing(newestAction);
      focusAfterActivation();
    }
    scan();
  }

  function focusAfterActivation() {
    if (!pendingFocus || !isForeground()) return;
    const { request, button } = pendingFocus;
    if (Date.now() - request.foundAt > 60000 || (request.manual ? Date.now() >= manualFocusUntil : !enabled)) {
      pendingFocus = null;
      return;
    }
    if (currentConfirmation()?.button || isEditing()) return;
    const activeElement = document.activeElement;
    if (button && restoreFocusUntil === 0) return;
    if (button && activeElement === button && button.isConnected !== false) return;
    if (button && activeElement && activeElement !== document.body
        && (Date.now() >= restoreFocusUntil || !activeElement.closest?.("button.direct-btn"))) return;
    if (button && button.isConnected !== false && Date.now() >= restoreFocusUntil) return;
    const row = getCandidateRow(request, request.manual);
    if (!row) return;
    pendingFocus.button = focusTravelButton(row);
    if (pendingFocus.button) row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    if (!pendingFocus.button) retryFocus();
  }

  function isEditing() {
    return document.activeElement?.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']"
    );
  }

  function stop() {
    armedPath = null;
    wasForeground = false;
    seen.clear();
    clearPending();
  }

  function clearPending() {
    cancelActive();
    pending.clear();
  }

  function applyPause(until) {
    if (pauseUntil === until) return;
    pauseUntil = until;
    log("pause-changed", null, until > Date.now() ? "paused" : "resumed");
    if (until > Date.now()) {
      autoConfirmations.clear();
      if (confirmation?.automatic) endConfirmation();
    }
    clearPending();
    for (const row of getRows()) {
      known.add(row.dataset.id);
      if (armedPath) seen.add(row.dataset.id);
    }
  }

  function cancelActive() {
    if (active) {
      clearTimeout(active.timer);
      log("auto-cancelled", active.id);
    }
    active = null;
  }

  function isForeground() {
    return document.visibilityState === "visible" && document.hasFocus();
  }

  function checkPath() {
    const path = location.pathname;
    if (!enabled || !autoClick || !livePath.test(path)) {
      if (armedPath) stop();
      return false;
    }
    if (armedPath !== path) {
      stop();
      armedPath = path;
      // A delayed show-listing can clear seen after a settings change.
      for (const item of candidates.values()) item.existingAtArm = true;
      wasForeground = isForeground();
      for (const row of getRows()) seen.add(row.dataset.id);
    }
    return true;
  }

  function applyConfig(config) {
    feedName = config?.feedName ?? "";
    const nextEnabled = config?.enabled === true;
    const nextLimits = normalizePriceLimits(config?.priceLimits);
    if (tradeCurrencies.some(key => priceLimits[key] !== nextLimits[key])) stop();
    priceLimits = nextLimits;
    const nextAuto = nextEnabled && config.autoClick === true && Object.keys(priceLimits).length > 0;
    autoClick = nextAuto;
    if (enabled !== nextEnabled) {
      enabled = nextEnabled;
      trackedPath = null;
      trackRecentListings();
    }
    if (!nextAuto) autoConfirmations.clear();
    publishFeedTab();
    checkPath();
  }

  // Match only the structured ask from the same listing. Never infer a
  // currency from the seller note, the gold fee or a converted site price.
  function eligibleQuote(id) {
    const item = candidates.get(id);
    const quote = typeof poeTradeQuotes !== "undefined" && poeTradeQuotes.get(id);
    if (!item || item.gone || item.seeded || item.existingAtArm || Date.now() - item.foundAt > 60000
        || !withinPriceLimit(quote, priceLimits) || !Number.isFinite(quote.receivedAt)
        || Date.now() - quote.receivedAt > 60000 || quote.receivedAt < item.foundAt - 5000) return null;
    return quote;
  }

  function scheduleClick(id, delay, demand = null) {
    const job = { id, demand, foundAt: candidates.get(id)?.foundAt ?? Date.now(), timer: null };
    active = job;
    log("auto-scheduled", id, demand ? "demand" : "travel", delay);
    job.timer = setTimeout(() => clickListing(job), delay);
  }

  async function clickListing(job) {
    if (active !== job) return;
    job.timer = null;
    let remaining;
    try {
      remaining = await navigator.locks.request("poe2-live-travel-click", async () => {
        const { lastAutoClickAt, delays: savedDelays, pauseUntil: savedPause } = await chrome.storage.local.get({
          lastAutoClickAt: null,
          delays: delayDefaults,
          pauseUntil: 0,
        });
        applyPause(savedPause);
        if (!checkPath() || active !== job) return;
        const waiting = currentConfirmation();
        if (Date.now() < pauseUntil || Date.now() < manualFocusUntil || !isForeground()
            || (job.demand ? waiting !== job.demand : waiting?.button)) {
          log("auto-blocked", job.id, "pause-focus-or-confirmation");
          scan();
          return;
        }

        const row = job.demand ? Array.from(getRows()).find((item) => item.dataset.id === job.id) : pending.get(job.id);
        if (!row?.isConnected || !row.matches(rowSelector) || row.dataset.id !== job.id) {
          pending.delete(job.id);
          return;
        }

        const quote = eligibleQuote(job.id);
        if (!quote) {
          log("auto-blocked", job.id, "missing-stale-or-out-of-limit-price");
          if (job.demand) job.demand.automatic = false;
          return;
        }
        const cooldown = validCooldown(savedDelays?.cooldownSeconds)
          ? savedDelays.cooldownSeconds : delayDefaults.cooldownSeconds;
        if (cooldown > 0 && lastAutoClickAt !== null) {
          const wait = cooldown * 1000 - (Date.now() - lastAutoClickAt);
          if (wait > 0) {
            log("auto-cooldown", job.id, null, wait);
            return wait;
          }
        }

        // Consume this attempt before crossing the async boundary. A delayed
        // show-listing must never re-arm a rejected or interrupted click.
        attempted.add(job.id);
        if (job.demand) job.demand.automatic = false;
        const requestedAt = Date.now();
        const allowed = await chrome.runtime.sendMessage({ type: "can-auto-click", foundAt: job.foundAt, quote });
        const current = currentConfirmation();
        if (!checkPath() || active !== job || !isForeground()
            || Date.now() < pauseUntil || Date.now() < manualFocusUntil
            || (job.demand ? current !== job.demand : current?.button)) {
          log("auto-blocked", job.id, "state-changed");
          return;
        }
        const currentRow = job.demand ? Array.from(getRows()).find((item) => item.dataset.id === job.id) : pending.get(job.id);
        if (!currentRow?.isConnected || !currentRow.matches(rowSelector) || currentRow.dataset.id !== job.id) {
          pending.delete(job.id);
          return;
        }
        const button = job.demand ? getDemandButton(currentRow) : getTravelButton(currentRow);
        if (!button) {
          log("auto-blocked", job.id, "button-missing");
          return;
        }
        pending.delete(job.id);
        seen.add(job.id);
        const age = Date.now() - requestedAt;
        if (allowed !== true || age < 0 || age >= 200
            || eligibleQuote(job.id) !== quote || isUnavailable(currentRow) || !isForeground()) {
          log("auto-blocked", job.id, allowed !== true ? "foreground-or-settings-denied"
            : age < 0 || age >= 200 ? "permission-expired" : "price-row-or-focus-changed", age);
          return;
        }
        if (job.demand) endConfirmation();
        else autoConfirmations.set(job.id, { id: job.id, path: location.pathname, original: button, automatic: true,
          until: Date.now() + 5000 });
        log("auto-click", job.id, job.demand ? "demand" : "travel");
        button.click();
        await chrome.storage.local.set({ lastAutoClickAt: Date.now() });
      });
    } catch (error) {
      log("auto-error", job.id);
      console.warn("PoE2 Live Travel: could not coordinate auto-click.", error);
      if (active === job) {
        pending.delete(job.id);
        seen.add(job.id);
      }
    }

    if (active !== job) return;
    if (remaining > 0) {
      scheduleClick(job.id, remaining, job.demand);
      return;
    }
    active = null;
    scan();
  }

  function scan() {
    if (!checkPath()) return;

    const foreground = isForeground();
    const waiting = currentConfirmation();
    if (Date.now() < pauseUntil || Date.now() < manualFocusUntil
        || !foreground || !wasForeground) {
      clearPending();
      if (waiting?.automatic && !foreground) endConfirmation();
      if (!foreground || Date.now() < pauseUntil) autoConfirmations.clear();
      for (const row of getRows()) seen.add(row.dataset.id);
      wasForeground = foreground;
      return;
    }
    if (waiting?.button) {
      if (active && active.demand !== waiting) cancelActive();
      const row = Array.from(getRows()).find((item) => item.dataset.id === waiting.id);
      if (waiting.automatic && !active && row && getDemandButton(row)) {
        scheduleClick(waiting.id, pickDelay(delays), waiting);
      }
      return;
    }

    const rows = new Map();
    for (const row of getRows()) {
      const id = row.dataset.id;
      if (!seen.has(id) && (active?.id === id || !attempted.has(id)) && eligibleQuote(id)) rows.set(id, row);
    }

    for (const id of pending.keys()) {
      if (!rows.has(id)) pending.delete(id);
    }

    for (const [id, row] of rows) {
      pending.set(id, row);
    }

    if (active && active.timer !== null && !pending.has(active.id)) cancelActive();
    if (active) return;
    for (const [id, row] of pending) {
      if (getTravelButton(row)) {
        scheduleClick(id, pickDelay(delays));
        break;
      }
    }
  }

  function status() {
    return { enabled, autoClick, priceLimits, feedName, live: livePath.test(location.pathname) };
  }

  function currentSearch() {
    return location.pathname.replace(/\/live\/?$/, "").replace(/\/$/, "");
  }

  function availableSearchAction() {
    const button = document.querySelector("button.livesearch-btn");
    return button && !button.hidden && button.style.display !== "none"
      && !button.matches(":disabled, [aria-disabled='true']") ? button : null;
  }

  async function setLiveSearch(search, enable) {
    if (currentSearch() !== search) return false;
    if (status().live === enable) return true;
    const control = availableSearchAction();
    if (!control) return false;
    control.click();
    for (let attempt = 0; attempt < 30; attempt++) {
      if (currentSearch() !== search) return false;
      if (status().live === enable) {
        trackRecentListings();
        checkPath();
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    return false;
  }

  const ready = Promise.all([
    chrome.runtime.sendMessage({ type: "get-tab-config" }).catch(() => null),
    chrome.storage.local.get({ pauseUntil: 0, delays: delayDefaults, travelKey: null, tradeDebugEnabled: false }),
  ]).then(([config, stored]) => {
    debugEnabled = stored.tradeDebugEnabled === true;
    applyPause(stored.pauseUntil);
    travelKey = normalizeTravelKey(stored.travelKey);
    if (validDelayRange(stored.delays)) delays = stored.delays;
    applyConfig(config);
  }).catch(() => {});

  window.addEventListener("popstate", () => {
    trackRecentListings();
    checkPath();
  });
  window.addEventListener("pagehide", () => {
    if (feedCleanup !== null) clearTimeout(feedCleanup);
    feedCleanup = null;
    if (focusRetry !== null) clearTimeout(focusRetry);
    focusRetry = null;
    pendingFocus = null;
    disarmOnFocusLoss();
    endConfirmation();
    stop();
    notify({ type: "feed-tab", available: false });
    feedSignature = "";
  });
  window.addEventListener("pageshow", () => { trackRecentListings(); checkPath(); });
  window.addEventListener("focus", () => { log("page-focus"); updateConfirmation(); onActivation(); });
  function disarmOnFocusLoss() {
    log("page-blur");
    backgroundClick = null;
    autoConfirmations.clear();
    if (confirmation?.automatic) endConfirmation();
    travelKeyDown = "";
    lostFocusAt = Date.now();
    wasForeground = false;
    clearPending();
    if (armedPath) for (const row of getRows()) seen.add(row.dataset.id);
  }
  window.addEventListener("blur", disarmOnFocusLoss);
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type === "poe2-overlay-cells") {
      trackRecentListings();
      scan();
    }
    if (["poe2-overlay-query", "poe2-overlay-stats"].includes(event.data?.type)) {
      publishFeedTab();
      refreshFeedDetails();
    }
  });
  document.addEventListener("visibilitychange", () => {
    log("visibility", null, document.visibilityState);
    if (document.visibilityState !== "visible") return disarmOnFocusLoss();
    onActivation();
  });
  document.addEventListener("focusout", (event) => {
    if (pendingFocus?.button && event.target === pendingFocus.button) {
      log("listing-focus-lost", pendingFocus.request.id);
      if (Date.now() < restoreFocusUntil && (!event.relatedTarget || event.relatedTarget === document.body)) {
        retryFocus();
      }
    }
    if (pendingFocus && !pendingFocus.button) queueMicrotask(focusAfterActivation);
  });
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type === "live-sound") {
      if (enabled && livePath.test(location.pathname) && Date.now() >= pauseUntil) {
        trackRecentListings();
        // Audio identifies the tab only. Never guess a target from the first
        // visible row while a new listing is still being rendered.
        if (newestAction && newestAction.foundAt >= message.foundAt && !isEditing()
            && !currentConfirmation()?.button && !focusFreshListing(newestAction)) {
          rememberFocus(newestAction, null);
        }
      }
      reply(true);
    } else if (message.type === "feed-seed") {
      publishFeedTab(true);
      refreshFeedDetails(true);
      seedFeed();
      reply(true);
    } else if (message.type === "focus-travel-button") {
      const row = enabled && livePath.test(location.pathname) && shownListing?.path === location.pathname
        && Array.from(getRows()).find((item) => item.dataset.id === shownListing.id);
      if (row && isForeground()) row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      reply(Boolean(focusTravelButton(row)));
    } else if (message.type === "listing-ready" || message.type === "show-listing") {
      if (!message.manual && newerActionAvailable(message)) {
        log(message.type, message.id, "superseded");
        reply(false);
        return;
      }
      const candidate = getCandidateRow(message, message.manual);
      const row = candidate && (getTravelButton(candidate, false) || getDemandButton(candidate, false)) ? candidate : null;
      log(message.type, message.id, row ? "ready" : candidate ? "button-missing" : "row-unavailable");
      if (!row && candidate && !message.manual) candidates.get(message.id).switchReported = false;
      if (row && message.type === "show-listing") {
        if (message.manual) {
          manualFocusUntil = Date.now() + 20000;
          scan();
        }
        shownListing = { id: message.id, path: location.pathname };
        row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        if (message.manual || !currentConfirmation()?.button) {
          const editing = !message.manual && isEditing();
          if (editing) log("focus-deferred", message.id, "editing");
          rememberFocus(message, editing ? null : focusTravelButton(row));
        }
        if (autoClick && !message.manual && message.autoEligible && isForeground()
            && message.foundAt > lostFocusAt && !attempted.has(message.id)) {
          wasForeground = true;
          seen.delete(message.id);
          scan();
        }
      }
      reply(Boolean(row));
    } else if (message.type === "status") {
      ready.then(() => reply(status()));
      return true;
    } else if (message.type === "set-live-search") {
      ready.then(() => setLiveSearch(message.search, message.live === true))
        .then((ok) => reply({ ok })).catch(() => reply({ ok: false }));
      return true;
    } else if (message.type === "configure-tab") {
      ready.then(async () => {
        if (message.search && message.search !== currentSearch()) return reply({ error: true });
        if (message.liveOnly) {
          if (!livePath.test(location.pathname)) return reply({ error: true });
          if (enabled === message.enabled) return reply(status());
        }
        const config = await chrome.runtime.sendMessage({
          type: "save-tab-config", enabled: message.enabled, priceLimits: message.priceLimits ?? priceLimits,
          autoClick: message.liveOnly ? false : message.autoClick, feedName: message.feedName ?? feedName,
        });
        if (!config || config.error) return reply({ error: true });
        applyConfig(config);
        reply(status());
      }).catch(() => reply({ error: true }));
      return true;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.tradeDebugEnabled) debugEnabled = changes.tradeDebugEnabled.newValue === true;
    if (changes.pauseUntil) applyPause(changes.pauseUntil.newValue ?? 0);
    if (changes.travelKey) travelKey = normalizeTravelKey(changes.travelKey.newValue);
    if (!changes.delays) return;
    const next = changes.delays.newValue ?? delayDefaults;
    if (!validDelayRange(next)) return;
    const changed = next.minDelay !== delays.minDelay || next.maxDelay !== delays.maxDelay;
    delays = next;
    if (!changed) return;
    cancelActive();
    scan();
  });

  trackRecentListings();
  globalThis.setInterval?.(() => {
    publishFeedTab(true);
  }, 10000);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "data-id", "disabled", "aria-disabled", "hidden", "style"],
  });
})();
