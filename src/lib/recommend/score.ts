import type { Project } from "@/lib/types";

/**
 * Recommendation ranking for plugins.
 *
 * Nothing is filtered out. Every plugin stays listed, and the score only
 * decides how often (how high) it gets suggested. The goals:
 *
 * - Plugins that perform well *relative to their age and to everyone else*
 *   are pushed more (performance percentile, not raw size).
 * - New plugins get a temporary boost, so they get a chance to be seen.
 * - Old plugins with barely any interaction sink (low performance + no boosts).
 * - Big plugins only stay on top while they still perform well: lifetime
 *   numbers are damped by inactivity, and size alone is worth very little.
 * - Publishing an update gives a short boost. To prevent abuse, that boost
 *   is scaled by how well the plugin's *previous* updates were received
 *   (downloads per update) and damped when updates are spammed.
 */

const DAY = 24 * 60 * 60 * 1000;

export const WEIGHTS = {
	performance: 0.55,
	newness: 0.25,
	update: 0.2,
} as const;

/** Days after creation over which the "new plugin" boost fades (half-life). */
const NEWNESS_HALF_LIFE = 14;
/** Days after an update over which the update boost fades (half-life). */
const UPDATE_HALF_LIFE = 3;
/** Only updates this recent get a boost (and need version history). */
export const UPDATE_WINDOW_DAYS = 7;
/** Downloads per previous update at which an update earns ~63% credibility. */
const CREDIBILITY_SCALE = 3;
/** Releases per 30 days that are considered normal; more is damped. */
const NORMAL_RELEASES_PER_MONTH = 4;
/** Minimum age used for rate calculations so day-old plugins aren't inflated. */
const MIN_AGE_DAYS = 7;

export interface VersionStat {
	date_published: string;
	downloads: number;
}

export interface ScoreBreakdown {
	/** Final score, roughly 0..1. */
	total: number;
	/** 0..1 percentile of engagement vs all plugins, damped by inactivity. */
	performance: number;
	/** 0..1 temporary boost for new plugins. */
	newness: number;
	/** 0..1 temporary boost from a recent update, already scaled by credibility. */
	update: number;
	/** 0..1 how much previous updates were worth (null = no update boost active). */
	credibility: number | null;
	/** Average downloads of previous versions (null if unknown). */
	downloadsPerUpdate: number | null;
	/** Releases in the last 30 days (null if unknown). */
	recentReleases: number | null;
}

export interface RankedProject extends Project {
	score: ScoreBreakdown;
}

const halfLife = (days: number, h: number) => 0.5 ** (Math.max(0, days) / h);

/** Assign each value its percentile (0..1) within the list; ties share a rank. */
function percentiles(values: number[]): number[] {
	const order = values
		.map((v, i) => [v, i] as const)
		.sort((a, b) => a[0] - b[0]);
	const result = new Array<number>(values.length);
	const n = Math.max(1, values.length - 1);
	let i = 0;
	while (i < order.length) {
		let j = i;
		while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
		const pct = (i + j) / 2 / n;
		for (let k = i; k <= j; k++) result[order[k][1]] = pct;
		i = j + 1;
	}
	return result;
}

/**
 * Raw engagement signal: interactions per day of life on a log scale, plus
 * a bonus for a high follow/download ratio (people liked it enough to follow)
 * and a small size component.
 */
function engagement(project: Project, now: number): number {
	const ageDays = Math.max(
		MIN_AGE_DAYS,
		(now - Date.parse(project.date_created)) / DAY,
	);
	const downloadsPerDay = project.downloads / ageDays;
	const followsPerDay = project.follows / ageDays;
	// Smoothed follow ratio so 1 follow / 1 download doesn't dominate.
	const followRatio = (project.follows + 1) / (project.downloads + 50);
	return (
		Math.log1p(downloadsPerDay) +
		2 * Math.log1p(followsPerDay * 10) +
		Math.log1p(followRatio * 100) +
		0.15 * Math.log1p(project.downloads)
	);
}

/**
 * Credibility of a new update, from how the previous updates performed.
 * E.g. 30 updates with 5 downloads total (0.17/update) scores far below
 * 1 update with 2 downloads (2/update).
 */
export function updateCredibility(
	versions: VersionStat[],
	now: number,
): Pick<
	ScoreBreakdown,
	"credibility" | "downloadsPerUpdate" | "recentReleases"
> {
	const sorted = [...versions].sort(
		(a, b) => Date.parse(b.date_published) - Date.parse(a.date_published),
	);
	const previous = sorted.slice(1);
	const recentReleases = sorted.filter(
		(v) => now - Date.parse(v.date_published) < 30 * DAY,
	).length;

	if (previous.length === 0) {
		// First release: no history to judge. Neutral; the newness boost covers it.
		return { credibility: 0.5, downloadsPerUpdate: null, recentReleases };
	}

	const downloadsPerUpdate =
		previous.reduce((sum, v) => sum + v.downloads, 0) / previous.length;
	let credibility = 1 - Math.exp(-downloadsPerUpdate / CREDIBILITY_SCALE);
	if (recentReleases > NORMAL_RELEASES_PER_MONTH) {
		credibility /= Math.sqrt(recentReleases / NORMAL_RELEASES_PER_MONTH);
	}
	return { credibility, downloadsPerUpdate, recentReleases };
}

/**
 * Rank all plugins. `versions` maps project id → stats of its most recent
 * versions; only needed for plugins updated within UPDATE_WINDOW_DAYS.
 */
export function rankProjects(
	projects: Project[],
	versions: Map<string, VersionStat[]>,
	now = Date.now(),
): RankedProject[] {
	const performancePct = percentiles(projects.map((p) => engagement(p, now)));

	const ranked = projects.map((project, i): RankedProject => {
		const ageDays = (now - Date.parse(project.date_created)) / DAY;
		const history = versions.get(project.project_id);
		const lastRelease = history?.length
			? Math.max(...history.map((v) => Date.parse(v.date_published)))
			: Date.parse(project.date_modified);
		const daysSinceRelease = (now - lastRelease) / DAY;

		// Lifetime numbers fade when a plugin stops being maintained, so big
		// abandoned plugins don't hold the top forever.
		const activity = 0.6 + 0.4 * halfLife(daysSinceRelease, 365);
		const performance = performancePct[i] * activity;

		// New plugins are pushed, a bit more when they're already doing well.
		const newness =
			halfLife(ageDays, NEWNESS_HALF_LIFE) * (0.6 + 0.4 * performancePct[i]);

		let update = 0;
		let cred: ReturnType<typeof updateCredibility> = {
			credibility: null,
			downloadsPerUpdate: null,
			recentReleases: null,
		};
		// Creation itself isn't an "update"; the newness boost covers that.
		const isRealUpdate = lastRelease - Date.parse(project.date_created) > DAY;
		if (history && isRealUpdate && daysSinceRelease <= UPDATE_WINDOW_DAYS) {
			cred = updateCredibility(history, now);
			update =
				halfLife(daysSinceRelease, UPDATE_HALF_LIFE) * (cred.credibility ?? 0);
		}

		const total =
			WEIGHTS.performance * performance +
			WEIGHTS.newness * newness +
			WEIGHTS.update * update;

		return {
			...project,
			score: { total, performance, newness, update, ...cred },
		};
	});

	return ranked.sort((a, b) => b.score.total - a.score.total);
}
