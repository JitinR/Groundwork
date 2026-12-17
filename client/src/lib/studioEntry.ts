// Only allowlisted studio routes can resume from an authentication screen.
// Keep room dimensions in browser history state, never in a login URL.
export function studioDestination(value: unknown): string | null {
  if (value === "/trial" || value === "/trial/monitor") return value;
  if (typeof value === "string" && /^\/trial#group=[a-f0-9]{32}$/.test(value)) return value;
  if (typeof value !== "string" || !/^\/design(?:\?device=shared)?(?:#room\?[a-zA-Z0-9._=&%+-]{1,256})?$/.test(value)) return null;
  return value;
}

export function studioEntry(pathname: string, search: string, hash: string) {
  const path = pathname.toLowerCase().replace(/\/+$/, "");
  if (path === "/trial/monitor") return path;
  if (path === "/trial") return studioDestination(path + hash) ?? "/trial";
  if (path !== "/design") return null;
  const shared = new URLSearchParams(search).get("device") === "shared";
  const base = shared ? "/design?device=shared" : "/design";
  return studioDestination(base + hash) ?? base;
}
