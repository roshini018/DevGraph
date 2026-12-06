"""Collect bounded PR review context from immutable GitHub revisions and verified graph paths."""

import asyncio
import json
import os
import re
from dataclasses import dataclass
from pathlib import PurePosixPath

from fastapi import HTTPException
from pydantic import SecretStr

from app.chunker import extract_symbols
from app.graph import extract_reliable_calls
from app.parser import parse_source
from app.pr_impact import ImpactNode, PullImpact, analyze_pull_impact
from app.pr_review_models import CheckEvidence, PathEvidence, ReviewCoverage, SourceEvidence
from app.pull_requests import ChangedFile, GitHubPullRequests, PullRequest

MAX_REVIEW_FILES = 18
MAX_DIFF_BYTES = 18_000
MAX_PROMPT_BYTES = 38_000
MAX_PATHS = 8
MAX_EVIDENCE_LINE_LENGTH = 500

_SECRET = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|"
    r"(?i:\b(?:github_pat_|gh[pousr]_|sk-(?:proj-)?|xox[baprs]-)[\w-]{12,})|"
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{35}\b|"
    r"(?i:\b(?:api[_-]?key|client[_-]?secret|password|access[_-]?token|secret[_-]?key)"
    r"""['"]?\s*[:=]\s*['"][^'"\n]{8,}['"])|"""
    r"(?i:\bbearer [\w./+=-]{18,})|\beyJ[\w-]{12,}\.eyJ[\w-]{12,}\.[\w-]{12,}"
)


class SecretGuard:
    def __init__(self, settings, access_token: str | None, provider_key: str | None = None):
        env_secrets = {value for key, value in os.environ.items() if len(value) >= 8
                       and re.search(r"KEY|PASSWORD|TOKEN|SECRET|CREDENTIAL", key, re.IGNORECASE)}
        self.values = tuple(env_secrets | {
            value.get_secret_value() for key in type(settings).model_fields
            if isinstance(value := getattr(settings, key, None), SecretStr) and len(value.get_secret_value()) >= 4
        } | {value for value in (access_token, provider_key) if value and len(value) >= 4})

    def contains(self, content: str) -> bool:
        return bool(_SECRET.search(content) or any(value in content for value in self.values))

    def permits_file(self, path: str) -> bool:
        location = PurePosixPath(path.lower())
        return (
            not self.contains(path)
            and location.suffix not in (".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx")
            and not any(part.startswith(".env") or part in (".ssh", ".aws", "secrets", "credentials")
                        for part in location.parts)
            and not any(word in location.stem for word in ("credential", "private_key", "secrets"))
        )


@dataclass
class ReviewEvidence:
    impact: PullImpact
    coverage: ReviewCoverage
    sources: list[SourceEvidence]
    paths: list[PathEvidence]
    checks: CheckEvidence
    limitations: list[str]


def _lines(source: bytes) -> list[str]:
    if not source:
        return []
    text = source.decode("utf-8").removesuffix("\n")
    return [line.removesuffix("\r") for line in text.split("\n")]


def _is_test(path: str) -> bool:
    name = PurePosixPath(path)
    return (
        any(part in ("test", "tests", "__tests__", "spec") for part in name.parts)
        or name.name.startswith("test_") or ".test." in name.name or ".spec." in name.name
    )


