// Types for the stats script, so its tests type-check.
type Json = any;
export const REPO: string;
export const NPM_PACKAGE: string;
export const SETTLE_DAYS: number;
export function emptyHistory(): Json;
export function merge(history: Json, run: Json): Json;
export function daysToSend(history: Json, today: string): string[];
export function posthogEvents(history: Json, today: string, snapshot: Json): Json[];
export function fetchNpm(pkg: string, get?: (url: string) => Promise<{ ok: boolean; status: number; body: Json }>): Promise<Json>;
