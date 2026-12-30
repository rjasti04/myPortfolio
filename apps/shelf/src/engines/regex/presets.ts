/** Patterns to start from, each with a text to try it on. */
export interface RegexPreset {
  label: string;
  pattern: string;
  flags: string;
  text: string;
}

const EMAIL: RegexPreset = {
  label: "Email address",
  pattern: "[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}",
  flags: "g",
  text: "Contact team at hello@example.com or support@company.org for assistance.",
};

export const START = EMAIL;

export const PRESETS: readonly RegexPreset[] = [
  EMAIL,
  {
    label: "Web link",
    pattern:
      "https?:\\/\\/(?:www\\.)?[-a-zA-Z0-9@:%._\\+~#=]{1,256}\\.[a-zA-Z0-9()]{1,6}\\b[-a-zA-Z0-9()@:%_\\+.~#?&//=]*",
    flags: "g",
    text: "Visit https://rjasti.com or read the docs at https://github.com/rjasti04/rjWebApp today!",
  },
  {
    label: "IPv4 address",
    pattern: "\\b(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}\\b",
    flags: "g",
    text: "Router gateway: 192.168.1.1, DNS servers: 8.8.8.8 and 1.1.1.1, invalid: 999.300.1.1.",
  },
  {
    label: "ISO date",
    pattern: "(?<year>\\d{4})-(?<month>0[1-9]|1[0-2])-(?<day>0[1-9]|[12]\\d|3[01])",
    flags: "g",
    text: "Created on 2026-09-10 and scheduled release for 2026-12-31.",
  },
  {
    label: "UUID v4",
    pattern: "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    flags: "gi",
    text: "Session tokens: 4372d911-1d3d-44a6-9d4d-f6ad46953012 and 12345678-1234-4234-8234-123456789abc.",
  },
];

export const FLAGS: readonly { flag: string; meaning: string }[] = [
  { flag: "g", meaning: "Every match, not only the first" },
  { flag: "i", meaning: "Upper and lower case are the same" },
  { flag: "m", meaning: "^ and $ match at each line" },
  { flag: "s", meaning: "The dot matches a new line too" },
  { flag: "u", meaning: "Unicode characters count as one" },
  { flag: "y", meaning: "Each match starts where the last one ended" },
];
