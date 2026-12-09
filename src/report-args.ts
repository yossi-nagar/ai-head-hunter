import { ALERT_SITES, type AlertSite } from "./types.js";

export function parseSites(value: string): AlertSite[] {
  const sites = value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = sites.filter((s) => !(ALERT_SITES as readonly string[]).includes(s));
  if (bad.length || !sites.length) throw new Error(`--sites must list some of: ${ALERT_SITES.join(", ")}`);
  return [...new Set(sites)] as AlertSite[];
}

export function parseNumber(value: string, flag: string, min: number, max: number, integer = true): number {
  const n = Number(value);
  if (!(n >= min && n <= max) || (integer && !Number.isInteger(n))) throw new Error(`--${flag} must be ${integer ? "a whole number" : "a number"} from ${min} to ${max}`);
  return n;
}