class EvidenceBuilder:
    def __init__(self, guard: SecretGuard):
        self.guard = guard
        self.sources: list[SourceEvidence] = []
        self.bytes = 0
        self.filtered = False
        self.limited = False

    def add(self, *, path: str, revision: str, side, kind, lines: list[str], start: int, end: int,
            changed: list[int] | None = None, symbol: str | None = None,
            diff_path: str | None = None, page: int | None = None,
            reference_line: int | None = None) -> SourceEvidence | None:
        snippet = "\n".join(lines[start - 1:end])
        if not snippet.strip():
            return None
        if self.guard.contains(snippet) or (symbol and self.guard.contains(symbol)):
            self.filtered = True
            return None
        if any(len(line) > MAX_EVIDENCE_LINE_LENGTH for line in lines[start - 1:end]):
            self.limited = True
            return None
        for item in self.sources:
            if (item.path, item.revision, item.start_line, item.end_line, item.kind, item.diff_path, item.reference_line) == (
                path, revision, start, end, kind, diff_path, reference_line,
            ):
                return item
        item = SourceEvidence(
            id=f"E{len(self.sources) + 1:03d}", path=path, revision=revision, side=side, kind=kind,
            start_line=start, end_line=end, snippet=snippet, changed_lines=changed or [],
            symbol=symbol, diff_path=diff_path, page=page, reference_line=reference_line,
        )
        cost = len(item.model_dump_json().encode())
        ceiling = MAX_DIFF_BYTES if diff_path else MAX_PROMPT_BYTES - 9000
        if self.bytes + cost > ceiling:
            self.limited = True
            return None
        self.sources.append(item)
        self.bytes += cost
        return item


async def _read(github, path: str, sha: str) -> bytes | None:
    try:
        return await github.source(path, sha)
    except HTTPException as exc:
        if exc.status_code in (401, 403, 409):
            raise
        return None
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


async def _head_checks(github: GitHubPullRequests, sha: str) -> CheckEvidence:
    evidence = CheckEvidence(revision=sha)
    requests = [
        github.get(f"{github.root}/commits/{sha}/check-runs", "Head check runs are unavailable.", per_page=30),
        github.get(f"{github.root}/commits/{sha}/status", "Head commit statuses are unavailable.", per_page=1),
    ]
    checks, commit = await asyncio.gather(*requests, return_exceptions=True)
    if isinstance(checks, tuple):
        data, more = checks
        if isinstance(data, dict) and isinstance(data.get("check_runs"), list):
            runs = [run for run in data["check_runs"][:30] if isinstance(run, dict) and run.get("head_sha") == sha]
            evidence.checks = {}
            for run in runs:
                key = run.get("conclusion") or run.get("status")
                if key not in ("success", "failure", "neutral", "cancelled", "skipped", "timed_out",
                               "action_required", "queued", "in_progress", "completed", "pending"):
                    key = "other"
                evidence.checks[key] = evidence.checks.get(key, 0) + 1
            evidence.limited = more or len(runs) != len(data["check_runs"])
    if isinstance(commit, tuple):
        data, _ = commit
        if isinstance(data, dict) and data.get("sha") == sha and type(data.get("total_count")) is int:
            evidence.statuses_count = data["total_count"]
            state = data.get("state")
            evidence.combined_status = state if state in ("success", "failure", "pending") else "unknown"
    return evidence


def _diff_rows(file: ChangedFile, lines: list[str], side: str) -> list[int] | None:
    """Check the full available patch side against the exact revision before clipping snippets."""
    touched = set()
    for hunk in file.hunks:
        for row in hunk.lines:
            number = row.old_line if side == "base" else row.new_line
            if number is None:
                continue
            if not 1 <= number <= len(lines) or lines[number - 1] != row.text.removesuffix("\r"):
                return None
            if row.kind == ("deletion" if side == "base" else "addition"):
                touched.add(number)
    return sorted(touched)


def _symbol_at(impact: PullImpact, file: ChangedFile, side: str, line: int) -> str | None:
    candidates = []
    for seed in impact.seeds:
        if seed.path != file.path or seed.symbol is None:
            continue
        location = seed.symbol.old if side == "base" else seed.symbol.new
        if location and location.start_line <= line <= location.end_line:
            candidates.append(location)
    location = min(candidates, key=lambda item: item.end_line - item.start_line, default=None)
    return location.name if location else None


