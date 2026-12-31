import { GAMES } from "@/games/index.ts";

/** What the arcade is and where it stops, from what the page before this one said. */
export function About() {
  return (
    <>
      <p>
        Six games written from scratch, with no game engine and no third-party code. They run entirely in this tab, and
        your best score for each is kept in this browser: there is no account and no server behind them. The page
        declares <code>connect-src &apos;none&apos;</code>, so it could not send a score anywhere if it tried.
      </p>
      <p>
        Every game is a link: <code>/arcade#snake</code> opens straight into that one.
      </p>

      <h3>The games</h3>
      <ul>
        {GAMES.map(({ meta }) => (
          <li key={meta.id}>
            <strong>{meta.name}.</strong> {meta.rules} {meta.controls}.
          </li>
        ))}
      </ul>

      <h3>How they run</h3>
      <p>
        Each game is simulated in fixed steps of a sixtieth of a second and drawn once per frame, so a jump, a fall or a
        bounce is the same on a 60 Hz screen and a 144 Hz one, and a slow frame cannot carry a ball through a brick.
        Flapper, Stack and Breaker are worked out in a world of fixed size and scaled to the screen, so a tall phone is
        not a harder game than a laptop.
      </p>
      <p>
        Leaving the tab or the window pauses the run, and so does moving the keyboard away from the console. Coming back
        does not resume it by itself: arriving back mid-fall is the same lost run by another route. A game takes the
        arrow keys and Space only while it is being played or its screen has the keyboard, so Tab always leaves it.
      </p>
      <p>
        The sound is made by the browser from a few oscillators; there are no audio files. Whether it is on is kept with
        the scores.
      </p>

      <h3>Limits</h3>
      <ul>
        <li>
          Scores live in this browser only. Another browser or device does not see them, and clearing this site&apos;s
          data removes them.
        </li>
        <li>
          “Clear my scores” forgets all six bests and keeps the sound setting. Undo brings them back until you type on.
        </li>
        <li>There are no accounts, no leaderboards and no analytics.</li>
      </ul>
    </>
  );
}
