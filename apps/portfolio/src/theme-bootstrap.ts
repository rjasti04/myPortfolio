/**
 * Paints the visitor's palette, or the owner's default theme, before the first
 * paint. The build makes this a plain script that index.html loads after the
 * inline one, which knows neither.
 */
import { paintMode, readMode } from "@/lib/theme/paint";

paintMode(readMode());
