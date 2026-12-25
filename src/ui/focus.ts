/** Lets any component send keyboard focus (and an optional typed character) to the command line. */

let focusFn: ((prefix?: string) => void) | null = null;

export function registerCommandFocus(fn: (prefix?: string) => void): () => void {
  focusFn = fn;
  return () => {
    if (focusFn === fn) focusFn = null;
  };
}

export function focusCommand(prefix?: string): void {
  focusFn?.(prefix);
}
