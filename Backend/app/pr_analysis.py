"""Map GitHub diff lines to Tree-sitter symbols and read existing graph candidates."""

import asyncio
import re
from collections import defaultdict
from typing import Literal

from fastapi import HTTPException
from neo4j import Query
from neo4j.exceptions import DriverError, Neo4jError
from pydantic import BaseModel, Field

from app.chunker import extract_symbols
from app.models import ParsedSymbol
from app.parser import is_parsable_path, parse_source
from app.pull_requests import ChangedFile, GitHubPullRequests, PullRequest


class SymbolLocation(BaseModel):
    path: str
    name: str
    kind: str
    parent: str | None
    signature: str | None
    start_line: int
    end_line: int
    commit: str


class ChangedSymbol(BaseModel):
    status: Literal["added", "modified", "deleted", "renamed"]
    old: SymbolLocation | None
    new: SymbolLocation | None
    graph_id: str | None = None


class GraphMapping(BaseModel):
    status: Literal["unavailable", "not_indexed", "unknown_revision", "incompatible", "matched_revision"]
    branch: str | None = None
    commit: str | None = None
    file_id: str | None = None
    indexed_side: Literal["old", "new"] | None = None


class FileAnalysis(BaseModel):
    path: str
    status: Literal["complete", "partial", "skipped"]
    message: str | None = None
    diff_base_sha: str | None = None
    head_sha: str
    symbols: list[ChangedSymbol] = Field(default_factory=list)
    graph: GraphMapping


_GRAPH_KINDS = {"function", "class", "method", "interface"}


def _symbols(source: bytes, path: str) -> list[ParsedSymbol]:
    tree, raw, language, has_errors, _ = parse_source(source, path)
    if tree is None or language is None or has_errors:
        raise ValueError("Tree-sitter could not parse this file without syntax errors.")
    return [symbol for symbol in extract_symbols(tree, raw, language) if symbol.kind != "import"]


def _location(symbol: ParsedSymbol | None, path: str, sha: str) -> SymbolLocation | None:
    if symbol is None:
        return None
    return SymbolLocation(path=path, commit=sha, **symbol.model_dump())


def _pair_declaration_renames(
    changes: list[ChangedSymbol], old_lines: list[str], new_lines: list[str],
    old_blocks: dict[int, int], new_blocks: dict[int, int],
) -> list[ChangedSymbol]:
    """Pair unique declarations in the same edit block when only their name differs."""
    removed: dict[tuple, list[int]] = defaultdict(list)
    added: dict[tuple, list[int]] = defaultdict(list)
    for index, change in enumerate(changes):
        if change.status == "deleted":
            location, source, blocks, matches = change.old, old_lines, old_blocks, removed
        elif change.status == "added":
            location, source, blocks, matches = change.new, new_lines, new_blocks, added
        else:
            continue

        if location is None or location.start_line not in blocks or location.kind not in _GRAPH_KINDS:
            continue
        first = source[location.start_line - 1]
        name = rf"(?<![\w$]){re.escape(location.name)}(?![\w$])"
        occurrences = list(re.finditer(name, first))
        if len(occurrences) != 1:
            continue
        start, end = occurrences[0].span()
        key = (
            blocks[location.start_line], location.kind, location.parent,
            first[:start], first[end:], tuple(source[location.start_line:location.end_line]),
        )
        matches[key].append(index)

    paired = set()
    renames = []
    for key in removed.keys() & added.keys():
        if len(removed[key]) == len(added[key]) == 1:
            old_index, = removed[key]
            new_index, = added[key]
            paired.update((old_index, new_index))
            renames.append(ChangedSymbol(status="renamed", old=changes[old_index].old, new=changes[new_index].new))
    return [change for index, change in enumerate(changes) if index not in paired] + renames


