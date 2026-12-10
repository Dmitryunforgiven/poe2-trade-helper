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
