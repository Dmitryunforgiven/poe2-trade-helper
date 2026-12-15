var delayDefaults = Object.freeze({ minDelay: 250, maxDelay: 250, cooldownSeconds: 5 });
var delayLimit = 60000;

function validCooldown(seconds) {
  return Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600;
}

function validDelayRange({ minDelay, maxDelay }) {
  return Number.isInteger(minDelay) && Number.isInteger(maxDelay)
    && minDelay >= 0 && minDelay <= maxDelay && maxDelay <= delayLimit;
}

function pickDelay({ minDelay, maxDelay }) {
  return minDelay + Math.floor(Math.random() * (maxDelay - minDelay + 1));
}

function normalizeTravelKey(binding) {
  if (typeof binding?.code !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(binding.code)
      || /^(?:(?:Alt|Control|Meta|Shift)(?:Left|Right)|Unidentified)$/.test(binding.code)
      || typeof binding.label !== "string" || !binding.label.trim()) return null;
  return { code: binding.code, label: binding.label.trim().slice(0, 24) };
}

function hasTravelKeyModifiers(event) {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing;
}

function travelKeyFromEvent(event) {
  if (hasTravelKeyModifiers(event) || ["AltGraph", "Dead", "Process", "Unidentified"].includes(event.key)) return null;
  const key = event.key === " " ? "Space" : event.key?.length === 1 ? event.key.toUpperCase() : event.key;
  const label = event.code?.startsWith("Numpad") ? `Num ${key}` : key;
  return normalizeTravelKey({ code: event.code, label });
}

var tradeCurrencies = Object.freeze(["exalted", "divine", "chaos"]);

function normalizePriceLimits(input) {
  const limits = {};
  for (const currency of tradeCurrencies) {
    const value = input?.[currency];
    if (Number.isSafeInteger(value) && value > 0) limits[currency] = value;
  }
  return limits;
}

function withinPriceLimit(quote, limits) {
  return Boolean(quote && tradeCurrencies.includes(quote.currency)
    && Number.isSafeInteger(quote.amount) && quote.amount > 0
    && Number.isSafeInteger(limits?.[quote.currency]) && quote.amount <= limits[quote.currency]);
}
