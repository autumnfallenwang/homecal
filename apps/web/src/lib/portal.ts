// Family members sign in to homeportal, not here (Phase 27). The API asks the
// portal on every request and passes on its refusals; these turn one into
// where the browser goes next.
//
//   401 { error: "signed_out", signInUrl }   the portal's sign-in, then back to this page
//   403 { error: "no_access", portalUrl }    the "no access" screen
//   503 { error: "portal_unavailable" }      wait and ask again: never a reason to sign in again

export type Refusal =
  | { error: "signed_out"; signInUrl: string }
  | { error: "no_access"; portalUrl: string };

/** The portal's refusal in an API answer, if it is one. */
export function refusalOf(status: number, body: unknown): Refusal | null {
  const b = body as { error?: unknown; signInUrl?: unknown; portalUrl?: unknown } | null;
  if (status === 401 && b?.error === "signed_out" && typeof b.signInUrl === "string")
    return { error: "signed_out", signInUrl: b.signInUrl };
  if (status === 403 && b?.error === "no_access" && typeof b.portalUrl === "string")
    return { error: "no_access", portalUrl: b.portalUrl };
  return null;
}

/** A portal page that comes back to `here` afterwards. The portal only returns to registered apps. */
export function portalHref(pageUrl: string, here: string): string {
  return `${pageUrl}?return=${encodeURIComponent(here)}`;
}

/** How long to wait before asking again when the API or the portal doesn't answer: 1, 2, 4, 8, then every 10 s. */
export function retryDelay(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 10_000);
}
