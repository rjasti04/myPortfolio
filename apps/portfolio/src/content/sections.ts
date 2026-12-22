export type SectionId = "home" | "about" | "resume" | "hobbies" | "apps" | "activity" | "ai" | "contact";

export interface SectionInfo {
  id: SectionId;
  label: string;
  icon: string;
}

/** In navigation order, which is also what the 1-8 shortcuts follow. */
export const SECTIONS: readonly SectionInfo[] = [
  { id: "home", label: "Home", icon: "home" },
  { id: "about", label: "About", icon: "user" },
  { id: "resume", label: "Experience", icon: "briefcase" },
  { id: "hobbies", label: "Hobbies", icon: "heart" },
  { id: "apps", label: "Apps", icon: "cubes" },
  { id: "activity", label: "Activity", icon: "chart-line" },
  { id: "ai", label: "AI", icon: "robot" },
  { id: "contact", label: "Contact", icon: "envelope" },
];

export const sectionLabel = (id: SectionId): string => SECTIONS.find((section) => section.id === id)?.label ?? id;
