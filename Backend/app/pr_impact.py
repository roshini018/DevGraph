"""Revision-bound PR impact from scoped, incoming Neo4j dependencies."""

import asyncio
import time
from collections.abc import Callable
from collections import defaultdict
from typing import Literal
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from neo4j import Query
from neo4j.exceptions import DriverError, Neo4jError
from pydantic import BaseModel, Field

from app.pr_analysis import ChangedSymbol, FileAnalysis, GraphMapping, analyze_source, map_graph
from app.pull_requests import FILES_PER_PAGE, ChangedFile, GitHubPullRequests, PullRequest

MAX_FILES = 60
MAX_DEPTH = 4
MAX_SEEDS = 100
MAX_SYMBOLS = 400
SOURCE_BUDGET_SECONDS = 45
MAX_STATES = 750
MAX_NEIGHBORS = 24
GRAPH_ERRORS = (DriverError, Neo4jError, OSError, TimeoutError)

SnapshotStatus = Literal["verified", "legacy", "incompatible", "not_indexed", "unavailable"]


class Snapshot(BaseModel):
    status: SnapshotStatus
    branch: str | None = None
    commit: str | None = None
    reference: Literal["merge_base", "base", "head"] | None = None
    partial: bool | None = None
    generation: str | None = Field(default=None, exclude=True)


class ImpactNode(BaseModel):
    id: str
    name: str
    kind: str
    path: str


class ImpactSeed(BaseModel):
    id: str
    name: str
    kind: str
    path: str
    page: int
    change: Literal["added", "modified", "deleted", "renamed"]
    mapping: Literal["verified", "candidate", "unmapped", "new"]
    graph_id: str | None = None
    symbol: ChangedSymbol | None = None


class Dependency(BaseModel):
    dependent: ImpactNode
    target: str
    relationship: Literal["CALLS", "INHERITS", "IMPORTS"]
    line: int | None = None


class DependencyPath(BaseModel):
    seed_id: str
    distance: int
    edges: list[Dependency]


class AffectedNode(BaseModel):
    node: ImpactNode
    distance: int
    paths: list[DependencyPath] = Field(default_factory=list)


class ImpactFile(BaseModel):
    path: str
    previous_path: str | None
    change: str
    page: int
    analysis: Literal["complete", "partial", "skipped"]
    reason: str | None = None
    unsupported: bool = False


class ImpactSummary(BaseModel):
    changed_files: int
    inspected_files: int
    analyzed_files: int
    changed_symbols: int
    unmapped_symbols: int
    direct_symbols: int | None = None
    indirect_symbols: int | None = None
    affected_files: int | None = None


class PullImpact(BaseModel):
    repo_id: str
    number: int
    base_sha: str
    head_sha: str
    merge_base_sha: str | None
    depth: int
    snapshot: Snapshot
    summary: ImpactSummary
    files: list[ImpactFile]
    seeds: list[ImpactSeed]
    affected: list[AffectedNode]
    affected_files: list[str]
    limitations: list[str]


async def read_snapshot(driver, database, repo_id, pr, merge_base) -> Snapshot:
    if driver is None:
        return Snapshot(status="unavailable")
    try:
        async with (
            asyncio.timeout(12),
            driver.session(database=database, default_access_mode="READ") as session,
        ):
            rows = await session.run(Query("""
                MATCH (repo:Repository {id: $repo_id})
                WHERE EXISTS {
                    MATCH (repo)-[:CONTAINS]->(:File {repo_id: $repo_id})
                }
                RETURN coalesce(repo[$branch], repo.default_branch) AS branch,
                       repo[$commit] AS commit, repo[$generation] AS generation,
                       repo[$partial] AS partial
                """, timeout=5), repo_id=repo_id, branch="indexed_branch", commit="indexed_commit_sha",
                generation="index_generation", partial="index_partial")
            row = await rows.single()
    except GRAPH_ERRORS:
        return Snapshot(status="unavailable")
    if row is None:
        return Snapshot(status="not_indexed")

    commit, branch, generation = row["commit"], row["branch"], row["generation"]
    reference = None
    if commit:
        reference = next((name for name, sha in (
            ("merge_base", merge_base), ("base", pr.base.sha), ("head", pr.head.sha),
        ) if commit == sha), None)
    status = "legacy"
    if commit and generation:
        status = "verified" if reference == "merge_base" and branch == pr.base.ref else "incompatible"
    return Snapshot(
        status=status, branch=branch, commit=commit, reference=reference,
        generation=generation, partial=row["partial"],
    )


