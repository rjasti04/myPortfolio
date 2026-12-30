import { search, type Message, type Question } from "@/apps/cron/search.ts";

/** A text that `PageWorker` never finishes searching. */
export const ENDLESS = "endless";

/** jsdom has no workers. This one searches in the page, a moment later as a real one would. */
export class PageWorker extends EventTarget {
  #isStopped = false;

  postMessage(question: Question): void {
    const say = (data: Message) => this.#isStopped || this.dispatchEvent(new MessageEvent("message", { data }));
    setTimeout(() => {
      say("begun");
      if (question.text !== ENDLESS) say(search(question));
    });
  }

  terminate(): void {
    this.#isStopped = true;
  }
}
