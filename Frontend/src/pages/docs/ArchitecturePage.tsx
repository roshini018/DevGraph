import React from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  GitFork,
  FileCode,
  Network,
  Database,
  Search,
  MessageSquare,
  CheckCircle2,
  ExternalLink,
  Code2,
  GitCompare,
  Sparkles,
  BookOpen,
  Layers,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';

/* ─── pipeline stages ─── */
const pipelineStages: {
  id: string;
  label: string;
  icon: React.ReactNode;
  status: 'implemented' | 'planned';
  description: string;
  details: string[];
}[] = [
  {
    id: 'fetch',
    label: 'GitHub Fetch',
    icon: <GitFork className="w-5 h-5" />,
    status: 'implemented',
    description:
      'DevGraph connects via GitHub OAuth or public repository URLs and fetches repository metadata, recursive git trees, and source files from the default branch.',
    details: [
      'Read-only OAuth scopes and public GitHub REST API support — no write permissions granted.',
      'Fetches the recursive tree on the default branch (main / master) while skipping binary artifacts.',
      'Filters AST-indexable source extensions (.py, .js, .jsx, .ts, .tsx) and recognizes 17 file languages/formats in the explorer.',
    ],
  },
  {
    id: 'parse',
    label: 'Tree-sitter AST',
    icon: <FileCode className="w-5 h-5" />,
    status: 'implemented',
    description:
      'Source files are parsed deterministically using Tree-sitter grammars into Abstract Syntax Trees to extract symbols, signatures, docstrings, imports, and code chunks.',
    details: [
      'Multi-language Tree-sitter engine (tree-sitter 0.23.2) supporting Python, JavaScript, TypeScript, and TSX.',
      'Extracts classes, functions, methods, TypeScript interfaces, and import/require statements with exact line & column offsets.',
      'Generates deterministic semantic CodeChunks (chk_...) aligned to symbol boundaries for retrieval and indexing.',
      'Resilient to partial syntax errors — recovers valid symbols even in incomplete files.',
    ],
  },
  {
    id: 'graph',
    label: 'Graph Construction',
    icon: <Network className="w-5 h-5" />,
    status: 'implemented',
    description:
      'Extracted symbols and resolved cross-file dependencies are assembled into an interactive directed graph rendered with React Flow and Dagre swimlane layouts.',
    details: [
      'Nodes: files, classes, functions, methods, and interfaces grouped into architectural swimlanes (API, Services, Models, Utils, Tests).',
      'Edges: CONTAINS, DEFINES, IMPORTS (with relative/alias path resolution), and AST-verified CALLS relationships.',
      'Supports bidirectional traversal, shortest-path connection tracing, and 1–3 hop blast-radius impact analysis.',
      'Cycle detection prevents infinite traversal in circular dependency chains.',
    ],
  },
  {
    id: 'storage',
    label: 'Neo4j Graph Storage',
    icon: <Database className="w-5 h-5" />,
    status: 'implemented',
    description:
      'The constructed knowledge graph is persisted in Neo4j Aura/Bolt using idempotent MERGE operations, uniqueness constraints, and repo-scoped indexes.',
    details: [
      'Persists Repository, File, Class, Method, Function, Interface, Import, and CodeChunk nodes.',
      'Enforces schema uniqueness constraints and repo_id indexes for fast multi-repo isolation and clean re-indexing.',
      'Serves structural Cypher queries via FastAPI endpoints (/graph, /graph/stats, /graph/index).',
    ],
  },
  {
    id: 'vector',
    label: 'Qdrant Vector Index',
    icon: <Search className="w-5 h-5" />,
    status: 'implemented',
    description:
      'Semantic CodeChunks are embedded into 1536-dimensional vectors and stored in Qdrant Cloud (devgraph_chunks) for dense similarity search.',
    details: [
      'Upserts symbol-aligned CodeChunks into Qdrant Cloud with repo_id payload filtering.',
      'Uses OpenAI text-embedding-3-small with automatic deterministic projection fallback when API quota is unavailable.',
      'Combines dense vector similarity with Neo4j structural graph traversal and BM25 lexical matching.',
    ],
  },
  {
    id: 'bm25',
    label: 'BM25 Keyword Search',
    icon: <Search className="w-5 h-5" />,
    status: 'implemented',
    description:
      'An Okapi BM25 lexical index over symbol identifiers, file paths, and code tokens complements dense vector search for exact identifier matching.',
    details: [
      'Code-aware tokenization splits snake_case and camelCase identifiers with disk persistence.',
      'Fused with Qdrant vector results via Reciprocal Rank Fusion (RRF) before Neo4j neighborhood expansion.',
      'Eliminates semantic drift when querying exact function, class, or error names.',
    ],
  },
  {
    id: 'llm',
    label: 'Grounded AI Q&A',
    icon: <MessageSquare className="w-5 h-5" />,
    status: 'implemented',
    description:
      'Hybrid RAG context (Qdrant + BM25 + Neo4j 1-hop graph) feeds the AI agent to synthesize answers with verified file and line citations.',
    details: [
      'Plan -> Hybrid Retrieve -> LLM Generate (Gemini / OpenAI) -> Verify Citations pipeline.',
      'Every answer attaches clickable EvidenceCard citations pointing to exact file paths and start-end line numbers.',
      'Deterministic grounded summary fallback ensures reliable cited answers even if external LLM APIs fail.',
    ],
  },
];

