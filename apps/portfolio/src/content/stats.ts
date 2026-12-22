export interface Stat {
  /** The number the counter climbs to. */
  value: string;
  suffix: string;
  label: string;
}

export const STATS: Stat[] = [
  {
    value: "8",
    suffix: "+",
    label: "Years of experience",
  },
  {
    value: "50",
    suffix: "+",
    label: "Projects delivered",
  },
  {
    value: "1",
    suffix: "M+",
    label: "Events per second",
  },
  {
    value: "30",
    suffix: "%",
    label: "Cost reduction",
  },
  {
    value: "40",
    suffix: "%",
    label: "Lower latency",
  },
  {
    value: "99.9",
    suffix: "%",
    label: "Uptime",
  },
];