async def incoming_dependencies(session, repo_id: str, targets: list[str]) -> tuple[list[Dependency], bool]:
    """Read only incoming, typed edges and constrain both endpoints to the same repository."""
    result = await session.run(Query("""
        UNWIND $targets AS target_id
        MATCH (target {id: target_id, repo_id: $repo_id})
        CALL {
            WITH target
            MATCH (dependent {repo_id: $repo_id})-[edge:CALLS|INHERITS|IMPORTS]->(target)
            WHERE (type(edge) = 'CALLS'
                   AND (dependent:Function OR dependent:Method) AND (target:Function OR target:Method))
               OR (type(edge) = 'INHERITS'
                   AND (dependent:Class OR dependent:Interface) AND (target:Class OR target:Interface))
               OR (type(edge) = 'IMPORTS' AND dependent:File AND target:File)
            WITH dependent, type(edge) AS relationship, min(edge.line) AS line
            ORDER BY dependent.id, relationship
            LIMIT $limit
            RETURN collect({id: dependent.id, name: dependent.name, kind: labels(dependent),
                            path: coalesce(dependent.file_path, dependent.path),
                            relationship: relationship, line: line}) AS incoming
        }
        RETURN target_id, incoming
        """, timeout=8), targets=targets, repo_id=repo_id, limit=MAX_NEIGHBORS + 1)
    edges = []
    limited = False
    async for row in result:
        incoming = row["incoming"]
        limited |= len(incoming) > MAX_NEIGHBORS
        for neighbor in incoming[:MAX_NEIGHBORS]:
            if not neighbor["path"] or not neighbor["id"] or not neighbor["name"]:
                continue
            kind = next((label.lower() for label in ("File", "Class", "Interface", "Method", "Function")
                         if label in neighbor["kind"]), None)
            if kind:
                edges.append(Dependency(
                    dependent=ImpactNode(
                        id=neighbor["id"], name=neighbor["name"], kind=kind, path=neighbor["path"],
                    ),
                    target=row["target_id"], relationship=neighbor["relationship"], line=neighbor["line"],
                ))
    return edges, limited


async def traverse(session, repo_id: str, seeds: list[ImpactSeed], depth: int) -> tuple[list[AffectedNode], bool]:
    """Run breadth-first search per seed and retain one shortest explanation per seed/entity."""
    roots = [(seed.id, seed.graph_id) for seed in seeds if seed.mapping == "verified" and seed.graph_id]
    changed_ids = {node for _, node in roots}
    visited = {(seed, node) for seed, node in roots[:MAX_SEEDS]}
    frontier = [(seed, node, []) for seed, node in roots[:MAX_SEEDS]]
    affected: dict[str, AffectedNode] = {}
    limited = len(roots) > MAX_SEEDS

    for distance in range(1, depth + 1):
        if not frontier:
            break
        edges, capped = await incoming_dependencies(session, repo_id, sorted({node for _, node, _ in frontier}))
        limited |= capped
        incoming = defaultdict(list)
        for edge in edges:
            incoming[edge.target].append(edge)
        next_frontier = []
        for seed, target, path in frontier:
            for edge in incoming[target]:
                node = edge.dependent
                key = (seed, node.id)
                if key in visited:
                    continue
                if len(visited) >= MAX_STATES:
                    return sorted(affected.values(), key=lambda item: (item.distance, item.node.id)), True
                visited.add(key)
                next_path = [*path, edge]
                next_frontier.append((seed, node.id, next_path))
                if node.id not in changed_ids:
                    item = affected.setdefault(node.id, AffectedNode(node=node, distance=distance))
                    item.paths.append(DependencyPath(seed_id=seed, distance=distance, edges=next_path))
        frontier = next_frontier
    return sorted(affected.values(), key=lambda item: (item.distance, item.node.id)), limited


