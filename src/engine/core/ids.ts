let counter = 0;

/** Generate a unique identifier with a readable prefix. */
export function newId(prefix = 'e'): string {
  counter = (counter + 1) % 0xffffff;
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(36)
    .padStart(4, '0');
  const t = Date.now().toString(36);
  return `${prefix}_${t}${counter.toString(36)}${rand}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
