"use client";

import { useEffect, useState } from "react";
import { portalHref, refusalOf, retryDelay } from "@/lib/portal";

/** Who is signed in (`GET /api/v1/users/me`): the portal's name, email and role, homecal's color. */
export interface Me {
  id: string;
  name: string;
  email: string;
  role: string;
  color: string;
  portalUrl: string;
}

/** What to show instead of the page: no calendar access, or waiting for the API or the portal. */
export type SessionGate =
  | { kind: "no_access"; portalUrl: string }
  | { kind: "waiting"; what: "api" | "portal" };

/**
 * The signed-in family member (Phase 27). Signed out, the browser goes to the
 * portal's sign-in, which comes back to this page. When the API or the portal
 * doesn't answer (a few seconds while a deploy restarts one), it waits and
 * asks again instead of losing its place. Routing convenience only: the API
 * asks the portal on every request.
 */
export function useAuthRedirect(_requireAuth = true) {
  const [session, setSession] = useState<{ user: Me } | null>(null);
  const [gate, setGate] = useState<SessionGate | null>(null);

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const check = async (attempt: number) => {
      let status = 0;
      let body: unknown = null;
      try {
        const res = await fetch("/api/v1/users/me", { credentials: "include", cache: "no-store" });
        status = res.status;
        body = await res.json().catch(() => null);
      } catch {
        status = 0;
      }
      if (cancelled) return;
      if (status === 200 && body) {
        setGate(null);
        setSession({ user: body as Me });
        return;
      }
      const refusal = refusalOf(status, body);
      if (refusal?.error === "signed_out") {
        window.location.assign(portalHref(refusal.signInUrl, window.location.href));
        return;
      }
      if (refusal?.error === "no_access") {
        setGate({ kind: "no_access", portalUrl: refusal.portalUrl });
        return;
      }
      setGate({ kind: "waiting", what: status === 503 ? "portal" : "api" });
      retry = setTimeout(() => void check(attempt + 1), retryDelay(attempt));
    };
    void check(0);
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, []);

  return { session, isPending: session === null, gate };
}
