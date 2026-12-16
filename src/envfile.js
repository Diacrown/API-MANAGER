// Safely read/replace a single KEY=value in a .env file (value never logged).
import fs from 'node:fs';

export function formatEnvValue(value) {
  if (/[\r\n\0]/.test(value)) throw new Error('Value may not contain line breaks');
  if (value !== '' && /^[^\s"'`#\\$]+$/.test(value)) return value;
  // Single quotes first: Node's .env parser does no escape processing inside them.
  for (const q of ["'", '`', '"']) if (!value.includes(q)) return `${q}${value}${q}`;
  throw new Error('Value contains too many kinds of quote characters to store safely');
}

export function writeEnvVar(file, name, value) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch {}
  const line = `${name}=${formatEnvValue(value)}`;
  const lines = text.split('\n');
  const idx = lines.findIndex((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
  if (idx >= 0) lines[idx] = line;
  else {
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(line, '');
  }
  fs.writeFileSync(file, lines.join('\n'), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
