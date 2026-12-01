/** One daemon log line: a UTC timestamp first, so a retry or a reconnect can be placed in time when the log is read afterwards. */
export const stampLogLine = (message: string, now: Date = new Date()): string => `${now.toISOString()} [nas-agent] ${message}`;
