// Types for the uptime script, so its tests type-check.
export const PAGES: { path: string; name: string; mark: RegExp }[];
export function check(site?: string, fetchImpl?: (url: string, init?: any) => Promise<Response>): Promise<string[]>;