def _diff_windows(touched: list[int], total: int, priority: set[int]) -> list[tuple[int, int]]:
    windows = []
    for line in touched:
        if windows and line <= windows[-1][1]:
            continue
        windows.append((max(1, line - 2), min(total, line + 6)))
    if len(windows) > 3:
        relevant = [window for window in windows if any(window[0] <= line <= window[1] for line in priority)]
        for window in (windows[0], windows[len(windows) // 2], windows[-1]):
            if window not in relevant:
                relevant.append(window)
        return relevant[:3]
    return windows


def _symbol_for_node(source: bytes, node: ImpactNode, repo_id: str):
    tree, raw, language, errors, _ = parse_source(source, node.path)
    if tree is None or language is None or errors:
        return None
    matches = []
    for symbol in extract_symbols(tree, raw, language):
        if symbol.kind != node.kind or symbol.name != node.name:
            continue
        qualified = f"{symbol.parent or 'anonymous'}:{symbol.name}" if symbol.kind == "method" else symbol.name
        if node.id == f"{repo_id}:{node.path}:{symbol.kind}:{qualified}":
            matches.append(symbol)
    return matches[0] if len(matches) == 1 else None


async def _path_context(github, impact, builder, seed, item, path) -> list[str]:
    end = path.edges[-1]
    node = item.node
    if not builder.guard.permits_file(node.path):
        builder.filtered = True
        return []
    target_names = set()
    if len(path.edges) > 1:
        target_names.add(path.edges[-2].dependent.name)
    elif seed.symbol:
        target_names.update(loc.name for loc in (seed.symbol.old, seed.symbol.new) if loc)
    ids = []
    baseline_import = None
    for side, sha in (("base", impact.merge_base_sha), ("head", impact.head_sha)):
        if not sha:
            continue
        source = await _read(github, node.path, sha)
        if source is None:
            continue
        lines = _lines(source)
        symbol = _symbol_for_node(source, node, github.repo_id) if node.kind != "file" else None
        if node.kind != "file" and symbol is None:
            continue
        line = end.line if side == "base" else None
        if side == "base" and line is not None and symbol and not symbol.start_line <= line <= symbol.end_line:
            continue
        reference_line = None
        if side == "base" and end.relationship == "IMPORTS" and line and 1 <= line <= len(lines):
            baseline_import = lines[line - 1].strip()
        if side == "head" and symbol and end.relationship == "CALLS":
            calls = extract_reliable_calls(source.decode("utf-8"), node.path, target_names)
            call = next((call for call in calls if call["caller"] == symbol.name
                         and call["caller_class"] == symbol.parent
                         and symbol.start_line <= call["line"] <= symbol.end_line), None)
            if call:
                line = reference_line = call["line"]
        if side == "head" and symbol and end.relationship == "INHERITS" and target_names.intersection(symbol.inherits):
            line = reference_line = symbol.start_line
        if side == "head" and end.relationship == "IMPORTS" and baseline_import:
            tree, raw, language, errors, _ = parse_source(source, node.path)
            if tree is not None and language is not None and not errors:
                matches = [number for imported in extract_symbols(tree, raw, language) if imported.kind == "import"
                           for number in range(imported.start_line, min(len(lines), imported.end_line) + 1)
                           if lines[number - 1].strip() == baseline_import]
                if len(matches) == 1:
                    line = reference_line = matches[0]
        if line is None and symbol:
            line = symbol.start_line
        if not line or not 1 <= line <= len(lines):
            continue
        item_source = builder.add(
            path=node.path, revision=sha, side=side, kind="test" if _is_test(node.path) else "affected",
            lines=lines, start=max(1, line - 3), end=min(len(lines), line + 5),
            symbol=symbol.name if symbol else None, reference_line=reference_line,
        )
        if item_source:
            ids.append(item_source.id)
    return ids


def _path_anchors(seed, sources: list[SourceEvidence]) -> list[str]:
    ids = []
    for item in sources:
        if item.diff_path != seed.path or not item.changed_lines:
            continue
        if seed.symbol is None and item.side == "base":
            ids.append(item.id)
        elif seed.symbol:
            location = seed.symbol.old if item.side == "base" else seed.symbol.new
            if location and location.path == item.path and any(
                location.start_line <= line <= location.end_line for line in item.changed_lines
            ):
                ids.append(item.id)
    return ids


async def collect_evidence(github, pr: PullRequest, driver, database, guard: SecretGuard) -> ReviewEvidence:
    github.enable_request_source_cache()
    captured: list[tuple[ChangedFile, int]] = []
    impact = await analyze_pull_impact(
        github, pr, 2, driver, database, on_file=lambda file, page: captured.append((file, page)),
    )
    limitations = list(impact.limitations)
    limitations.append("Static paths show baseline dependencies. Head excerpts do not prove runtime binding.")
    limitations.append("CI metadata is contextual. DevGraph does not run PR code or verify individual test failures.")
    builder = EvidenceBuilder(guard)
    files = [(file, page) for file, page in captured if file.patch_status == "available"]
    permitted = []
    for file, page in files:
        if guard.permits_file(file.path) and (not file.previous_path or guard.permits_file(file.previous_path)):
            permitted.append((file, page))
        else:
            builder.filtered = True
    relevant_ids = {path.seed_id for item in impact.affected for path in item.paths}
    priorities = {
        seed.path: [] for seed in impact.seeds if seed.id in relevant_ids and seed.symbol
    }
    for seed in impact.seeds:
        if seed.id in relevant_ids and seed.symbol:
            priorities[seed.path].append(seed.symbol)
    permitted.sort(key=lambda item: (item[0].path not in priorities, not _is_test(item[0].path)))
    selected = permitted[:MAX_REVIEW_FILES]
    if len(permitted) > len(selected):
        builder.limited = True

    async def get_sides(file: ChangedFile):
        sides = []
        for side, path, sha, exists in (
            ("base", file.previous_path or file.path, impact.merge_base_sha, file.status != "added"),
            ("head", file.path, pr.head.sha, file.status != "deleted"),
        ):
            if exists and sha:
                source = await _read(github, path, sha)
                if source:
                    sides.append((side, path, sha, _lines(source)))
        return sides

    reviewed = []
    try:
        async with asyncio.timeout(32):
            for offset in range(0, len(selected), 4):
                batch = selected[offset:offset + 4]
                sides_by_file = await asyncio.gather(*(get_sides(file) for file, _ in batch), return_exceptions=True)
                for (file, page), sides in zip(batch, sides_by_file):
                    if isinstance(sides, BaseException):
                        raise sides
                    count = len(builder.sources)
                    for side, path, sha, lines in sides:
                        touched = _diff_rows(file, lines, side)
                        if not touched:
                            continue
                        locations = [symbol.old if side == "base" else symbol.new
                                     for symbol in priorities.get(file.path, [])]
                        priority = {line for location in locations if location and location.path == path
                                    for line in touched if location.start_line <= line <= location.end_line}
                        windows = _diff_windows(touched, len(lines), priority)
                        if any(not any(start <= line <= end for start, end in windows) for line in touched):
                            builder.limited = True
                        for start, end in windows:
                            changed = [line for line in touched if start <= line <= end]
                            builder.add(
                                path=path, revision=sha, side=side, kind="test" if _is_test(path) else "diff",
                                lines=lines, start=start, end=end, changed=changed,
                                symbol=_symbol_at(impact, file, side, changed[0]), diff_path=file.path, page=page,
                            )
                    if len(builder.sources) > count:
                        reviewed.append(file.path)
    except TimeoutError:
        builder.limited = True

    paths = []
    path_bytes = 0
    if impact.snapshot.status == "verified":
        seeds = {seed.id: seed for seed in impact.seeds if seed.mapping == "verified"}
        candidates = [
            (item, path, seed)
            for item in impact.affected for path in item.paths
            if (seed := seeds.get(path.seed_id)) and path.edges
        ]
        candidates.sort(key=lambda entry: (entry[0].node.path == entry[2].path, entry[1].distance))
        if len(candidates) > MAX_PATHS:
            builder.limited = True
        try:
            async with asyncio.timeout(22):
                for item, path, seed in candidates[:MAX_PATHS]:
                    anchors = _path_anchors(seed, builder.sources)
                    if not anchors:
                        continue
                    if any(not guard.permits_file(edge.dependent.path) or guard.contains(edge.dependent.name)
                           or guard.contains(edge.target) for edge in path.edges):
                        builder.filtered = True
                        continue
                    ids = await _path_context(github, impact, builder, seed, item, path)
                    if not ids:
                        continue
                    evidence = PathEvidence(
                        id=f"P{len(paths) + 1:03d}", path=path, affected_id=item.node.id,
                        seed_name=seed.name, seed_kind=seed.kind, seed_change=seed.change,
                        seed_path=seed.path, seed_page=seed.page, source_ids=ids, anchor_ids=anchors,
                    )
                    if guard.contains(evidence.model_dump_json()):
                        builder.filtered = True
                        continue
                    cost = len(evidence.model_dump_json().encode())
                    if path_bytes + cost > 6500:
                        builder.limited = True
                        break
                    path_bytes += cost
                    paths.append(evidence)
        except TimeoutError:
            builder.limited = True

    linked_ids = {identifier for path in paths for identifier in path.source_ids}
    sources = [item for item in builder.sources if item.diff_path or item.id in linked_ids]
    checks = await _head_checks(github, pr.head.sha)
    if checks.checks is None or checks.statuses_count is None or checks.limited:
        limitations.append("GitHub returned incomplete or unavailable CI metadata for the head commit.")
    if impact.snapshot.status != "verified":
        limitations.append("Cross-file graph evidence is unavailable without a verified merge-base snapshot.")
    elif len(paths) < sum(len(item.paths) for item in impact.affected):
        limitations.append("Only dependency paths with usable, revision-bound source excerpts were sent for review.")
    if builder.limited:
        limitations.append("Source, diff, or dependency excerpts were clipped to the review budget.")
    if builder.filtered:
        limitations.append("Potential credentials or sensitive files were excluded from model context.")
    if len(reviewed) < pr.changed_files:
        limitations.append("Some changed files supplied no verifiable diff evidence within the review budget.")
    return ReviewEvidence(
        impact=impact, sources=sources, paths=paths, checks=checks,
        coverage=ReviewCoverage(
            changed_files=pr.changed_files, inspected_files=impact.summary.inspected_files,
            reviewed_files=reviewed, changed_symbols=impact.summary.changed_symbols,
            affected_sources=sum(item.diff_path is None for item in sources),
            test_sources=sum(item.kind == "test" for item in sources),
            partial=bool(builder.filtered or builder.limited or len(reviewed) < pr.changed_files
                         or impact.snapshot.status != "verified" or impact.snapshot.partial or impact.limitations
                         or checks.checks is None or checks.statuses_count is None or checks.limited),
        ),
        limitations=list(dict.fromkeys(limitations)),
    )


def prompt_payload(github, pr, context: ReviewEvidence, guard: SecretGuard) -> str:
    metadata = {
        "repository": github.repo_id, "number": pr.number, "base": pr.base.sha, "head": pr.head.sha,
        "merge_base": context.impact.merge_base_sha, "changed_files": pr.changed_files,
        "additions": pr.additions, "deletions": pr.deletions,
    }
    for key, value, limit in (("title", pr.title, 300), ("description", pr.description, 1500)):
        if value and not guard.contains(value):
            metadata[key] = value[:limit]
    payload = {
        "pull_request": metadata,
        "coverage": {key: value for key, value in context.coverage.model_dump().items() if key != "reviewed_files"},
        "graph_status": context.impact.snapshot.status,
        "ci": context.checks.model_dump(),
        "sources": [
            {
                **item.model_dump(exclude={"snippet"}, exclude_none=True),
                "lines": list(enumerate(item.snippet.split("\n"), start=item.start_line)),
            }
            for item in context.sources
        ],
        "paths": [path.model_dump() for path in context.paths],
    }
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
