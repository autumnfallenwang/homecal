import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { deviceTokens, eventAssignees, eventReminders, events, users } from "../db/schema.js";
import { log } from "../lib/logger.js";
import { type ApnsConfig, getApnsConfig, type PushPayload, sendPush } from "./apns.js";
import { type EmailConfig, getEmailConfig, sendReminderEmail } from "./email.js";

/** A speaker reminder nobody played is retired this long after it was due. */
export const SPEAKER_REMINDER_EXPIRY_MS = 30 * 60_000;

export function formatReminderBody(minutesBefore: number): string {
  if (minutesBefore === 0) return "now";
  if (minutesBefore < 60) {
    return minutesBefore === 1 ? "in 1 minute" : `in ${minutesBefore} minutes`;
  }
  if (minutesBefore === 60) return "in 1 hour";
  if (minutesBefore < 1440) {
    const hours = Math.round(minutesBefore / 60);
    return hours === 1 ? "in 1 hour" : `in ${hours} hours`;
  }
  if (minutesBefore === 1440) return "tomorrow";
  const days = Math.round(minutesBefore / 1440);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

export interface DispatchFns {
  pushFn?: (
    config: ApnsConfig,
    token: string,
    payload: PushPayload,
  ) => Promise<{ success: boolean; reason?: string }>;
  emailFn?: (
    config: EmailConfig,
    to: string,
    subject: string,
    body: string,
  ) => Promise<{ success: boolean; error?: string }>;
}

export async function checkDueReminders(fns?: DispatchFns): Promise<number> {
  // Find reminders that are due and haven't been sent
  const dueReminders = await db
    .select({
      reminderId: eventReminders.id,
      eventId: eventReminders.eventId,
      minutesBefore: eventReminders.minutesBefore,
      channel: eventReminders.channel,
      eventTitle: events.title,
      eventStart: events.start,
    })
    .from(eventReminders)
    .innerJoin(events, eq(eventReminders.eventId, events.id))
    .where(
      and(
        isNull(eventReminders.sentAt),
        sql`${events.start} - (${eventReminders.minutesBefore} * interval '1 minute') <= now()`,
      ),
    );

  if (dueReminders.length === 0) return 0;

  const apnsConfig = getApnsConfig();
  const emailConfig = getEmailConfig();
  const push = fns?.pushFn ?? sendPush;
  const email = fns?.emailFn ?? sendReminderEmail;
  let sentCount = 0;

  for (const reminder of dueReminders) {
    // Phase 26: speaker reminders are held and played by the speakers (they
    // stamp sentAt when they report it rang). One no speaker played is retired
    // here half an hour after it was due, so it stops being re-selected.
    if (reminder.channel === "speaker") {
      const dueAt = reminder.eventStart.getTime() - reminder.minutesBefore * 60_000;
      if (Date.now() - dueAt > SPEAKER_REMINDER_EXPIRY_MS) {
        await db
          .update(eventReminders)
          .set({ sentAt: new Date() })
          .where(eq(eventReminders.id, reminder.reminderId));
      }
      continue;
    }

    // Get all assignees for this event, with how each wants reminders delivered.
    // Phase 27: not members the portal no longer gives the calendar.
    const assignees = await db
      .select({ userId: eventAssignees.userId, delivery: users.reminderDelivery })
      .from(eventAssignees)
      .innerJoin(users, eq(eventAssignees.userId, users.id))
      .where(and(eq(eventAssignees.eventId, reminder.eventId), eq(users.active, true)));

    if (assignees.length === 0) {
      await db
        .update(eventReminders)
        .set({ sentAt: new Date() })
        .where(eq(eventReminders.id, reminder.reminderId));
      continue;
    }

    // Only members whose delivery includes this row's channel (Phase 26; the
    // default ["email", "push"] keeps the old behaviour).
    const assigneeIds = assignees
      .filter((a) => a.delivery.includes(reminder.channel))
      .map((a) => a.userId);
    if (assigneeIds.length === 0) {
      await db
        .update(eventReminders)
        .set({ sentAt: new Date() })
        .where(eq(eventReminders.id, reminder.reminderId));
      continue;
    }
    const bodyText = formatReminderBody(reminder.minutesBefore);

    let deliveryOk = true;

    if (reminder.channel === "email") {
      // Get assignees' email addresses
      const assigneeUsers = await db
        .select({ email: users.email })
        .from(users)
        .where(
          sql`${users.id} IN (${sql.join(
            assigneeIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        );

      for (const user of assigneeUsers) {
        if (!emailConfig && !fns?.emailFn) {
          log.warn(
            { event: "reminder.dispatch.email_skipped", reason: "email_not_configured" },
            "email not configured, skipping reminder",
          );
          deliveryOk = false;
          continue;
        }
        const config = emailConfig as EmailConfig;
        const result = await email(
          config,
          user.email,
          `Reminder: ${reminder.eventTitle}`,
          `${reminder.eventTitle} — ${bodyText}`,
        );
        if (result.success) {
          log.info(
            {
              event: "reminder.dispatch.email",
              reminder_id: reminder.reminderId,
              event_id: reminder.eventId,
            },
            "email reminder dispatched",
          );
        } else {
          log.error(
            {
              event: "reminder.dispatch.email_fail",
              reminder_id: reminder.reminderId,
              err: result.error,
            },
            "email send failed",
          );
          deliveryOk = false;
        }
      }
    } else if (reminder.channel === "push") {
      // Get device tokens for all assignees
      const tokens = await db
        .select({ id: deviceTokens.id, token: deviceTokens.token })
        .from(deviceTokens)
        .where(
          and(
            sql`${deviceTokens.userId} IN (${sql.join(
              assigneeIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
            eq(deviceTokens.platform, "ios"),
          ),
        );

      const payload: PushPayload = {
        title: reminder.eventTitle,
        body: bodyText,
      };

      for (const device of tokens) {
        if (!apnsConfig && !fns?.pushFn) {
          log.warn(
            { event: "reminder.dispatch.push_skipped", reason: "apns_not_configured" },
            "APNs not configured, skipping push reminder",
          );
          continue;
        }
        const config = apnsConfig as ApnsConfig;
        const result = await push(config, device.token, payload);

        if (
          !result.success &&
          (result.reason === "BadDeviceToken" || result.reason === "Unregistered")
        ) {
          await db.delete(deviceTokens).where(eq(deviceTokens.id, device.id));
          log.info(
            {
              event: "device_token.purge",
              token_id: device.id,
              reason: result.reason,
            },
            "purged stale device token",
          );
        } else if (result.success) {
          log.info(
            {
              event: "reminder.dispatch.push",
              reminder_id: reminder.reminderId,
              event_id: reminder.eventId,
            },
            "push reminder dispatched",
          );
        }
      }
    }

    // Only mark reminder as sent if delivery succeeded (otherwise retry next tick)
    if (deliveryOk) {
      await db
        .update(eventReminders)
        .set({ sentAt: new Date() })
        .where(eq(eventReminders.id, reminder.reminderId));
      sentCount++;
    }
  }

  return sentCount;
}

export function startReminderScheduler(intervalMs = 60000): NodeJS.Timeout {
  log.info(
    { event: "reminder.scheduler.start", interval_ms: intervalMs },
    "reminder scheduler started",
  );

  // Run immediately on start
  checkDueReminders().catch((err) =>
    log.error({ event: "reminder.scheduler.error", err }, "reminder scheduler tick failed"),
  );

  return setInterval(() => {
    checkDueReminders().catch((err) =>
      log.error({ event: "reminder.scheduler.error", err }, "reminder scheduler tick failed"),
    );
  }, intervalMs);
}
