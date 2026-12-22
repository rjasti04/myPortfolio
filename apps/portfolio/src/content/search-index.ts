import { experience, skillGroups } from "@content/resume.json";
import { type SectionId, sectionLabel } from "./sections";
import { groupId } from "./experience";

export interface Passage {
  section: SectionId;
  /** The element that holds it, where that is more exact than the section. */
  anchor?: string;
  title: string;
  text: string;
}

const TITLED: SectionId[] = ["resume", "hobbies", "apps", "activity"];

/** What the command palette can find on the page. Find-in-page cannot: the page shows one section at a time. */
export const PASSAGES: readonly Passage[] = [
  ...TITLED.map((section) => ({ section, title: sectionLabel(section), text: "" })),
  ...experience.flatMap(({ groups, tagGroups }): Passage[] => [
    ...groups.map(({ heading, bullets }) => ({
      section: "resume" as const,
      anchor: groupId(heading),
      title: heading,
      text: bullets.join(" "),
    })),
    ...tagGroups.map(({ label, tags }) => ({
      section: "resume" as const,
      title: `${label} technologies`,
      text: tags.join(", "),
    })),
  ]),
  ...skillGroups.map(([label = "", skills = ""]) => ({
    section: "about" as const,
    title: label.replace(/:$/, ""),
    text: skills,
  })),
];