/* ─── Supported Languages ─── */
interface SupportedLangRow {
  language: string;
  extensions: string;
  tier: 'ast' | 'recognized';
  grammar: string;
  capabilities: string;
}

const languageMatrix: SupportedLangRow[] = [
  {
    language: 'Python',
    extensions: '.py, .pyi, .pyw',
    tier: 'ast',
    grammar: 'tree-sitter-python',
    capabilities:
      'Full AST extraction of functions, async functions, classes, methods, docstrings, decorators, imports (relative & absolute), and reliable CALLS edges.',
  },
  {
    language: 'JavaScript',
    extensions: '.js, .jsx, .mjs, .cjs',
    tier: 'ast',
    grammar: 'tree-sitter-javascript',
    capabilities:
      'AST extraction of ES6+ & CommonJS functions, arrow functions, classes, methods, import/require() dependencies, and call expressions.',
  },
  {
    language: 'TypeScript',
    extensions: '.ts, .mts, .cts',
    tier: 'ast',
    grammar: 'tree-sitter-typescript',
    capabilities:
      'AST extraction of typed functions, arrow functions, classes, methods, TypeScript interface declarations, path-aliased imports (@/ / ~), and calls.',
  },
  {
    language: 'TypeScript (TSX)',
    extensions: '.tsx',
    tier: 'ast',
    grammar: 'tree-sitter-typescript (TSX)',
    capabilities:
      'AST extraction of React TSX functional/class components, props interfaces, hooks, module imports, and component/helper call relationships.',
  },
  {
    language: 'Systems & Backend Languages (Go, Rust, Java, C, C++)',
    extensions: '.go, .rs, .java, .c, .h, .cpp, .cc, .hpp',
    tier: 'recognized',
    grammar: 'Language Map (AST planned)',
    capabilities:
      'Recognized by file extension in the repository explorer and interactive code viewer with clean metadata inspection; AST graph grammars planned.',
  },
  {
    language: 'Scripting, Query & Web Styles (Shell, SQL, HTML, CSS, SCSS)',
    extensions: '.sh, .bash, .sql, .html, .htm, .css, .scss',
    tier: 'recognized',
    grammar: 'Language Map',
    capabilities:
      'Recognized in the file tree and code viewer for repository navigation alongside core application source files.',
  },
  {
    language: 'Config, Data & Documentation (JSON, YAML, TOML, XML, Markdown, Text)',
    extensions: '.json, .yaml, .yml, .toml, .xml, .md, .txt',
    tier: 'recognized',
    grammar: 'Language Map',
    capabilities:
      'Recognized as structured configuration and documentation formats; binary assets (.png, .pdf, .zip, .wasm, etc.) are safely excluded.',
  },
];

/* ─── Base Paper vs DevGraph Comparison ─── */
interface ComparisonRow {
  dimension: string;
  basePaper: string;
  devGraph: string;
}

