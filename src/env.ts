/**
 * The environment variable names this extension reads, and how the old ones keep working.
 *
 * Everything was `GENTLE_COMPANION_*` when the companion presented itself under Pi's name. The
 * extension is `gentle-companion` in all senses, so the variables are `GENTLE_COMPANION_*`
 * now. **The new name wins; the old one is still read, with one warning on stderr**, so an
 * installed unit or a shell profile keeps working until someone updates it. The warning is
 * printed once per variable, never per read.
 */

const warned = new Set<string>();

/** Reads `name`, falling back to `legacy` with a one-time stderr warning when that is what is set. */
export function envRenamed(name: string, legacy: string): string | undefined {
  const current = process.env[name];
  if (current !== undefined) return current;
  const previous = process.env[legacy];
  if (previous === undefined) return undefined;
  if (!warned.has(legacy)) {
    warned.add(legacy);
    process.stderr.write(`gentle-companion: ${legacy} is the old name; use ${name} instead.\n`);
  }
  return previous;
}

/** A switch that is off unless it is exactly `1` (an unset or empty value keeps it off). */
export function envSwitch(name: string, legacy: string): boolean {
  return envRenamed(name, legacy) === "1";
}
