var poeTradeListingDetails = globalThis.poeTradeListingDetails ?? new Map();
var poeTradeQuotes = globalThis.poeTradeQuotes ?? new Map();
var poeTradeSearchQueries = new Map();
var poeTradeStatLabels = new Map();
var poeRenderedTiers = new WeakMap();

function tradeText(text, maxLength) {
  return typeof text === "string" ? text.replace(/\[([^\]|]+)(?:\|([^\]]+))?\]/g, (_, word, label) => label ?? word)
    .replace(/\s+/g, " ").trim().slice(0, maxLength) : "";
}

function tradeFee(value) {
  const amount = String(value ?? "").replace(/[\s,.'’]/g, "");
  return /^\d{1,15}$/.test(amount) ? Number(amount).toLocaleString("en-US") : "";
}

function tradeTier(value) {
  const tier = tradeText(value, 34).toUpperCase();
  return /^(?:[PST]\d{1,2})(?:\s*\+\s*[PST]\d{1,2}){0,3}$/.test(tier)
    ? tier.replace(/\s*\+\s*/g, " + ") : "";
}

function tradeCard(card) {
  if (!card || typeof card !== "object") return undefined;
  const lines = Array.isArray(card.lines) ? card.lines.slice(0, 32).flatMap((line) => {
    const text = tradeText(line?.text, 130);
    const tier = tradeTier(line?.tier);
    return text ? [{ text, kind: tradeText(line.kind, 14), ...(tier ? { tier } : {}) }] : [];
  }) : [];
  return {
    title: tradeText(card.title, 120), baseType: tradeText(card.baseType, 120),
    rarity: tradeText(card.rarity, 24), icon: tradeText(card.icon, 1500), lines,
  };
}

function tradeCardWithRenderedTiers(card, row) {
  if (!card) return card;
  const cached = poeRenderedTiers.get(row);
  if (cached?.source === card) return cached.result;
  const hasModifiers = card.lines.some((line) => line.kind === "mod" || line.kind === "implicit");
  const missing = card.lines.filter((line) => !line.tier && (!hasModifiers || line.kind === "mod" || line.kind === "implicit"))
    .map((line) => line.text);
  if (!missing.length) return card;
  const popup = row.querySelector?.(".item-popup, .item-popup__content") ?? row;
  const labels = new Map();
  for (const element of popup.querySelectorAll("div, span, small, li")) {
    const text = tradeText(element.textContent, 180);
    if (!/^[PST]\d/i.test(text)) continue;
    for (const stat of missing) {
      if (!text.endsWith(stat)) continue;
      const tier = tradeTier(text.slice(0, -stat.length));
      if (tier) labels.set(stat, labels.has(stat) && labels.get(stat) !== tier ? "" : tier);
    }
  }
  if (!labels.size) return card;
  const result = { ...card, lines: card.lines.filter((line) => !tradeTier(line.text)).map((line) =>
    line.tier || !labels.get(line.text) ? line : { ...line, tier: labels.get(line.text) }) };
  poeRenderedTiers.set(row, { source: card, result });
  return result;
}

async function decodeTradeQuery(id) {
  if (!id.startsWith("H4sI") || poeTradeSearchQueries.has(id)) return;
  try {
    const bytes = Uint8Array.from(atob(id.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    const data = await new Response(stream).json();
    if (!poeTradeSearchQueries.has(id)) poeTradeSearchQueries.set(id, data.query ?? data);
  } catch {
    // Short trade IDs and malformed links can still use the tab's own name.
  }
}

function describeTradeQuery(id) {
  const query = poeTradeSearchQueries.get(id);
  if (!query) return { title: "", filters: "", labels: [] };
  const humanize = (value) => String(value).split(/[._ -]+/).map((part) =>
    part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
  const type = query.filters?.type_filters?.disabled ? {} : query.filters?.type_filters?.filters ?? {};
  const category = typeof type.category?.option === "string" ? type.category.option.split(".").at(-1) : "";
  const title = [query.name, query.type].filter((value) => typeof value === "string").join(" · ")
    || (category ? humanize(category) : "");
  const filters = [];
  const labels = [];
  for (const [group, block] of Object.entries(query.filters ?? {})) {
    if (block?.disabled) continue;
    for (const [key, value] of Object.entries(block?.filters ?? {})) {
      if (key === "category" || value?.disabled || !value) continue;
      filters.push(formatRange(humanize(key), value, group === "trade_filters" && key === "price"));
    }
  }
  let unknown = 0;
  for (const group of Array.isArray(query.stats) ? query.stats : []) {
    if (group?.disabled || !Array.isArray(group?.filters)) continue;
    const stats = [];
    for (const filter of group.filters) {
      if (!filter || filter.disabled) continue;
      const label = poeTradeStatLabels.get(filter.id);
      if (!label) { unknown++; continue; }
      if (group.type !== "not") labels.push(label);
      stats.push(formatRange(label, filter.value ?? {}));
    }
    if (stats.length && group.type !== "and") {
      const operator = { not: "Exclude", count: "Match", weight: "Weighted", if: "If present" }[group.type];
      filters.push(`${operator ?? "Match"}${group.value ? " " + formatRange("", group.value).trim() : ""} (${stats.join(", ")})`);
    } else {
      filters.push(...stats);
    }
  }
  if (unknown) filters.push(`${unknown} more stat filter${unknown === 1 ? "" : "s"}`);
  return { title, filters: filters.filter(Boolean).join(" · "), labels };
}

function formatRange(label, { min, max, option }, price = false) {
  const bounds = [typeof min === "number" ? `≥ ${min}` : "",
    typeof max === "number" ? `≤ ${max}` : ""].filter(Boolean).join(" ");
  const choice = option != null && option !== "any" ? String(option) : "";
  return [label, ...(price ? [bounds, choice] : [choice, bounds])].filter(Boolean).join(" ");
}

function matchingTradeMods(mods, labels, card) {
  const normalize = (value) => value.toLowerCase().replace(/\[[^\]|]+\|([^\]]+)\]/g, "$1")
    .replace(/[+-]?(?:\d+(?:\.\d+)?|#)/g, "#").replace(/\s+/g, " ").trim();
  const templates = new Set(labels.map(normalize));
  const tiers = new Map(card?.lines.filter((line) => line.tier).map((line) => [line.text, line.tier]));
  return Array.from(new Set(mods.filter((mod) => templates.has(normalize(mod))))).slice(0, 3).map((mod) => {
    const text = tradeText(mod, 130);
    const tier = tiers.get(text);
    return tier ? `[${tier}] ${text}` : text;
  }).join(" · ");
}

(() => {
  if (globalThis.poeTravelBridgeReady) return;
  globalThis.poeTravelBridgeReady = true;
  const cells = new Map();
  let travel = null;
  const page = /^\/trade\/search\/poe2\//;

  function sendCell() {
    if (!travel || !cells.has(travel.id) || Date.now() - travel.startedAt > 1500) return;
    const { id, startedAt } = travel;
    travel = null;
    const quote = poeTradeQuotes.get(id);
    const price = quote?.amount > 0 && quote.currency.trim()
      ? quote.amount + " " + quote.currency.trim() : "";
    send({ type: "overlay-mark", startedAt, ...cells.get(id), price });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type === "poe2-overlay-query") {
      const { id, query } = event.data;
      if (typeof id === "string" && query && typeof query === "object") {
        poeTradeSearchQueries.set(id, query);
        if (poeTradeSearchQueries.size > 30) poeTradeSearchQueries.delete(poeTradeSearchQueries.keys().next().value);
      }
      return;
    }
    if (event.data?.type === "poe2-overlay-stats" && Array.isArray(event.data.stats)) {
      for (const pair of event.data.stats.slice(0, 20000)) {
        if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
          poeTradeStatLabels.set(pair[0], pair[1]);
        }
      }
      return;
    }
    if (event.data?.type !== "poe2-overlay-cells" || !Array.isArray(event.data.cells)) return;
    for (const cell of event.data.cells.slice(0, 100)) {
      if (!cell || typeof cell.id !== "string" || !/^[a-f0-9]{64}$/i.test(cell.id)) continue;
      // Invalidate a prior quote even when a new response has no usable price.
      const previous = poeTradeQuotes.get(cell.id);
      poeTradeQuotes.delete(cell.id);
      if (cell.quote && typeof cell.quote.currency === "string" && Number.isFinite(cell.quote.amount)) {
        // An in-flight authorization checks identity to detect even a change and reversal.
        const { amount, currency } = cell.quote;
        const quote = previous?.amount === amount && previous.currency === currency
          ? previous : { amount, currency };
        quote.receivedAt = Date.now();
        poeTradeQuotes.set(cell.id, quote);
      }
      if (typeof cell.name === "string" && cell.name.trim()) {
        poeTradeListingDetails.set(cell.id, {
          name: cell.name.trim().slice(0, 160),
          price: typeof cell.price === "string" ? cell.price.trim().slice(0, 60) : "",
          fee: tradeFee(cell.fee),
          card: tradeCard(cell.card),
          mods: Array.isArray(cell.mods) ? cell.mods.slice(0, 40).filter((mod) => typeof mod === "string") : [],
        });
      }
      const { x, y, w, h } = cell;
      if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0
          || w < 1 || h < 1 || x + w > 24 || y + h > 24) continue;
      cells.delete(cell.id);
      cells.set(cell.id, { x, y, w, h });
    }
    while (poeTradeQuotes.size > 2000) poeTradeQuotes.delete(poeTradeQuotes.keys().next().value);
    while (cells.size > 2000) cells.delete(cells.keys().next().value);
    while (poeTradeListingDetails.size > 2000) {
      poeTradeListingDetails.delete(poeTradeListingDetails.keys().next().value);
    }
    sendCell();
  });

  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element && event.target.closest("button.direct-btn");
    if (!button || !page.test(location.pathname) || !document.hasFocus()) return;
    const row = button.closest(".resultset .row[data-id]:not(.exchange)");
    const label = button.textContent.replace(/\s+/g, " ").trim().toLowerCase();
    if (!row || !/^(?:travel to hideout|(?:in demand\. )?teleport anyway\??)$/.test(label)) return;

    travel = { id: row.dataset.id, startedAt: Date.now() };
    if (!cells.has(travel.id)) {
      send({ type: "overlay-clear", startedAt: travel.startedAt });
    }
    sendCell();
  }, true);
})();
  function send(message) {
    try { chrome.runtime?.sendMessage(message).catch(() => {}); }
    catch { /* The extension may have been reloaded while this tab stayed open. */ }
  }
