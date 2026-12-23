import { expect, it } from "vitest";
import { fallbackFilename, filenameFrom } from "@/domain/export";

it.each([
  ['attachment; filename="jobs.csv"', "jobs.csv"],
  ["attachment; filename=jobs.csv", "jobs.csv"],
  ["attachment; filename*=UTF-8''jobs%20%C3%A9.csv; filename=\"other.csv\"", "jobs é.csv"],
  ["attachment; filename*=UTF-8''%E0%A4%A; filename=\"plain.csv\"", "plain.csv"],
  ['attachment; filename="../../etc/jobs.csv"', "jobs.csv"],
  ['attachment; filename="..\\jobs\u0007.csv"', "jobs.csv"],
  ["attachment", null],
  ["", null],
  [null, null],
])("reads the file's name from %s", (header, name) => {
  expect(filenameFrom(header)).toBe(name);
});

it("names a file by its day where the server does not", () => {
  expect(fallbackFilename("xlsx", new Date("2026-12-23T23:00:00Z"))).toBe("hunter-applications-20261223.xlsx");
});
