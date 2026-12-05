"""Deep Neo4j Cypher queries for node details, shortest-path connections, blast-radius impact, files, and search."""

from typing import Any
from neo4j import AsyncDriver
from app.graph import get_candidate_repo_ids
from app.models import CodeChunk


async def query_node_detail(
    driver: AsyncDriver,
    repo_id: str,
    node_id: str,
    database: str | None = None,
) -> dict[str, Any] | None:
    """Retrieve metadata, callers, callees, imports, and inheritance for a node."""
    repo_ids = get_candidate_repo_ids(repo_id)
    kwargs = {"database": database} if database else {}

    node_query = """
    MATCH (n)
    WHERE n.repo_id IN $repo_ids
      AND (n.id = $node_id OR n.name = $node_id OR n.path = $node_id)
    RETURN n, labels(n) AS lbls
    LIMIT 1
    """

    callers_query = """
    MATCH (caller)-[r:CALLS|IMPORTS|INHERITS]->(target {id: $resolved_id})
    WHERE caller.repo_id IN $repo_ids
    RETURN caller, labels(caller) AS lbls, type(r) AS rel_type, r.line AS line
    LIMIT 50
    """

    callees_query = """
    MATCH (source {id: $resolved_id})-[r:CALLS|IMPORTS|INHERITS|DEFINES]->(callee)
    WHERE callee.repo_id IN $repo_ids AND NOT callee:CodeChunk
    RETURN callee, labels(callee) AS lbls, type(r) AS rel_type, r.line AS line
    LIMIT 50
    """

    async with driver.session(**kwargs) as session:
        res = await session.run(node_query, {"repo_ids": repo_ids, "node_id": node_id})
        rec = await res.single()
        if not rec:
            return None

        node = rec["n"]
        lbls = rec["lbls"] or []
        resolved_id = node.get("id", node_id)
        kind = lbls[0].lower() if lbls else "symbol"

        callers = []
        imports = []
        inherits_from = []
        c_res = await session.run(callers_query, {"repo_ids": repo_ids, "resolved_id": resolved_id})
        async for row in c_res:
            c_node = row["caller"]
            r_type = (row["rel_type"] or "").lower()
            entry = {
                "id": c_node.get("id", ""),
                "label": c_node.get("name") or c_node.get("path") or c_node.get("id", ""),
                "kind": (row["lbls"][0].lower() if row["lbls"] else "symbol"),
                "file": c_node.get("file_path") or c_node.get("path") or "",
                "line": row["line"] or c_node.get("start_line") or 1,
                "relationship": r_type,
            }
            callers.append(entry)

        callees = []
        e_res = await session.run(callees_query, {"repo_ids": repo_ids, "resolved_id": resolved_id})
        async for row in e_res:
            t_node = row["callee"]
            r_type = (row["rel_type"] or "").lower()
            entry = {
                "id": t_node.get("id", ""),
                "label": t_node.get("name") or t_node.get("path") or t_node.get("id", ""),
                "kind": (row["lbls"][0].lower() if row["lbls"] else "symbol"),
                "file": t_node.get("file_path") or t_node.get("path") or "",
                "line": row["line"] or t_node.get("start_line") or 1,
                "relationship": r_type,
            }
            if r_type == "imports":
                imports.append(entry["label"])
            elif r_type == "inherits":
                inherits_from.append(entry["label"])
            else:
                callees.append(entry)

    return {
        "id": resolved_id,
        "label": node.get("name") or node.get("path") or resolved_id,
        "kind": kind,
        "file": node.get("file_path") or node.get("path") or "",
        "start_line": node.get("start_line") or 1,
        "end_line": node.get("end_line") or 1,
        "signature": node.get("signature") or "",
        "docstring": node.get("docstring") or "",
        "callers": callers,
        "callees": callees,
        "imports": imports,
        "inherits": inherits_from,
    }


