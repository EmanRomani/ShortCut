// Noise filter: decides which captured requests are dropped before ranking.

import type { DropReason } from "./types";

const KEPT_RESOURCE_TYPES = new Set(["xhr", "fetch"]);

/**
 * Known analytics / telemetry paths. Kept narrow on purpose: demo APIs like
 * /api/events and /api/track must never match.
 */
export const DEFAULT_ANALYTICS_PATTERNS: RegExp[] = [
  /\/cdn-cgi\/(rum|beacon|zaraz|challenge-platform)\b/i,
  /\/(analytics|telemetry|beacon|pixel|gtag|gtm)(\/|\.|\?|$)/i,
  /\/(g|j|r)\/collect(\/|\?|$)/i,
  /\/collect(\?|$)/i,
];

/** Headers the browser sets on its own; never part of a compiled tool or a prereq match. */
export const BROWSER_HEADERS =
  /^(user-agent|accept(-.*)?|referer|origin|host|connection|content-length|sec-.*|cache-control|pragma|dnt|upgrade-insecure-requests|priority)$/i;

/** Credential headers; never stored in a compiled tool unless filled from a prereq. */
export const SECRET_HEADERS = /^(cookie|authorization|proxy-authorization|x-api-key|x-auth-token)$/i;

export interface FilterInput {
  resourceType: string;
  url: string;
  method: string;
}

/** Returns why a request should be dropped, or null to keep it. */
export function dropReasonFor(
  req: FilterInput,
  siteHostname: string,
  analyticsPatterns: RegExp[] = DEFAULT_ANALYTICS_PATTERNS,
): DropReason | null {
  if (!KEPT_RESOURCE_TYPES.has(req.resourceType.toLowerCase())) return "resource_type";
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return "bad_url";
  }
  if (url.hostname.toLowerCase() !== siteHostname.toLowerCase()) return "other_domain";
  if (req.method.toUpperCase() === "OPTIONS") return "preflight";
  const pathAndQuery = url.pathname + url.search;
  if (analyticsPatterns.some((re) => re.test(pathAndQuery))) return "analytics";
  return null;
}
