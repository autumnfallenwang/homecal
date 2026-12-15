import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { log } from "./lib/logger.js";
import { startDigestScheduler } from "./services/digest-scheduler.js";
import { startHomeDevicesScheduler } from "./services/home-devices-scheduler.js";
import { startFamilySync } from "./services/members.js";
import { startReminderScheduler } from "./services/reminder-scheduler.js";

const port = Number(process.env.API_PORT) || 3001;

serve({ fetch: app.fetch, port }, (info) => {
  log.info({ event: "server.start", port: info.port }, "homecal api started");
  startReminderScheduler();
  startDigestScheduler();
  startHomeDevicesScheduler();
  // Phase 27: the family from homeportal, at boot and every five minutes.
  startFamilySync();
});