async def query_connection(
    driver: AsyncDriver,
    repo_id: str,
    source: str,
    target: str,
    database: str | None = None,
) -> dict[str, Any]:
    """Calculate shortest path connectivity between two symbols or files."""
    repo_ids = get_candidate_repo_ids(repo_id)
    kwargs = {"database": database} if database else {}

    path_query = """
    MATCH (s), (t)
    WHERE s.repo_id IN $repo_ids AND t.repo_id IN $repo_ids
      AND (s.id = $source OR s.name = $source OR s.path = $source OR s.id ENDS WITH (":" + $source) OR s.id ENDS WITH ("/" + $source))
      AND (t.id = $target OR t.name = $target OR t.path = $target OR t.id ENDS WITH (":" + $target) OR t.id ENDS WITH ("/" + $target))
      AND s.id <> t.id
    MATCH p = shortestPath((s)-[:CALLS|IMPORTS|DEFINES|INHERITS*1..8]-(t))
    RETURN [n IN nodes(p) | {
        id: n.id,
        label: coalesce(n.name, n.path, n.id),
        kind: toLower(head(labels(n))),
        file: coalesce(n.file_path, n.path, ""),
        start_line: coalesce(n.start_line, 1),
        end_line: coalesce(n.end_line, 1),
        signature: coalesce(n.signature, "")
    }] AS path_nodes,
    [r IN relationships(p) | {
        id: elementId(r),
        source: startNode(r).id,
        target: endNode(r).id,
        kind: toLower(type(r)),
        line: coalesce(r.line, 1),
        resolved: true
    }] AS path_edges
    LIMIT 1
    """

    async with driver.session(**kwargs) as session:
        res = await session.run(
            path_query,
            {"repo_ids": repo_ids, "source": source, "target": target},
        )
        rec = await res.single()
        if not rec:
            return {
                "found": False,
                "source_id": source,
                "target_id": target,
                "nodes": [],
                "edges": [],
                "length": 0,
                "description": f"No dependency path found between '{source}' and '{target}'.",
            }

        nodes = rec["path_nodes"]
        edges = rec["path_edges"]
        names = [n["label"] for n in nodes]
        return {
            "found": True,
            "source_id": nodes[0]["id"],
            "target_id": nodes[-1]["id"],
            "nodes": nodes,
            "edges": edges,
            "length": len(edges),
            "description": f"Connected via {len(edges)} hop(s): " + " → ".join(names),
        }


async def query_impact(
    driver: AsyncDriver,
    repo_id: str,
    target_ids: list[str],
    depth: int = 3,
    database: str | None = None,
) -> dict[str, Any]:
    """Compute transitive blast radius impact analysis for modified target symbols/files."""
    repo_ids = get_candidate_repo_ids(repo_id)
    kwargs = {"database": database} if database else {}
    bounded_depth = max(1, min(depth, 5))

    impact_query = f"""
    MATCH (target)
    WHERE target.repo_id IN $repo_ids
      AND (
        target.id IN $target_ids
        OR target.name IN $target_ids
        OR target.path IN $target_ids
        OR target.file_path IN $target_ids
        OR any(t IN $target_ids WHERE target.id ENDS WITH (":" + t) OR target.id ENDS WITH ("/" + t))
      )
    MATCH p = (dependent)-[:CALLS|IMPORTS|DEFINES|INHERITS*1..{bounded_depth}]-(target)
    WHERE dependent.repo_id IN $repo_ids
      AND dependent.id <> target.id
      AND NOT dependent:Repository
      AND NOT dependent:CodeChunk
    RETURN dependent.id AS node_id,
           length(p) AS distance,
           [n in nodes(p) | n.id] AS path_nodes
    """

    impacted_map: dict[str, dict[str, Any]] = {}

    async with driver.session(**kwargs) as session:
        res = await session.run(impact_query, {"repo_ids": repo_ids, "target_ids": target_ids})
        async for rec in res:
            n_id = rec["node_id"]
            dist = int(rec["distance"])
            path_nodes = rec["path_nodes"]

            if n_id not in impacted_map or dist < impacted_map[n_id]["distance"]:
                risk = "high" if dist == 1 else ("medium" if dist == 2 else "low")
                impacted_map[n_id] = {
                    "node_id": n_id,
                    "distance": dist,
                    "path": path_nodes,
                    "risk": risk,
                    "direct": dist == 1,
                }

    impacted_nodes = sorted(
        impacted_map.values(),
        key=lambda x: (x["distance"], x["node_id"]),
    )

    return {
        "target_ids": target_ids,
        "impacted_nodes": impacted_nodes,
        "total_impacted": len(impacted_nodes),
        "max_depth": bounded_depth,
    }


