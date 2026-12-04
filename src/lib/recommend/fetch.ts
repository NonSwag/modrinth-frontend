import type { Project, Response } from "@/lib/types";
import {
	type RankedProject,
	rankProjects,
	UPDATE_WINDOW_DAYS,
	type VersionStat,
} from "./score";

const API = "https://api.modrinth.com/v2";
const USER_AGENT = "fastrinth (plugin recommendations)";
const PAGE_SIZE = 100;
const CONCURRENCY = 6;
/** How many of a plugin's most recent versions to look at for update history. */
const VERSION_HISTORY = 10;
/** Rankings are recomputed in the background after this long. */
const CACHE_TTL = 30 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET JSON from Modrinth, waiting out the rate limit (300 req/min) when hit. */
async function get<T>(path: string, attempt = 0): Promise<T> {
	const response = await fetch(`${API}${path}`, {
		headers: { "User-Agent": USER_AGENT },
	});
	const remaining = Number(response.headers.get("x-ratelimit-remaining"));
	const reset = Number(response.headers.get("x-ratelimit-reset")) || 1;

	if (response.status === 429 && attempt < 5) {
		await sleep((reset + 1) * 1000);
		return get(path, attempt + 1);
	}
	if (!response.ok) {
		throw new Error(`Modrinth ${response.status} for ${path}`);
	}
	const json = (await response.json()) as T;
	// Back off before running dry instead of collecting 429s.
	if (response.headers.has("x-ratelimit-remaining") && remaining < 10) {
		await sleep((reset + 1) * 1000);
	}
	return json;
}

/** Run tasks with limited concurrency, preserving order. */
async function pool<T, R>(items: T[], fn: (item: T) => Promise<R>) {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: CONCURRENCY }, async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i]);
		}
	});
	await Promise.all(workers);
	return results;
}

const chunk = <T>(items: T[], size: number) =>
	Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
		items.slice(i * size, (i + 1) * size),
	);

const ids = (list: string[]) => encodeURIComponent(JSON.stringify(list));

async function fetchAllPlugins(): Promise<Project[]> {
	const facets = encodeURIComponent(JSON.stringify([["project_type:plugin"]]));
	const search = (offset: number) =>
		get<Response>(
			`/search?facets=${facets}&index=newest&limit=${PAGE_SIZE}&offset=${offset}`,
		);

	const first = await search(0);
	const offsets = [];
	for (let o = PAGE_SIZE; o < first.total_hits; o += PAGE_SIZE) offsets.push(o);
	const pages = await pool(offsets, search);

	// Pages can shift while paging (new uploads); dedupe by id.
	const byId = new Map<string, Project>();
	for (const hit of [first, ...pages].flatMap((p) => p.hits)) {
		byId.set(hit.project_id, hit);
	}
	return [...byId.values()];
}

/** Version download history for plugins with an update inside the boost window. */
async function fetchRecentVersionHistory(
	projects: Project[],
): Promise<Map<string, VersionStat[]>> {
	const cutoff = Date.now() - UPDATE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
	const recent = projects.filter((p) => Date.parse(p.date_modified) >= cutoff);

	const details = (
		await pool(chunk(recent, 100), (batch) =>
			get<{ id: string; versions: string[] }[]>(
				`/projects?ids=${ids(batch.map((p) => p.project_id))}`,
			),
		)
	).flat();

	// Version ids are listed oldest first; keep only the newest few.
	const versionIds = details.flatMap((d) => d.versions.slice(-VERSION_HISTORY));
	const versions = (
		await pool(chunk(versionIds, 100), (batch) =>
			get<(VersionStat & { project_id: string })[]>(
				`/versions?ids=${ids(batch)}`,
			),
		)
	).flat();

	const history = new Map<string, VersionStat[]>();
	for (const v of versions) {
		const list = history.get(v.project_id) ?? [];
		list.push({ date_published: v.date_published, downloads: v.downloads });
		history.set(v.project_id, list);
	}
	return history;
}

async function buildRanking(): Promise<RankedProject[]> {
	const projects = await fetchAllPlugins();
	const history = await fetchRecentVersionHistory(projects);
	return rankProjects(projects, history);
}

let cache: { ranking: RankedProject[]; updatedAt: number } | undefined;
let inFlight: Promise<RankedProject[]> | undefined;

function refresh(): Promise<RankedProject[]> {
	inFlight ??= buildRanking()
		.then((ranking) => {
			cache = { ranking, updatedAt: Date.now() };
			return ranking;
		})
		.finally(() => {
			inFlight = undefined;
		});
	return inFlight;
}

/**
 * The full ranking. Served from memory; once stale, the old ranking is
 * returned while a new one is built in the background.
 */
export async function getRanking(): Promise<{
	ranking: RankedProject[];
	updatedAt: number;
}> {
	if (!cache) {
		await refresh();
	} else if (Date.now() - cache.updatedAt > CACHE_TTL) {
		refresh().catch((e) => console.error("Ranking refresh failed", e));
	}
	// biome-ignore lint/style/noNonNullAssertion: set by refresh()
	return cache!;
}
