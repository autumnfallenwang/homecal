import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  deviceTokens,
  eventAssignees,
  eventLogs,
  eventReminders,
  events,
  series,
  users,
} from "../../src/db/schema.js";

describe("schema", () => {
  describe("table names", () => {
    it("uses correct table names", () => {
      expect(getTableName(users)).toBe("users");
      expect(getTableName(events)).toBe("events");
      expect(getTableName(eventLogs)).toBe("event_logs");
      expect(getTableName(eventAssignees)).toBe("event_assignees");
      expect(getTableName(eventReminders)).toBe("event_reminders");
      expect(getTableName(deviceTokens)).toBe("device_tokens");
      expect(getTableName(series)).toBe("series");
    });
  });

  describe("users table", () => {
    const columns = getTableColumns(users);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(
        expect.arrayContaining([
          "id",
          "name",
          "email",
          "color",
          "role",
          "banned",
          "banReason",
          "createdAt",
          "updatedAt",
        ]),
      );
    });

    it("does not have passwordHash column", () => {
      expect(Object.keys(columns)).not.toContain("passwordHash");
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });
  });

  it("Better Auth's sessions, accounts and verifications are gone (Phase 27 cleanup)", async () => {
    const schema = await import("../../src/db/schema.js");
    for (const table of ["sessions", "accounts", "verifications"])
      expect(table in schema).toBe(false);
    expect("apikeys" in schema).toBe(true);
  });

  describe("events table", () => {
    const columns = getTableColumns(events);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(
        expect.arrayContaining([
          "id",
          "title",
          "location",
          "description",
          "start",
          "end",
          "ownerId",
          "seriesId",
          "private",
          "createdAt",
          "updatedAt",
        ]),
      );
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });

    it("defaults private to false", () => {
      expect(columns.private.hasDefault).toBe(true);
    });
  });

  describe("eventAssignees table", () => {
    const columns = getTableColumns(eventAssignees);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(expect.arrayContaining(["id", "eventId", "userId"]));
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });
  });

  describe("eventLogs table", () => {
    const columns = getTableColumns(eventLogs);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(
        expect.arrayContaining(["id", "eventId", "userId", "action", "changes", "timestamp"]),
      );
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });

    it("has nullable changes column", () => {
      expect(columns.changes.notNull).toBe(false);
    });
  });

  describe("eventReminders table", () => {
    const columns = getTableColumns(eventReminders);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(
        expect.arrayContaining(["id", "eventId", "minutesBefore", "createdAt"]),
      );
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });
  });

  describe("deviceTokens table", () => {
    const columns = getTableColumns(deviceTokens);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(
        expect.arrayContaining(["id", "userId", "platform", "token", "createdAt", "updatedAt"]),
      );
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });
  });

  describe("series table", () => {
    const columns = getTableColumns(series);

    it("has all required columns", () => {
      expect(Object.keys(columns)).toEqual(
        expect.arrayContaining([
          "id",
          "startDate",
          "endDate",
          "startTime",
          "endTime",
          "repeatEvery",
          "repeatUnit",
          "weekDays",
          "monthDay",
          "createdAt",
        ]),
      );
    });

    it("has uuid primary key with default", () => {
      expect(columns.id.dataType).toBe("string");
      expect(columns.id.hasDefault).toBe(true);
    });
  });
});