async def query_repo_files(
    driver: AsyncDriver,
    repo_id: str,
    database: str | None = None,
) -> list[dict[str, Any]]:
    """List indexed files and their extracted symbols from the Neo4j Knowledge Graph."""
    repo_ids = get_candidate_repo_ids(repo_id)
    kwargs = {"database": database} if database else {}

    query = """
    MATCH (f:File)
    WHERE f.repo_id IN $repo_ids
    OPTIONAL MATCH (f)-[:DEFINES]->(sym)
    RETURN f.path AS path,
           f.language AS language,
           f.lines AS lines,
           collect(DISTINCT sym.name) AS symbols
    ORDER BY f.path
    """

    files: list[dict[str, Any]] = []
    async with driver.session(**kwargs) as session:
        res = await session.run(query, {"repo_ids": repo_ids})
        async for rec in res:
            syms = [s for s in (rec["symbols"] or []) if s]
            files.append(
                {
                    "path": rec["path"] or "",
                    "content": "",
                    "language": rec["language"] or "Plain Text",
                    "lines": rec["lines"] or 0,
                    "analyzed": True,
                    "symbols": syms,
                }
            )
    return files


async def query_graph_search(
    driver: AsyncDriver,
    repo_id: str,
    query: str,
    limit: int = 20,
    database: str | None = None,
) -> list[dict[str, Any]]:
    """Search for symbols and files in Neo4j matching a query string."""
    repo_ids = get_candidate_repo_ids(repo_id)
    kwargs = {"database": database} if database else {}
    q_low = (query or "").strip().lower()
    if not q_low:
        return []

    cypher = """
    MATCH (n)
    WHERE n.repo_id IN $repo_ids
      AND (n:File OR n:Class OR n:Function OR n:Method OR n:Interface)
      AND (
        toLower(coalesce(n.name, "")) CONTAINS $q
        OR toLower(coalesce(n.path, "")) CONTAINS $q
        OR toLower(coalesce(n.file_path, "")) CONTAINS $q
        OR toLower(coalesce(n.signature, "")) CONTAINS $q
      )
    RETURN n.id AS id,
           labels(n) AS lbls,
           coalesce(n.name, n.path, n.id) AS name,
           coalesce(n.file_path, n.path, "") AS file_path,
           coalesce(n.start_line, 1) AS line,
           coalesce(n.signature, n.path, "") AS snippet
    LIMIT $limit
    """

    matches: list[dict[str, Any]] = []
    async with driver.session(**kwargs) as session:
        res = await session.run(cypher, {"repo_ids": repo_ids, "q": q_low, "limit": limit})
        async for rec in res:
            lbls = rec["lbls"] or ["symbol"]
            kind = lbls[0].lower()
            matches.append(
                {
                    "id": rec["id"],
                    "type": "file" if kind == "file" else "symbol",
                    "name": rec["name"],
                    "file_path": rec["file_path"],
                    "line": rec["line"],
                    "match_snippet": rec["snippet"],
                }
            )
    return matches


async def query_repo_chunks(
    driver: AsyncDriver,
    repo_id: str,
    limit: int = 1000,
    database: str | None = None,
) -> list[CodeChunk]:
    """Load persisted CodeChunk nodes from Neo4j (used to rebuild BM25 cache cleanly)."""
    repo_ids = get_candidate_repo_ids(repo_id)
    kwargs = {"database": database} if database else {}

    cypher = """
    MATCH (c:CodeChunk)
    WHERE c.repo_id IN $repo_ids
    RETURN c.id AS chunk_id,
           c.repo_id AS repo_id,
           c.file_path AS file_path,
           c.kind AS kind,
           c.symbol_name AS symbol_name,
           c.start_line AS start_line,
           c.end_line AS end_line,
           c.content AS content,
           c.context AS context,
           c.token_count AS token_count
    LIMIT $limit
    """

    chunks: list[CodeChunk] = []
    async with driver.session(**kwargs) as session:
        res = await session.run(cypher, {"repo_ids": repo_ids, "limit": limit})
        async for rec in res:
            chunks.append(
                CodeChunk(
                    chunk_id=rec["chunk_id"],
                    repo_id=rec["repo_id"] or repo_id,
                    file_path=rec["file_path"] or "",
                    language="Unknown",
                    kind=rec["kind"] or "code_block",
                    symbol_name=rec["symbol_name"] or None,
                    start_line=rec["start_line"] or 1,
                    end_line=rec["end_line"] or 1,
                    content=rec["content"] or "",
                    context=rec["context"] or None,
                    token_count=rec["token_count"] or 0,
                )
            )
    return chunks
