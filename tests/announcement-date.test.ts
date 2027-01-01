import assert from "node:assert/strict";
import test from "node:test";
import { announcementDate } from "../lib/announcement-date";

test("announcement dates keep the public and admin display formats", () => {
  const value = "2024-02-29T03:04:59";
  assert.equal(announcementDate(value, "ko"), "2024년 02월 29일");
  assert.equal(announcementDate(value, "date"), "2024-02-29");
  assert.equal(announcementDate(value, "minute"), "2024-02-29 03:04");
  assert.equal(announcementDate(value, "short"), "02-29 03:04");
});

test("an absolute timestamp is displayed in the viewer's local time", () => {
  const value = new Date(2026, 0, 1, 0, 5).toISOString();
  assert.equal(announcementDate(value, "minute"), "2026-01-01 00:05");
});

test("invalid announcement dates retain the original input", () => {
  for (const style of ["ko", "date", "minute", "short"] as const) {
    assert.equal(announcementDate("invalid", style), "invalid");
    assert.equal(announcementDate("", style), "");
  }
});
