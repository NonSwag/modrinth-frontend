import { createFileRoute } from "@tanstack/react-router";
import { ChevronDown, ChevronUp, Search, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { CategorySelector } from "@/components/category-selector";
import { Header } from "@/components/header";
import { ProjectCard } from "@/components/project-card";
import { Button } from "@/components/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@/components/ui/input-group";
import {
	Pagination,
	PaginationContent,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from "@/components/ui/pagination";
import { Spinner } from "@/components/ui/spinner";
import type { ScoreBreakdown } from "@/lib/recommend/score";
import {
	fetchRecommendedPlugins,
	type RecommendedResult,
} from "@/lib/recommend/server";

export const Route = createFileRoute("/recommended")({
	validateSearch: (search) =>
		search as {
			search?: string;
			match?: number;
			page?: number;
			limit?: number;
			categories?: string[];
		},
	component: RouteComponent,
});

const LIMIT = 20;

function RouteComponent() {
	const { search, match, page, categories } = Route.useSearch();
	const navigate = Route.useNavigate();
	const [result, setResult] = useState<RecommendedResult>();
	const [error, setError] = useState<string>();
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(undefined);
		fetchRecommendedPlugins({
			data: { page, limit: LIMIT, search, match, categories },
		})
			.then((r) => !cancelled && setResult(r))
			.catch((e) => !cancelled && setError(String(e)))
			.finally(() => !cancelled && setLoading(false));
		return () => {
			cancelled = true;
		};
	}, [search, match, page, categories]);

	// Bring the selected match into view once it's rendered.
	const selectedId = result?.selectedId;
	useEffect(() => {
		if (selectedId) {
			document
				.getElementById(`project-${selectedId}`)
				?.scrollIntoView({ block: "center", behavior: "smooth" });
		}
	}, [selectedId]);

	const totalPages = result ? Math.ceil(result.totalHits / LIMIT) : 1;
	const currentPage = result?.page ?? 1;

	/** Select the next/previous match; its page is picked by the server. */
	const step = (delta: number) => {
		if (!result?.matchCount) return;
		navigate({
			search: (previous) => ({
				...previous,
				match: result.matchIndex + delta,
				page: undefined,
			}),
			replace: true,
		});
	};

	return (
		<div className="container mx-auto py-3 pb-10 w-[65%]">
			<Header />
			<div className="flex justify-start">
				<CategorySelector
					currentCategory="plugin"
					categories={categories || []}
				/>
				<div className="w-full">
					<div className="flex items-center gap-2 mx-1 mb-2">
						<Sparkles className="size-5" />
						<h1 className="text-xl font-bold">Recommended plugins</h1>
					</div>
					<p className="text-sm text-muted-foreground mx-1 mb-3">
						Every plugin is listed. The order favors plugins that do well
						relative to their age, gives new plugins and fresh updates a
						temporary push, and scales the update push by how well previous
						updates were received.
					</p>
					<InputGroup>
						<InputGroupAddon>
							<Search />
						</InputGroupAddon>
						<InputGroupInput
							defaultValue={search}
							placeholder="Search plugins..."
							className="border-none"
							onChange={(e) => {
								navigate({
									search: (previous) => ({
										...previous,
										search: e.target.value === "" ? undefined : e.target.value,
										match: undefined,
										page: undefined,
									}),
									replace: true,
								});
							}}
							onKeyDown={(e) => {
								if (
									e.key === "ArrowDown" ||
									(e.key === "Enter" && !e.shiftKey)
								) {
									e.preventDefault();
									step(1);
								} else if (
									e.key === "ArrowUp" ||
									(e.key === "Enter" && e.shiftKey)
								) {
									e.preventDefault();
									step(-1);
								}
							}}
						/>
						{search && result && (
							<InputGroupAddon align="inline-end">
								<span className="text-xs text-muted-foreground whitespace-nowrap">
									{result.matchCount
										? `${result.matchIndex + 1} of ${result.matchCount}`
										: "No match"}
								</span>
								<Button
									variant="ghost"
									size="icon-xs"
									title="Previous match (Shift+Enter)"
									disabled={!result.matchCount}
									onClick={() => step(-1)}
								>
									<ChevronUp />
								</Button>
								<Button
									variant="ghost"
									size="icon-xs"
									title="Next match (Enter)"
									disabled={!result.matchCount}
									onClick={() => step(1)}
								>
									<ChevronDown />
								</Button>
							</InputGroupAddon>
						)}
					</InputGroup>
					{result && (
						<div className="flex justify-between items-center p-1 m-1 text-sm text-muted-foreground">
							<span>
								{result.totalHits.toLocaleString("en")} plugins · ranked{" "}
								{new Date(result.updatedAt).toLocaleTimeString()}
								{loading && <Spinner className="inline ml-2" />}
							</span>
							<Pages page={currentPage} totalPages={totalPages} />
						</div>
					)}
					{error ? (
						<p className="text-destructive p-2">{error}</p>
					) : !result ? (
						<div className="flex items-center gap-2 p-2 text-muted-foreground">
							<Spinner />
							Ranking all plugins, the first load can take a minute...
						</div>
					) : (
						<div className="flex flex-col gap-1">
							{result.hits.map((project, i) => (
								<div
									key={project.project_id}
									id={`project-${project.project_id}`}
									className={
										project.project_id === result.selectedId
											? "relative outline-2 outline-primary"
											: "relative"
									}
								>
									{ProjectCard(project, "plugin")}
									<ScoreBar
										rank={result.offset + i + 1}
										score={project.score}
									/>
								</div>
							))}
							<Pages page={currentPage} totalPages={totalPages} />
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

function ScoreBar({ rank, score }: { rank: number; score: ScoreBreakdown }) {
	const details = [
		`Performance ${pct(score.performance)}`,
		`New ${pct(score.newness)}`,
		`Update ${pct(score.update)}`,
	];
	if (score.credibility !== null) {
		details.push(`Update credibility ${pct(score.credibility)}`);
	}
	if (score.downloadsPerUpdate !== null) {
		details.push(
			`${score.downloadsPerUpdate.toFixed(1)} downloads per previous update`,
		);
	}
	if (score.recentReleases !== null) {
		details.push(`${score.recentReleases} releases in 30 days`);
	}

	return (
		<div
			className="flex gap-3 items-center px-4 pb-2 -mt-1 bg-card text-xs text-muted-foreground"
			title={details.join("\n")}
		>
			<span className="font-bold">#{rank}</span>
			<span>score {score.total.toFixed(3)}</span>
			<Segment label="performance" value={score.performance} />
			{score.newness > 0.01 && <Segment label="new" value={score.newness} />}
			{score.update > 0.01 && <Segment label="update" value={score.update} />}
		</div>
	);
}

function Segment({ label, value }: { label: string; value: number }) {
	return (
		<span className="flex items-center gap-1">
			{label}
			<span className="inline-block w-16 h-1.5 bg-secondary">
				<span
					className="block h-full bg-primary"
					style={{ width: pct(Math.min(1, value)) }}
				/>
			</span>
		</span>
	);
}

function Pages({ page, totalPages }: { page: number; totalPages: number }) {
	const start = Math.max(1, Math.min(page - 1, totalPages - 2));
	const numbers = [];
	for (let n = start; n <= Math.min(totalPages, start + 2); n++)
		numbers.push(n);

	return (
		<Pagination className="w-auto mx-0 justify-end">
			<PaginationContent>
				<PaginationItem>
					<PaginationPrevious
						to="/recommended"
						search={(previous) => ({
							...previous,
							page: Math.max(1, page - 1),
						})}
					/>
				</PaginationItem>
				{numbers.map((n) => (
					<PaginationItem key={n}>
						<PaginationLink
							to="/recommended"
							search={(previous) => ({ ...previous, page: n })}
							isActive={n === page}
						>
							{n}
						</PaginationLink>
					</PaginationItem>
				))}
				<PaginationItem>
					<PaginationNext
						to="/recommended"
						search={(previous) => ({
							...previous,
							page: Math.min(totalPages, page + 1),
						})}
					/>
				</PaginationItem>
			</PaginationContent>
		</Pagination>
	);
}
