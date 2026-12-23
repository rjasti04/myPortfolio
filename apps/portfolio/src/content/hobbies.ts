export interface Hobby {
  title: string;
  icon: string;
  wide?: boolean;
  text: string;
  facts: string[];
}

export const HOBBIES: Hobby[] = [
  {
    title: "Soccer & Tennis",
    icon: "table-tennis-paddle-ball",
    text: "Avid soccer fan who follows matches closely on weekends, and an active tennis player who loves hitting the court for rallies and competitive sets.",
    facts: ["Soccer", "Tennis", "Weekends"],
    wide: true,
  },
  {
    title: "Sauna",
    icon: "hot-tub",
    text: "Nothing beats a 20-minute sauna session after a long day of engineering. It is my reset button for recovery and deep thinking.",
    facts: ["Sauna", "20 minutes", "Recovery"],
  },
  {
    title: "Strength & Conditioning",
    icon: "dumbbell",
    text: "Lifting heavy and staying mobile. Consistency in the gym translates directly to discipline and focus at the keyboard.",
    facts: ["Strength", "Mobility", "Consistency"],
  },
  {
    title: "Food & Cooking",
    icon: "utensils",
    text: "Always on the hunt for the best local eats, from hidden street food gems to trying my hand at cooking new cuisines at home.",
    facts: ["Street food", "Home cooking", "Local finds"],
    wide: true,
  },
];
