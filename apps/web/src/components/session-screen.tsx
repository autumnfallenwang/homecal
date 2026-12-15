"use client";

import type { SessionGate } from "@/hooks/use-auth-redirect";

/** In place of a page: no calendar access, or waiting for the API or the portal (Phase 27). */
export function SessionScreen({ gate }: { gate: SessionGate }) {
  if (gate.kind === "waiting") {
    return (
      <main className="flex min-h-dvh items-center justify-center px-4">
        <output className="text-sm text-muted-foreground">
          {gate.what === "portal"
            ? "Sign-in isn't answering right now. Trying again…"
            : "Can't reach the calendar right now. Trying again…"}
        </output>
      </main>
    );
  }
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col items-center justify-center gap-5 px-4 text-center">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-light tracking-tight">
          No access to the calendar
        </h1>
        <p className="text-sm text-muted-foreground">
          You're signed in, but the calendar isn't one of your apps. A portal admin can give you
          access.
        </p>
      </div>
      <a
        href={gate.portalUrl}
        className="inline-flex min-h-11 items-center justify-center rounded-full border border-border px-5 text-sm font-medium hover:bg-secondary"
      >
        Back to the portal
      </a>
    </main>
  );
}