def detect_symbols(
    file: ChangedFile, old_source: bytes, new_source: bytes, old_sha: str, new_sha: str,
) -> tuple[list[ChangedSymbol], bool]:
    old_path = file.previous_path or file.path
    old_lines = old_source.decode().split("\n")
    new_lines = new_source.decode().split("\n")
    removed: dict[int, int] = {}
    added: dict[int, int] = {}
    block = 0
    for hunk in file.hunks:
        block += 1
        for line in hunk.lines:
            if line.kind == "context":
                block += 1
            for source, number in ((old_lines, line.old_line), (new_lines, line.new_line)):
                if number is not None and (
                    not 1 <= number <= len(source)
                    or source[number - 1].removesuffix("\r") != line.text.removesuffix("\r")
                ):
                    raise ValueError("GitHub patch lines do not match the exact comparison commits.")
            if line.kind == "deletion" and line.old_line is not None:
                removed[line.old_line] = block
            if line.kind == "addition" and line.new_line is not None:
                added[line.new_line] = block

    def group(symbols: list[ParsedSymbol]):
        groups = defaultdict(list)
        for symbol in symbols:
            groups[(symbol.kind, symbol.parent, symbol.name)].append(symbol)
        return groups

    old = group([] if file.status == "added" else _symbols(old_source, old_path))
    new = group([] if file.status == "deleted" else _symbols(new_source, file.path))
    changes = []
    ambiguous = False
    for key in old.keys() | new.keys():
        before, after = old.get(key, []), new.get(key, [])
        touched = (
            file.status in ("added", "deleted", "renamed")
            or any(any(line in removed for line in range(s.start_line, s.end_line + 1)) for s in before)
            or any(any(line in added for line in range(s.start_line, s.end_line + 1)) for s in after)
        )
        if not touched:
            continue
        if len(before) > 1 or len(after) > 1:
            ambiguous = True
            continue
        previous = before[0] if before else None
        current = after[0] if after else None
        if previous is None:
            status = "added"
        elif current is None:
            status = "deleted"
        elif old_path != file.path:
            status = "renamed"
        else:
            status = "modified"
        changes.append(ChangedSymbol(
            status=status, old=_location(previous, old_path, old_sha),
            new=_location(current, file.path, new_sha),
        ))
    changes = _pair_declaration_renames(changes, old_lines, new_lines, removed, added)
    return sorted(changes, key=lambda change: (
        (change.new or change.old).start_line, (change.new or change.old).name,
    )), ambiguous


async def map_graph(driver, database, repo_id, pr, file, diff_base_sha, symbols) -> GraphMapping:
    if driver is None:
        return GraphMapping(status="unavailable")

    try:
        async with driver.session(database=database, default_access_mode="READ") as session:
            rows = await session.run(Query("""
                MATCH (repo:Repository {id: $repo_id})
                RETURN coalesce(repo[$branch_property], repo.default_branch) AS branch,
                       repo[$revision_property] AS commit, repo[$generation_property] AS generation
                """, timeout=5), repo_id=repo_id, revision_property="indexed_commit_sha", branch_property="indexed_branch", generation_property="index_generation")
            snapshot = await rows.single()
            if snapshot is None:
                return GraphMapping(status="not_indexed")

            branch, commit = snapshot["branch"], snapshot["commit"]
            mapping = GraphMapping(status="incompatible", branch=branch, commit=commit)
            verified = bool(commit and snapshot["generation"])
            if verified and commit == diff_base_sha and branch == pr.base.ref:
                mapping.status, mapping.indexed_side = "matched_revision", "old"
            elif verified and commit == pr.head.sha and branch == pr.head.ref:
                mapping.status, mapping.indexed_side = "matched_revision", "new"
            elif not verified and branch == pr.base.ref:
                mapping.status, mapping.indexed_side = "unknown_revision", "old"
            else:
                return mapping

            old_side = mapping.indexed_side == "old"
            if (old_side and file.status == "added") or (not old_side and file.status == "deleted"):
                return mapping
            path = (file.previous_path or file.path) if old_side else file.path
            requested = []
            for index, symbol in enumerate(symbols):
                loc = symbol.old if old_side else symbol.new
                if loc and loc.kind in _GRAPH_KINDS:
                    requested.append({
                        "index": index, "label": loc.kind.capitalize(),
                        **loc.model_dump(exclude={"path", "commit"}),
                    })
            rows = await session.run(Query("""
                MATCH (:Repository {id: $repo_id})-[:CONTAINS]->
                      (file:File {repo_id: $repo_id, path: $path})
                UNWIND CASE WHEN size($symbols) = 0 THEN [null] ELSE $symbols END AS symbol
                OPTIONAL MATCH (file)-[:DEFINES*1..2]->(node {repo_id: $repo_id, file_path: $path})
                WHERE symbol.label IN labels(node)
                  AND node.name = symbol.name
                  AND (symbol.label <> 'Method' OR node.parent_class = symbol.parent)
                  AND node.start_line = symbol.start_line AND node.end_line = symbol.end_line
                  AND (symbol.signature IS NULL OR node.signature = symbol.signature)
                WITH file, symbol, collect(DISTINCT node.id) AS ids
                RETURN file.id AS file_id,
                       collect(CASE WHEN size(ids) = 1 THEN {index: symbol.index, id: ids[0]} END) AS matches
                """, timeout=5), repo_id=repo_id, path=path, symbols=requested)
            row = await rows.single()
            if row:
                mapping.file_id = row["file_id"]
                for match in row["matches"]:
                    symbols[match["index"]].graph_id = match["id"]
            return mapping
    except (DriverError, Neo4jError, OSError, TimeoutError):
        return GraphMapping(status="unavailable")


