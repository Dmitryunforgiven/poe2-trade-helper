(() => {
  const marker = Symbol.for("poe2-live-travel.trade-response");
  const siteFetch = window.fetch;
  if (siteFetch[marker]) return;
  const isTradeFetch = /^\/api\/trade\/fetch\//;
  const isSearch = /^\/api\/trade\/search\//;

  function publish(type, fields) {
    window.postMessage({ type, ...fields }, location.origin);
  }

  function propertyText(property) {
    const { name, values, displayMode } = property;
    const parts = Array.isArray(values) ? values.map((value) => value[0]).filter(Boolean) : [];
    if (displayMode === 4) return "";
    if (displayMode === 3) return name?.replace(/%(\d+)/g, (_, index) => parts[index] ?? "");
    if (displayMode === 1) return [...parts, name].filter(Boolean).join(" ");
    return [name, parts.join(", ")].filter(Boolean).join(": ");
  }

  function describeItem(item) {
    const lines = [];
    function add(kind, group, format) {
      if (!Array.isArray(group)) return;
      for (const value of group) {
        const text = value && format(value);
        if (typeof text === "string" && text.trim()) lines.push({ kind, text });
      }
    }
    function addMods(kind, key) {
      const group = item[key + "Mods"];
      if (!Array.isArray(group)) return;
      const hashes = item.extended?.hashes?.[key];
      const mods = item.extended?.mods?.[key];
      for (const [index, mod] of group.entries()) {
        const text = mod?.description ?? mod;
        if (typeof text !== "string" || !text.trim()) continue;
        const hash = typeof mod?.hash === "string" && Array.isArray(hashes)
          ? hashes.find((entry) => Array.isArray(entry) && entry[0] === mod.hash)
          : Array.isArray(hashes) && hashes.length === group.length ? hashes[index] : undefined;
        const indexes = Array.isArray(hash?.[1]) ? hash[1] : [];
        const tiers = Array.isArray(mods) ? indexes.map((index) => validTier(mods[index]?.tier)) : [];
        const tier = validTier(mod?.tier) || (tiers.length && tiers.every(Boolean) ? tiers.join(" + ") : undefined);
        lines.push(tier ? { kind, text, tier } : { kind, text });
      }
    }
    const metrics = [["pdps", "Physical DPS"], ["edps", "Elemental DPS"], ["dps", "Total DPS"]];
    for (const [key, label] of metrics) {
      let value = item.extended?.[key];
      if (key === "pdps" && !Number.isFinite(value) && Array.isArray(item.properties)) {
        const damage = item.properties.find((property) => property?.name === "Physical Damage")?.values?.[0]?.[0];
        const speed = item.properties.find((property) => property?.name === "Attacks per Second")?.values?.[0]?.[0];
        const range = typeof damage === "string" && damage.match(/^\s*(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*$/);
        if (range && speed && Number(speed) > 0) value = Math.round((Number(range[1]) + Number(range[2])) * Number(speed) * 50) / 100;
      }
      if (Number.isFinite(value) && value > 0) lines.push({ kind: "metric", text: `${label}: ${value}` });
    }
    if (Number.isFinite(item.ilvl)) lines.push({ kind: "property", text: `Item Level: ${item.ilvl}` });
    for (const group of [item.properties, item.notableProperties, item.additionalProperties, item.grantedSkills]) {
      add("property", group, propertyText);
    }
    for (const group of [item.requirements, item.weaponRequirements]) add("requirement", group, propertyText);
    for (const key of ["enchant", "rune", "bonded", "implicit"]) {
      addMods("implicit", key);
    }
    for (const key of ["explicit", "fractured", "crafted", "desecrated"]) {
      addMods("mod", key);
    }
    for (const flag of ["corrupted", "sanctified", "unmodifiable"]) {
      if (item[flag]) lines.push({ kind: "flag", text: flag[0].toUpperCase() + flag.slice(1) });
    }
    return { title: item.name, baseType: item.typeLine || item.baseType, icon: item.icon, rarity: item.rarity, lines };
  }

  function validTier(tier) {
    return typeof tier === "string" && /^(?:[PST]\d{1,2})(?:\s*\+\s*[PST]\d{1,2}){0,3}$/i.test(tier.trim())
      ? tier.trim().toUpperCase() : "";
  }

  window.fetch = function (...args) {
    const request = Reflect.apply(siteFetch, this, args);
    request.then((response) => {
      if (!response.ok || !response.url) return;
      const url = new URL(response.url);
      if (url.origin !== location.origin) return;
      if (isSearch.test(url.pathname) && typeof args[1]?.body === "string") {
        const { query } = JSON.parse(args[1].body);
        if (query) return response.clone().json().then(({ id }) => {
          if (typeof id === "string") publish("poe2-overlay-query", { id, query });
        });
      }
      if (url.pathname === "/api/trade/data/stats") {
        return response.clone().json().then(({ result }) => {
          if (!Array.isArray(result)) return;
          const stats = result.flatMap(({ entries }) => Array.isArray(entries)
            ? entries.map(({ id, text }) => [id, text]) : []);
          publish("poe2-overlay-stats", { stats });
        });
      }
      if (!isTradeFetch.test(url.pathname)) return;
      return response.clone().json().then((data) => {
        if (!Array.isArray(data.result)) return;
        const cells = data.result.flatMap(({ id, listing, item }) => {
          if (!listing || !item) return [];
          const { x, y } = listing.hideout_token && listing.stash ? listing.stash : {};
          const { w, h } = item;
          const name = [item.name, item.typeLine || item.baseType].filter(Boolean).join(" ");
          const price = listing.price && [listing.price.amount, listing.price.currency].join(" ");
          const quote = listing.price && { amount: listing.price.amount, currency: listing.price.currency };
          const card = describeItem(item);
          const mods = card.lines.filter(({ kind }) => kind === "mod" || kind === "implicit").map(({ text }) => text);
          const fee = listing.fee?.amount ?? listing.fee ?? listing.goldFee;
          return [{ id, x, y, w, h, name, price, quote, fee, mods, card }];
        });
        if (cells.length) window.postMessage({ type: "poe2-overlay-cells", cells }, location.origin);
      });
    }).catch(() => {});
    return request;
  };
  Object.defineProperty(window.fetch, marker, { value: true });
})();
