// The environment variable names these tools read, and the old ones they keep accepting.
// Everything was PI_COMPANION_* while the extension presented itself under Pi's name; the new
// GENTLE_COMPANION_* name wins, the old one is still read with one warning on stderr.
const warned = new Set();

export function envRenamed(name, legacy) {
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
