"use client";

import { ExternalLink } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { FamilyMember } from "./family-card";
import { ReminderDeliverySection } from "./reminder-delivery-section";

interface MemberDrawerProps {
  member: FamilyMember | null;
  /** The family portal: name, email, role and access are changed there (Phase 27). */
  portalUrl: string;
  onClose: () => void;
  onSaved: () => void;
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "·";
}

/**
 * A family member, as the calendar keeps them (Phase 27). Who they are and
 * whether they may open the calendar is the portal's; here an admin picks the
 * color the calendar shows them in, and how their reminders reach them.
 */
export function MemberDrawer({ member, portalUrl, onClose, onSaved }: MemberDrawerProps) {
  const [color, setColor] = useState("#c2410c");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (member) setColor(member.color);
    setError(null);
  }, [member]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!member) return;
    if (color === member.color) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/admin/members/${member.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ color }),
      });
      if (!res.ok) throw new Error(`Save failed (${res.status})`);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const rows: Array<[string, string]> = member
    ? [
        ["Email", member.email],
        ["Role", member.role === "admin" ? "Admin" : "Member"],
        ["Calendar", member.banned ? "No access" : "Has access"],
      ]
    : [];

  return (
    <Sheet open={member !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex flex-col overflow-y-auto p-0">
        <SheetHeader className="flex-row items-center gap-4 border-b border-rule p-6 pb-5">
          <div
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full font-display text-xl text-white"
            style={{ backgroundColor: color }}
            aria-hidden
          >
            {initial(member?.name ?? "")}
          </div>
          <div className="min-w-0 flex-1">
            <SheetTitle className="truncate">{member?.name ?? ""}</SheetTitle>
            <SheetDescription>Their color, and how their reminders reach them.</SheetDescription>
          </div>
        </SheetHeader>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-6 p-6">
          <section className="flex flex-col gap-3">
            <dl className="flex flex-col gap-1">
              {rows.map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-3 py-1 text-sm">
                  <dt className="font-display text-xs italic tracking-wide text-muted-foreground">
                    {label}
                  </dt>
                  <dd className="truncate">{value}</dd>
                </div>
              ))}
            </dl>
            <a
              href={`${portalUrl}/admin/people`}
              className="inline-flex items-center gap-1.5 self-start text-sm text-primary underline-offset-4 hover:underline"
            >
              Change name, email, role or access in the portal
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <div className="flex items-center justify-between rounded-lg border border-rule bg-paper-warm/50 p-3">
              <Label
                htmlFor="mdrawer-color"
                className="font-display text-xs italic tracking-wide text-muted-foreground"
              >
                Color
              </Label>
              <div className="flex items-center gap-3">
                <span
                  className="h-8 w-8 rounded-full ring-1 ring-rule"
                  style={{ backgroundColor: color }}
                  aria-hidden
                />
                <input
                  id="mdrawer-color"
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-7 w-14 cursor-pointer rounded border border-rule bg-background"
                />
                <span className="tabular-nums text-[11px] text-muted-foreground">{color}</span>
              </div>
            </div>
          </section>

          {member && <ReminderDeliverySection userId={member.id} />}

          {error && <p className="text-sm text-destructive">{error}</p>}

          <div className="mt-auto flex justify-end gap-2 border-t border-rule pt-4">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving} className="rounded-full px-5">
              Save changes
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
