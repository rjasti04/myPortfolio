import { search, type Message, type Question } from "./search.ts";

const say = (message: Message) => self.postMessage(message);

self.addEventListener("message", ({ data }: MessageEvent<Question>) => {
  say("begun");
  say(search(data));
});
