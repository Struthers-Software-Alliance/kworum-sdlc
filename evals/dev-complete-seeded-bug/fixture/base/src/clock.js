/** @typedef {{ now(): number }} Clock */
export const systemClock = { now: () => Date.now() };
