import { createServerFn } from "@tanstack/react-start";
import { queryRanking, type RecommendedQuery } from "./query";

export type { RecommendedQuery, RecommendedResult } from "./query";

export const fetchRecommendedPlugins = createServerFn({ method: "GET" })
	.validator((query: RecommendedQuery) => query)
	.handler(async ({ data }) => {
		const { getRanking } = await import("./fetch");
		const { ranking, updatedAt } = await getRanking();
		return queryRanking(ranking, data, updatedAt);
	});
