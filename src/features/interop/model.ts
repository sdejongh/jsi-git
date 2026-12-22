/** Programs of a user cannot listen below 1024. Null when it cannot be used. */
export function portOf(text: string): number | null {
  const port = /^\d{1,5}$/.test(text.trim()) ? Number(text) : 0;
  return port >= 1024 && port <= 65535 ? port : null;
}

/** An address to show: what comes before the server can hold a password. */
export const withoutLogin = (url: string) => url.replace(/\/\/[^/]*@/, "//");