async def analyze_source(
    github: GitHubPullRequests, pr: PullRequest, file: ChangedFile, diff_base_sha: str | None = None,
) -> FileAnalysis:
    result = FileAnalysis(
        path=file.path, status="skipped", head_sha=pr.head.sha,
        graph=GraphMapping(status="unavailable"),
    )
    old_path = file.previous_path or file.path
    old_exists = file.status != "added"
    new_exists = file.status != "deleted"
    pure_rename = file.status == "renamed" and file.additions == file.deletions == 0
    try:
        if file.status == "unsupported":
            raise ValueError(f"GitHub change type '{file.github_status}' is unsupported for symbol analysis.")
        if (old_exists and not is_parsable_path(old_path)) or (new_exists and not is_parsable_path(file.path)):
            raise ValueError("This file type has no supported Tree-sitter grammar.")
        if file.patch_status != "available" and not pure_rename:
            raise ValueError("A complete GitHub patch is required for symbol analysis.")
        result.diff_base_sha = diff_base_sha or await github.merge_base(pr)

        async def load(exists: bool, path: str, sha: str) -> bytes:
            return await github.source(path, sha) if exists else b""

        # Structured cancellation keeps the HTTP client alive for both reads.
        results = await asyncio.gather(
            load(old_exists, old_path, result.diff_base_sha),
            load(new_exists, file.path, pr.head.sha),
            return_exceptions=True,
        )
        for value in results:
            if isinstance(value, BaseException):
                raise value
        old_source, new_source = results
        if pure_rename and old_source != new_source:
            raise ValueError("The rename has no usable patch and its contents differ.")
        result.symbols, ambiguous = detect_symbols(
            file, old_source, new_source, result.diff_base_sha, pr.head.sha,
        )
        result.status = "partial" if ambiguous else "complete"
        if ambiguous:
            result.message = "Some declarations share a name and scope and could not be paired reliably."
    except ValueError as exc:
        result.message = str(exc)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        result.message = exc.detail

    return result


async def analyze_file(
    github: GitHubPullRequests, pr: PullRequest, file: ChangedFile, driver, database,
) -> FileAnalysis:
    result = await analyze_source(github, pr, file)
    result.graph = await map_graph(
        driver, database, github.repo_id, pr, file, result.diff_base_sha, result.symbols,
    )
    return result
