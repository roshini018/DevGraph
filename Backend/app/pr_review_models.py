"""Typed contract for source evidence, model proposals, and verified review results."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.pr_impact import DependencyPath, Snapshot
from app.pull_requests import SHA_PATTERN

Severity = Literal["critical", "high", "medium", "low", "informational"]
Category = Literal[
    "logic", "breaking_api", "cross_file", "dependency", "exception_handling", "security",
    "performance", "edge_case", "tests", "resource_management",
]


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_sha: str = Field(pattern=SHA_PATTERN)
    head_sha: str = Field(pattern=SHA_PATTERN)
    allow_external_processing: Literal[True]


class SourceEvidence(BaseModel):
    id: str
    path: str
    revision: str
    side: Literal["base", "head"]
    kind: Literal["diff", "affected", "test"]
    start_line: int
    end_line: int
    snippet: str
    changed_lines: list[int] = Field(default_factory=list)
    symbol: str | None = None
    reference_line: int | None = None
    diff_path: str | None = None
    page: int | None = None


class PathEvidence(BaseModel):
    id: str
    path: DependencyPath
    affected_id: str
    seed_name: str
    seed_kind: str
    seed_change: Literal["added", "modified", "deleted", "renamed"]
    seed_path: str
    seed_page: int
    source_ids: list[str]
    anchor_ids: list[str]


class CheckEvidence(BaseModel):
    revision: str
    checks: dict[str, int] | None = None
    combined_status: Literal["success", "failure", "pending", "unknown"] | None = None
    statuses_count: int | None = None
    limited: bool = False


class ReviewCoverage(BaseModel):
    changed_files: int
    inspected_files: int
    reviewed_files: list[str]
    changed_symbols: int
    affected_sources: int
    test_sources: int
    partial: bool


class CitationReference(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evidence_id: str = Field(pattern=r"^E\d{3}$")
    start_line: int = Field(ge=1, strict=True)
    end_line: int = Field(ge=1, strict=True)


class Citation(CitationReference):
    quote: str = Field(min_length=1, max_length=4000)


class FindingFields(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=160)
    severity: Severity
    category: Category
    explanation: str = Field(min_length=1, max_length=1400)
    consequence: str = Field(min_length=1, max_length=900)
    resolution: str = Field(min_length=1, max_length=1400)
    path_ids: list[str] = Field(max_length=3)


class ProposedFinding(FindingFields):
    citations: list[CitationReference] = Field(min_length=1, max_length=6)


class ProposedReview(BaseModel):
    model_config = ConfigDict(extra="forbid")

    summary: str = Field(min_length=1, max_length=900)
    findings: list[ProposedFinding] = Field(max_length=10)


def review_response_schema() -> dict:
    # Nested bounded lists and numeric ranges can exceed Gemini's schema state limit.
    # The provider enforces the shape; the local parser and verifier enforce the bounds.
    local_constraints = {"minLength", "maxLength", "minItems", "maxItems", "minimum", "pattern"}

    def shape(node):
        if isinstance(node, dict):
            return {key: shape(value) for key, value in node.items() if key not in local_constraints}
        if isinstance(node, list):
            return [shape(value) for value in node]
        return node

    return shape(ProposedReview.model_json_schema())


class ReviewFinding(FindingFields):
    citations: list[Citation] = Field(min_length=1, max_length=6)
    id: str
    file_path: str
    start_line: int
    end_line: int
    revision: str
    diff_side: Literal["base", "head"]
    affected_symbol: str | None
    evidence_ids: list[str]
    verification: Literal["location_validated"]
    assessment: Literal["potential_issue"]
    diff_path: str
    diff_page: int
    diff_line: int


class ReviewResult(BaseModel):
    repo_id: str
    number: int
    base_sha: str
    head_sha: str
    merge_base_sha: str | None
    graph: Snapshot
    coverage: ReviewCoverage
    generated_at: datetime
    provider: Literal["openai", "gemini"]
    model: str
    summary: str
    findings: list[ReviewFinding]
    evidence: list[SourceEvidence]
    paths: list[PathEvidence]
    checks: CheckEvidence
    limitations: list[str]
    rejected_findings: int
