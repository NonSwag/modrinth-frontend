import type { RankedProject } from "./score";

export interface RecommendedQuery {
	/** Explicit page; when omitted while searching, the selected match's page. */
	page?: number;
	limit: number;
	search?: string;
	/** Which match to select, 0 = best. Wraps around. */
	match?: number;
	categories?: string[];
}

export interface RecommendedResult {
	hits: RankedProject[];
	totalHits: number;
	/** Position of the first hit in the full ranking, 0-based. */
	offset: number;
	page: number;
	/** The selected search match, if any. */
	selectedId?: string;
	/** Index of the selected match (after wrapping) and how many there are. */
	matchIndex: number;
	matchCount: number;
	updatedAt: number;
}

/**
 * How well a title matches the query; lower is better, null is no match.
 * 0 exact title, 1 title starts with it, 2 a word starts with it, 3 contains it.
 */
function matchTier(title: string, needle: string): number | null {
	const t = title.toLowerCase();
	if (t === needle) return 0;
	if (t.startsWith(needle)) return 1;
	if (t.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(needle))) return 2;
	if (t.includes(needle)) return 3;
	return null;
}

/**
 * Filter by categories, then cut out one page of the ranking.
 *
 * Search never filters: it selects a match and returns the page it's on.
 * The most accurate match comes first; equally accurate matches go from
 * best to worst ranked.
 */
export function queryRanking(
	ranking: RankedProject[],
	query: RecommendedQuery,
	updatedAt: number,
): RecommendedResult {
	const list = query.categories?.length
		? ranking.filter((p) =>
				query.categories?.every((c) => p.categories?.includes(c)),
			)
		: ranking;

	const needle = query.search?.trim().toLowerCase();
	const matches: { index: number; tier: number }[] = [];
	if (needle) {
		list.forEach((p, index) => {
			const tier = matchTier(p.title ?? p.slug, needle);
			if (tier !== null) matches.push({ index, tier });
		});
		matches.sort((a, b) => a.tier - b.tier || a.index - b.index);
	}

	const matchCount = matches.length;
	const matchIndex = matchCount
		? (((query.match ?? 0) % matchCount) + matchCount) % matchCount
		: 0;
	const selected = matchCount ? matches[matchIndex].index : undefined;

	const limit = Math.min(Math.max(1, query.limit), 100);
	const totalPages = Math.max(1, Math.ceil(list.length / limit));
	const page = Math.min(
		totalPages,
		Math.max(
			1,
			query.page ??
				(selected === undefined ? 1 : Math.floor(selected / limit) + 1),
		),
	);
	const offset = (page - 1) * limit;

	return {
		hits: list.slice(offset, offset + limit),
		totalHits: list.length,
		offset,
		page,
		selectedId: selected === undefined ? undefined : list[selected].project_id,
		matchIndex,
		matchCount,
		updatedAt,
	};
}