const basePaperComparisons: ComparisonRow[] = [
  {
    dimension: 'Primary Objective',
    basePaper:
      'Automated repository-level code generation (synthesizing missing function/method bodies evaluated via pass@1 on EvoCodeBench).',
    devGraph:
      'Interactive repository intelligence: architectural visualization, blast-radius impact prediction, connection tracing, and citation-grounded Q&A.',
  },
  {
    dimension: 'Programming Languages',
    basePaper:
      'Python only (Section IV-A evaluates Python repositories exclusively; multi-language support is listed as Future Work in Section VI).',
    devGraph:
      '4 Tree-sitter AST grammars (Python, JavaScript, TypeScript, TSX across 11 extensions) + 17 recognized languages/formats (27 extensions) in the explorer.',
  },
  {
    dimension: 'Parsing & Code Extraction',
    basePaper:
      'Python AST extraction identifying Classes, Methods, Functions, Attributes, plus an offline LLM step generating natural-language snippet descriptions.',
    devGraph:
      'Deterministic multi-language Tree-sitter parser extracting Files, Classes, Methods, Functions, TypeScript Interfaces, Imports, exact line/column spans, and symbol-aligned CodeChunks without extra offline LLM generation overhead.',
  },
  {
    dimension: 'Knowledge Graph Schema',
    basePaper:
      'Neo4j schema with File, Class, Method, Function, Attribute, and Generated Description nodes linked via defines class, defines a function, has a method, used in, has an attribute, and has description.',
    devGraph:
      'Neo4j property graph with Repository, File, Class, Method, Function, Interface, Import, and CodeChunk nodes connected by CONTAINS, DEFINES, IMPORTS (cross-file module resolution), HAS_CHUNK, and AST-verified CALLS edges.',
  },
  {
    dimension: 'Retrieval & Indexing Architecture',
    basePaper:
      'Single-store Neo4j setup combining Neo4j Full-Text Indexes + Neo4j Vector Indexes (all-MiniLM V6 embeddings on docs & LLM descriptions), LLM query entity extraction, n-hop subgraph traversal, and embedding-based subgraph pruning.',
    devGraph:
      'Decoupled multi-store architecture pairing Neo4j Cypher graph traversal with Qdrant Cloud vector storage and BM25 keyword search (hybrid retrieval design) for fast structural + semantic lookup.',
  },
  {
    dimension: 'Impact & Dependency Analysis',
    basePaper:
      'Not provided — n-hop traversal is used internally only to assemble LLM code-generation context.',
    devGraph:
      'Dedicated interactive Blast-Radius Impact Engine (1–3 hop depth), High/Medium/Low risk scoring, affected caller & test-coverage checks, and shortest-path Connections view.',
  },
  {
    dimension: 'User Interface & Workflow',
    basePaper:
      'Command-line research prototype and offline benchmark runner over static local benchmark repositories (no web UI or live GitHub connector).',
    devGraph:
      'Full-stack React + TypeScript + FastAPI web workspace with GitHub OAuth / public URL ingestion, IDE code explorer, React Flow + Dagre swimlane graph canvas, and grounded AI assistant panel with clickable line citations.',
  },
];

const keyEnhancements = [
  {
    title: 'Single-Language → Multi-Language AST',
    detail:
      'Moves beyond the base paper’s Python-only limitation by integrating Tree-sitter grammars for Python, JavaScript, TypeScript, and TSX plus 17 recognized explorer languages.',
  },
  {
    title: 'Code Generation → Software Engineering Intelligence',
    detail:
      'Shifts from offline function-body infilling to practical developer workflows: dependency visualization, blast-radius impact analysis, risk scoring, and call-path tracing.',
  },
  {
    title: 'Offline Script → Live GitHub Web Workspace',
    detail:
      'Replaces static benchmark scripts with an interactive IDE workspace connected directly to GitHub repositories via OAuth/public URLs and Neo4j Aura.',
  },
  {
    title: 'Unverified Output → Line-Level Citation Grounding',
    detail:
      'Maps every extracted symbol, graph edge, and AI answer citation back to deterministic AST line offsets (start_line–end_line) for instant source verification.',
  },
];