def _symbol_seed(symbol: ChangedSymbol, path: str, page: int, graph: Snapshot) -> ImpactSeed:
    location = symbol.new or symbol.old
    assert location is not None
    mapping = "new" if symbol.old is None else "unmapped"
    if symbol.graph_id and mapping != "new":
        mapping = "verified" if graph.status == "verified" else "candidate"
    name = f"{location.parent}.{location.name}" if location.parent else location.name
    return ImpactSeed(
        id=uuid5(NAMESPACE_URL, repr((path, name, location.kind, location.start_line))).hex,
        name=name, kind=location.kind, path=path, page=page, change=symbol.status,
        mapping=mapping, graph_id=symbol.graph_id, symbol=symbol,
    )


async def analyze_pull_impact(
    github: GitHubPullRequests, pr: PullRequest, depth: int, driver, database, *,
    on_file: Callable[[ChangedFile, int], None] | None = None,
) -> PullImpact:
    limitations = []
    source_deadline = time.monotonic() + SOURCE_BUDGET_SECONDS
    merge_base = None
    if pr.changed_files:
        try:
            merge_base = await github.merge_base(pr)
        except HTTPException as exc:
            if exc.status_code in (401, 403):
                raise
            limitations.append(f"GitHub comparison unavailable. {exc.detail}")
        except (ValueError, KeyError, TypeError, AttributeError):
            limitations.append("GitHub did not return a valid comparison commit.")

    snapshot = await read_snapshot(driver, database, github.repo_id, pr, merge_base)
    files: list[ImpactFile] = []
    seeds: list[ImpactSeed] = []
    seen_paths: set[str] = set()
    detected = unmapped = included_symbols = existing = 0

    async def inspect(file: ChangedFile, page: int):
        async with asyncio.timeout(max(0, source_deadline - time.monotonic())):
            analysis = FileAnalysis(path=file.path, status="skipped", head_sha=pr.head.sha,
                                    graph=GraphMapping(status="unavailable"), message="Comparison commit unavailable.")
            if merge_base is not None:
                try:
                    analysis = await analyze_source(github, pr, file, merge_base)
                except HTTPException as exc:
                    if exc.status_code in (401, 403, 429):
                        raise
                    analysis.message = str(exc.detail)
                except (ValueError, KeyError, TypeError, AttributeError):
                    analysis.message = "GitHub did not return valid file contents."
            if snapshot.status in ("verified", "legacy"):
                analysis.graph = await map_graph(
                    driver, database, github.repo_id, pr, file, merge_base, analysis.symbols,
                )
                if analysis.graph.status != ("matched_revision" if snapshot.status == "verified" else "unknown_revision"):
                    for symbol in analysis.symbols:
                        symbol.graph_id = None
                    analysis.graph.file_id = None
            return analysis

    page = 1
    stopped = False
    while pr.changed_files and len(files) < MAX_FILES and not stopped:
        try:
            async with asyncio.timeout(max(0, source_deadline - time.monotonic())):
                file_page = await github.files(pr, page)
        except TimeoutError:
            limitations.append("The source analysis time limit was reached.")
            break
        except HTTPException as exc:
            if exc.status_code in (401, 403, 409):
                raise
            limitations.append(f"Could not retrieve all changed files. {exc.detail}")
            break
        except (ValueError, KeyError, TypeError, AttributeError):
            limitations.append("GitHub did not return a valid changed-file page.")
            break
        batch = [file for file in file_page.items if file.path not in seen_paths][:MAX_FILES - len(files)]
        for offset in range(0, len(batch), 4):
            group = batch[offset:offset + 4]
            outcomes = await asyncio.gather(*(inspect(file, page) for file in group), return_exceptions=True)
            for file, outcome in zip(group, outcomes):
                seen_paths.add(file.path)
                if on_file is not None:
                    on_file(file, page)
                timed_out = isinstance(outcome, TimeoutError)
                if timed_out or (isinstance(outcome, HTTPException) and outcome.status_code == 429):
                    stopped = True
                    reason = "The source analysis time limit was reached." if timed_out else str(outcome.detail)
                    limitations.append(reason)
                    files.append(ImpactFile(path=file.path, previous_path=file.previous_path, change=file.status,
                                            page=page, analysis="skipped", reason=reason))
                    continue
                if isinstance(outcome, BaseException):
                    raise outcome
                files.append(ImpactFile(
                    path=file.path, previous_path=file.previous_path, change=file.status,
                    page=page, analysis=outcome.status, reason=outcome.message,
                    unsupported=file.status == "unsupported" or "grammar" in (outcome.message or ""),
                ))
                detected += len(outcome.symbols)
                existing += sum(symbol.old is not None for symbol in outcome.symbols)
                unmapped += sum(symbol.old is not None and (
                    not symbol.graph_id or snapshot.status != "verified"
                ) for symbol in outcome.symbols)
                visible = outcome.symbols[:MAX_SYMBOLS - included_symbols]
                included_symbols += len(visible)
                seeds.extend(_symbol_seed(symbol, file.path, page, snapshot) for symbol in visible)
                if file.status in ("deleted", "renamed") and outcome.graph.file_id:
                    seeds.append(ImpactSeed(
                        id=uuid5(NAMESPACE_URL, f"module:{file.path}").hex,
                        name=file.previous_path or file.path, kind="file", path=file.path, page=page,
                        change=file.status, mapping="verified" if snapshot.status == "verified" else "candidate",
                        graph_id=outcome.graph.file_id,
                    ))
            if stopped:
                break
        if file_page.limited:
            limitations.append("GitHub did not supply the complete changed-file list.")
        if not file_page.has_next or not file_page.items:
            break
        page += 1
        if page > (MAX_FILES + FILES_PER_PAGE - 1) // FILES_PER_PAGE:
            break

    if included_symbols < detected:
        limitations.append(f"Only the first {MAX_SYMBOLS} detected symbols were included in the impact graph.")
    affected = []
    coverage = snapshot.status == "verified"
    if coverage:
        try:
            async with (
                asyncio.timeout(24),
                driver.session(database=database, default_access_mode="READ") as session,
            ):
                affected, limited = await traverse(session, github.repo_id, seeds, depth)
            if limited:
                limitations.append("Traversal reached a dependency or result limit.")
        except GRAPH_ERRORS:
            limitations.append("Neo4j could not complete dependency traversal.")
            coverage = False
        final_snapshot = await read_snapshot(driver, database, github.repo_id, pr, merge_base)
        if final_snapshot.generation != snapshot.generation or final_snapshot.status != "verified":
            limitations.append("The graph changed or became unavailable during analysis. Run impact analysis again.")
            snapshot = Snapshot(status="unavailable")
            coverage = False
            unmapped = existing
            for seed in seeds:
                if seed.mapping == "verified":
                    seed.mapping, seed.graph_id = "unmapped", None
                    if seed.symbol:
                        seed.symbol.graph_id = None
    if not coverage:
        affected = []
    if snapshot.partial:
        limitations.append("The indexed graph covers only part of the supported source.")
    if len(files) < pr.changed_files:
        limitations.append(f"Inspected {len(files)} of {pr.changed_files} changed files (maximum {MAX_FILES} per run).")
    analyzed = sum(file.analysis != "skipped" for file in files)
    if any(file.analysis != "complete" for file in files):
        limitations.append("Some inspected files could not be fully analyzed. See file coverage.")
    if unmapped:
        limitations.append("Some existing changed symbols could not be verified in the graph.")
    affected_files = sorted({item.node.path for item in affected})
    summary = ImpactSummary(
        changed_files=pr.changed_files, inspected_files=len(files), analyzed_files=analyzed,
        changed_symbols=detected, unmapped_symbols=unmapped,
        direct_symbols=sum(item.distance == 1 and item.node.kind != "file" for item in affected) if coverage else None,
        indirect_symbols=sum(item.distance > 1 and item.node.kind != "file" for item in affected) if coverage else None,
        affected_files=len(affected_files) if coverage else None,
    )
    return PullImpact(
        repo_id=github.repo_id, number=pr.number, base_sha=pr.base.sha, head_sha=pr.head.sha,
        merge_base_sha=merge_base, depth=depth, snapshot=snapshot, summary=summary, files=files,
        seeds=seeds, affected=affected, affected_files=affected_files, limitations=list(dict.fromkeys(limitations)),
    )
