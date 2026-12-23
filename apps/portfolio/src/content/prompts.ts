export interface Prompt {
  label: string;
  prompt: string;
}

export interface IconPrompt extends Prompt {
  icon: string;
}

/** Openers for the contact form's message. */
export const CONTACT_PROMPTS: IconPrompt[] = [
  {
    icon: "briefcase",
    label: "A role or contract",
    prompt: "Hi Rajeev - I'd like to talk about a role. Here's the team and what we're building: ",
  },
  {
    icon: "database",
    label: "Data platform advice",
    prompt: "Hi Rajeev - I'm working through a data platform problem and would value your take. Here's the situation: ",
  },
  {
    icon: "microphone-lines",
    label: "Speaking or mentoring",
    prompt: "Hi Rajeev - I'd like to invite you to speak / would love your guidance on: ",
  },
  {
    icon: "hand-sparkles",
    label: "Just saying hi",
    prompt: "Hi Rajeev - no agenda, I just wanted to say: ",
  },
];

/** Two about Rajeev, then two for a visitor who is only curious. */
export const CHAT_SUGGESTIONS: IconPrompt[] = [
  {
    icon: "user-tie",
    label: "What does Rajeev do day to day?",
    prompt: "What does Rajeev do as a Principal Data Engineer?",
  },
  {
    icon: "layer-group",
    label: "What are Rajeev's technical skills?",
    prompt: "What are Rajeev's technical skills across data engineering, cloud, and full-stack development?",
  },
  {
    icon: "brain",
    label: "How do large language models work?",
    prompt: "How do large language models actually work, from tokens through to a generated answer?",
  },
  {
    icon: "atom",
    label: "What can quantum computers really do?",
    prompt: "What can quantum computers do that classical computers cannot, and where are they still limited?",
  },
];

export const WIDGET_STARTERS: Prompt[] = [
  {
    label: "What does Rajeev do day to day?",
    prompt: "What does Rajeev do as a Principal Data Engineer?",
  },
  {
    label: "Technical skills",
    prompt: "What are Rajeev's technical skills across data engineering, cloud, and full-stack development?",
  },
  {
    label: "Architecture highlights",
    prompt: "Walk me through Rajeev's architecture for event streaming, AWS serverless APIs, and AI systems.",
  },
];