export const ArchitecturePage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-bg text-text font-sans selection:bg-green-soft selection:text-green-bright">
      {/* Sticky nav */}
      <header className="sticky top-0 z-40 bg-bg border-b border-line px-6 h-14 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2 text-muted hover:text-text transition-colors text-xs font-mono cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Home
          </button>
          <span className="text-line">/</span>
          <Link
            to="/#documentation"
            className="text-muted hover:text-text transition-colors text-xs font-mono"
          >
            Documentation
          </Link>
          <span className="text-line">/</span>
          <span className="text-text text-xs font-mono font-medium">Architecture</span>
        </div>
        <Button variant="white" size="sm" onClick={() => navigate('/connect')}>
          Connect GitHub
        </Button>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-16 space-y-16">
        {/* Header */}
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Badge variant="green">Architecture</Badge>
            <span className="text-xs font-mono text-muted">Techniques, Languages &amp; Base Paper Comparison</span>
          </div>
          <h1 className="text-4xl sm:text-5xl font-semibold tracking-[-0.03em] text-text">
            How DevGraph works
          </h1>
          <p className="text-muted text-lg leading-relaxed max-w-2xl">
            An end-to-end look at DevGraph&apos;s AST parsing engine, knowledge graph storage,
            supported programming languages, and how our proposed system advances beyond the base paper.
          </p>

          {/* Section Jump Links */}
          <nav aria-label="Architecture sections" className="flex flex-wrap gap-2 pt-2">
            <a
              href="#pipeline"
              className="px-3 py-1 rounded-full border border-line bg-surface hover:border-line-strong text-xs font-mono text-muted hover:text-text transition-colors"
            >
              Data Pipeline
            </a>
            <a
              href="#stages"
              className="px-3 py-1 rounded-full border border-line bg-surface hover:border-line-strong text-xs font-mono text-muted hover:text-text transition-colors"
            >
              Techniques &amp; Tools
            </a>
            <a
              href="#languages"
              className="px-3 py-1 rounded-full border border-line bg-surface hover:border-line-strong text-xs font-mono text-muted hover:text-green-bright transition-colors"
            >
              Supported Languages (4 AST / 17 Recognized)
            </a>
            <a
              href="#basepaper-comparison"
              className="px-3 py-1 rounded-full border border-green/30 bg-green-soft/60 hover:border-green-bright text-xs font-mono text-green-bright transition-colors"
            >
              DevGraph vs. Base Paper
            </a>
            <a
              href="#status"
              className="px-3 py-1 rounded-full border border-line bg-surface hover:border-line-strong text-xs font-mono text-muted hover:text-text transition-colors"
            >
              Implementation Status
            </a>
          </nav>
        </div>

        {/* Architecture flow diagram */}
        <section id="pipeline" className="space-y-6 scroll-mt-20">
          <h2 className="text-xl font-semibold text-text tracking-tight">Data pipeline</h2>
          <p className="text-sm text-subtle leading-relaxed">
            DevGraph processes your codebase through a multi-stage pipeline. Structural extraction
            and graph construction are deterministic and reproducible — no probabilistic guessing.
          </p>

          {/* Visual flow */}
          <div className="rounded-xl border border-line bg-surface p-6 overflow-x-auto">
            <div className="flex items-center gap-2 min-w-max">
              {pipelineStages.map((stage, i) => (
                <React.Fragment key={stage.id}>
                  <div
                    className={`flex flex-col items-center gap-2 px-4 py-3 rounded-lg border min-w-[120px] transition-colors ${
                      stage.status === 'implemented'
                        ? 'border-green-bright/30 bg-green-bright/5'
                        : 'border-line bg-raised'
                    }`}
                  >
                    <div
                      className={
                        stage.status === 'implemented' ? 'text-green-bright' : 'text-muted'
                      }
                    >
                      {stage.icon}
                    </div>
                    <span className="text-[11px] font-mono text-text text-center leading-tight">
                      {stage.label}
                    </span>
                    <Badge
                      variant={stage.status === 'implemented' ? 'green' : 'neutral'}
                    >
                      {stage.status === 'implemented' ? 'Live' : 'Planned'}
                    </Badge>
                  </div>
                  {i < pipelineStages.length - 1 && (
                    <ArrowRight className="w-4 h-4 text-line shrink-0" />
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>
        </section>

        {/* Detailed breakdown */}
        <section id="stages" className="space-y-6 scroll-mt-20">
          <h2 className="text-xl font-semibold text-text tracking-tight">Techniques &amp; stage details</h2>
          <div className="space-y-4">
            {pipelineStages.map((stage) => (
              <div
                key={stage.id}
                className="rounded-lg border border-line bg-surface p-6 space-y-4 hover:border-line-strong transition-colors"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div
                      className={
                        stage.status === 'implemented' ? 'text-green-bright' : 'text-muted'
                      }
                    >
                      {stage.icon}
                    </div>
                    <h3 className="font-semibold text-text text-base">{stage.label}</h3>
                  </div>
                  <Badge variant={stage.status === 'implemented' ? 'green' : 'neutral'}>
                    {stage.status === 'implemented' ? 'Implemented' : 'Planned'}
                  </Badge>
                </div>
                <p className="text-sm text-subtle leading-relaxed">{stage.description}</p>
                <ul className="space-y-2">
                  {stage.details.map((d, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 text-xs text-muted leading-relaxed"
                    >
                      <CheckCircle2 className="w-3 h-3 text-green-bright mt-0.5 shrink-0" />
                      {d}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* Programming Languages Recognized, Extracted & Supported */}
        <section id="languages" className="space-y-6 scroll-mt-20">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-mono text-green-bright uppercase tracking-wider">
              <Code2 className="w-4 h-4" />
              <span>Language Coverage</span>
            </div>
            <h2 className="text-xl font-semibold text-text tracking-tight">
              Programming languages recognized, extracted &amp; supported
            </h2>
            <p className="text-sm text-subtle leading-relaxed">
              DevGraph combines multi-grammar Tree-sitter AST parsing for knowledge graph extraction
              with broad file-extension recognition across repository explorers and code viewers.
            </p>
          </div>

          {/* Summary Stat Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-lg border border-green/30 bg-green-soft/30 p-5 space-y-1.5">
              <div className="text-2xl font-mono font-bold text-green-bright">4 Grammars</div>
              <div className="text-sm font-medium text-text">Full AST &amp; Graph Extraction</div>
              <p className="text-xs text-subtle leading-relaxed">
                Python, JavaScript, TypeScript, and TSX parsed into symbols, chunks, and Neo4j edges.
              </p>
            </div>
            <div className="rounded-lg border border-line bg-surface p-5 space-y-1.5">
              <div className="text-2xl font-mono font-bold text-text">11 Extensions</div>
              <div className="text-sm font-medium text-text">Tree-sitter Source Targets</div>
              <p className="text-xs text-subtle font-mono leading-relaxed">
                .py .pyi .pyw .js .jsx .mjs .cjs .ts .mts .cts .tsx
              </p>
            </div>
            <div className="rounded-lg border border-line bg-surface p-5 space-y-1.5">
              <div className="text-2xl font-mono font-bold text-text">17 Languages</div>
              <div className="text-sm font-medium text-text">27 Recognized File Formats</div>
              <p className="text-xs text-subtle leading-relaxed">
                Includes Go, Rust, Java, C, C++, Shell, SQL, HTML, CSS, SCSS, JSON, YAML, TOML, XML, and Markdown.
              </p>
            </div>
          </div>

          {/* Language Capability Matrix */}
          <div className="rounded-lg border border-line bg-surface overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-raised">
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider">
                    Language / Group
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider">
                    Extensions
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider">
                    Support Level
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider hidden md:table-cell">
                    Extraction &amp; Recognition Capabilities
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {languageMatrix.map((row) => (
                  <tr key={row.language}>
                    <td className="px-5 py-3.5 text-text font-medium align-top">
                      <div>{row.language}</div>
                      <div className="text-[11px] font-mono text-subtle mt-0.5">{row.grammar}</div>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-muted align-top">
                      {row.extensions}
                    </td>
                    <td className="px-5 py-3.5 align-top">
                      <Badge variant={row.tier === 'ast' ? 'green' : 'neutral'}>
                        {row.tier === 'ast' ? 'AST + Graph Live' : 'Recognized'}
                      </Badge>
                    </td>
                    <td className="px-5 py-3.5 text-subtle text-xs leading-relaxed hidden md:table-cell align-top">
                      {row.capabilities}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Proposed Project (DevGraph) vs. Base Paper Comparison */}
        <section id="basepaper-comparison" className="space-y-6 scroll-mt-20">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-mono text-green-bright uppercase tracking-wider">
              <GitCompare className="w-4 h-4" />
              <span>Research Comparison</span>
            </div>
            <h2 className="text-xl font-semibold text-text tracking-tight">
              Proposed System (DevGraph) vs. Base Paper
            </h2>
            <p className="text-sm text-subtle leading-relaxed">
              How our proposed <strong className="text-text font-medium">DevGraph</strong> platform
              extends and differentiates from the reference base paper.
            </p>
          </div>

          {/* Base Paper Reference Card */}
          <div className="rounded-lg border border-line-strong bg-raised/60 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-mono text-muted">
                <BookOpen className="w-3.5 h-3.5 text-green-bright" />
                <span>Reference Base Paper (arXiv:2505.14394v1 · May 2025)</span>
              </div>
              <div className="text-sm font-semibold text-text">
                &ldquo;Knowledge Graph Based Repository-Level Code Generation&rdquo;
              </div>
              <div className="text-xs text-subtle">
                Mihir Athale (Northeastern University) &amp; Vishal Vaddina (Quantiphi Inc.) —
                Evaluated on EvoCodeBench (275 Python samples, 36.36% pass@1).
              </div>
            </div>
            <Badge variant="neutral" className="self-start sm:self-center shrink-0">
              Baseline Architecture
            </Badge>
          </div>

          {/* Side-by-side Comparison Table */}
          <div className="rounded-lg border border-line bg-surface overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-raised">
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider w-[180px]">
                    Dimension
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider">
                    Base Paper (Athale &amp; Vaddina, 2025)
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-green-bright uppercase tracking-wider">
                    DevGraph (Proposed Project)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {basePaperComparisons.map((item) => (
                  <tr key={item.dimension}>
                    <td className="px-5 py-4 text-text font-medium align-top text-xs font-mono">
                      {item.dimension}
                    </td>
                    <td className="px-5 py-4 text-subtle text-xs leading-relaxed align-top">
                      {item.basePaper}
                    </td>
                    <td className="px-5 py-4 text-text text-xs leading-relaxed align-top bg-green-soft/10">
                      {item.devGraph}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Key Enhancements Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {keyEnhancements.map((enh) => (
              <div
                key={enh.title}
                className="rounded-lg border border-line bg-surface p-5 space-y-2 hover:border-line-strong transition-colors"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-text">
                  <Sparkles className="w-4 h-4 text-green-bright shrink-0" />
                  <span>{enh.title}</span>
                </div>
                <p className="text-xs text-subtle leading-relaxed">{enh.detail}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Current vs Planned */}
        <section id="status" className="space-y-4 scroll-mt-20">
          <div className="flex items-center gap-2 text-xs font-mono text-muted uppercase tracking-wider">
            <Layers className="w-4 h-4 text-green-bright" />
            <span>Module Matrix</span>
          </div>
          <h2 className="text-xl font-semibold text-text tracking-tight">
            Implementation status
          </h2>
          <div className="rounded-lg border border-line bg-surface overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-raised">
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider">
                    Component
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-5 py-3 font-mono text-[11px] text-muted uppercase tracking-wider hidden sm:table-cell">
                    Notes
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                <tr>
                  <td className="px-5 py-3 text-text">GitHub OAuth &amp; Public Fetch</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    GitHub REST API tree &amp; file fetching + OAuth session support
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">Tree-sitter Multi-Language AST</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    4 AST grammars (Python, JS, TS, TSX) across 11 extensions + 17 recognized file formats
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">Neo4j Knowledge Graph Storage</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    8 node labels &amp; 5 relationship types (CONTAINS, DEFINES, IMPORTS, HAS_CHUNK, CALLS)
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">Graph Construction &amp; Visualization</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    React Flow + Dagre layout with architectural swimlanes
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">Impact Analysis &amp; Connections</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    1–3 hop blast-radius traversal, risk scoring, test-coverage &amp; shortest-path views
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">AI Assistant (Demo / Grounded Citations)</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    Interactive panel with EvidenceCard file/line citations
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">Qdrant Vector Search</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    Qdrant Cloud collection (devgraph_chunks) with dense vector search
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">BM25 Keyword Search</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    Okapi BM25 with code-aware tokenization &amp; Reciprocal Rank Fusion
                  </td>
                </tr>
                <tr>
                  <td className="px-5 py-3 text-text">Grounded AI Q&amp;A</td>
                  <td className="px-5 py-3">
                    <Badge variant="green">Live</Badge>
                  </td>
                  <td className="px-5 py-3 text-subtle text-xs hidden sm:table-cell">
                    Hybrid Graph RAG (Qdrant + BM25 + Neo4j) with Gemini &amp; line citations
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Next Steps */}
        <section className="rounded-xl border border-line-strong bg-surface p-8 space-y-4">
          <h2 className="text-lg font-semibold text-text">Related documentation</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Link
              to="/docs/getting-started"
              className="flex items-center justify-between px-4 py-3 rounded-lg border border-line bg-raised hover:border-line-strong transition-colors group"
            >
              <span className="text-sm text-text">Getting started</span>
              <ExternalLink className="w-3.5 h-3.5 text-muted group-hover:text-green-bright transition-colors" />
            </Link>
            <Link
              to="/docs/specifications"
              className="flex items-center justify-between px-4 py-3 rounded-lg border border-line bg-raised hover:border-line-strong transition-colors group"
            >
              <span className="text-sm text-text">Review specifications</span>
              <ExternalLink className="w-3.5 h-3.5 text-muted group-hover:text-green-bright transition-colors" />
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
};

export default ArchitecturePage;
