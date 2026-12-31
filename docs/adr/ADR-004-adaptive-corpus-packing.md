# ADR-004: Adaptive Soft-Ceiling Corpus Packing (`32 / 40 / 45 KB`)

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md)

---

## Context

In Stage 2, the auditing agent (Antigravity or Claude Code) must read the full text of the audited Markdown corpus (`~20–50` files, `~100–250 KB` total) and emit accurate `line_start` / `line_end` citations. Two naive file-delivery strategies both fail in practice:

1. **Reading files individually via `Read`:** Executing 45 separate file-read tool calls inflates agent turn count, multiplies cached/fresh context overhead, and makes cross-file comparison slower.
2. **Concatenating everything into one large file:** Agent file-reading tools frequently truncate or degrade around `~45 KB` per read, forcing error-prone manual offset pagination.
3. **Rigid hard-splitting at `32 KB`:** Splitting files aggressively at `32 KB` artificially breaks legitimate `35–42 KB` architecture or specification documents into fragments when they could safely be delivered intact in a single read.

---

## Decision

Stage 1 (`corpus_packer.ts`) packs all collected files into numbered chunk files (`corpus-01.txt`, `corpus-02.txt`, ...) inside the out-of-tree output directory using a **three-tier adaptive soft ceiling** and **affinity sorting**:

1. **Three-Tier Size Policy (Configurable in `.cog-audit.json`, with safe defaults):**
   - **`target_bytes = 32,768` (`32 KB`):** Soft target when aggregating multiple small/medium files into a chunk.
   - **`grace_bytes = 40,960` (`40 KB`):** Elastic grace band. If the current chunk shares affinity (same `context_group` or parent directory) with the next file and adding it keeps total size `<= 40 KB`, include it together rather than opening a new chunk.
   - **`hard_split_bytes = 46,080` (`45 KB`):** Emergency split ceiling.
     - Any single file sized between `32 KB` and `45 KB` receives its own **dedicated intact chunk** (zero fragmentation).
     - Only a single file strictly exceeding `45 KB` is split across parts (`part 1/N`). Splits MUST occur at the nearest preceding Markdown heading (`#` or `##`) before the `45 KB` ceiling—never mid-paragraph—falling back to a blank line only if no heading exists in range.
2. **Affinity Ordering Before Packing:** Files are sorted deterministically prior to packing:
   - Priority 1: `anchors` (root constitution and macro architecture docs first).
   - Priority 2: `context_groups` (all `co_loaded` members grouped contiguously so tightly coupled rules appear inside the same chunk whenever they fit).
   - Priority 3: Parent directory path (lexicographical), then filename (lexicographical).
3. **Original Source Line Preservation:** Every file block inside a chunk starts with a machine-readable delimiter and prefixes every line with its **original 1-based line number** in the source file (never a cumulative chunk line number):
   ```text
   === FILE: core/personas/orchestrator.md (node_id: persona:orchestrator, lines: 1-142, read_only: false) ===
   0001 | # Orchestrator
   0002 | ...
   ```
4. **Chunk Index in `skeleton.json`:** `skeleton.json` embeds a `chunks[]` manifest mapping each `corpus-NN.txt` to its byte size, included `node_ids`, file paths, and line ranges (`part` info if split), enabling Stage 2 to ingest the entire corpus in `~4–6` predictable reads.

---

## Alternatives Considered

- **Direct per-file reading by the LLM:** Rejected due to high tool-call volume (40+ calls) and increased turn latency.
- **Single monolithic `corpus.txt`:** Rejected due to `~45 KB` agent read-tool truncation hazards.
- **Fixed `32 KB` hard ceiling:** Rejected because it unnecessarily fragments intact `35–44 KB` files and splits tightly coupled `co_loaded` files prematurely.

---

## Consequences

### Positive
- Reduces Stage 2 ingestion from ~45 reads to ~5–6 safe, non-truncated reads.
- Preserves files up to `45 KB` completely intact while keeping tightly coupled `co_loaded` files adjacent in context.
- Explicit per-line prefixes (`0042 | `) dramatically reduce line-number citation errors during Stage 2 and improve first-pass Stage 3 grounding accuracy.

### Trade-offs & Mitigations
- **Line prefixes add minor byte overhead (~7 bytes per line):** Accounted for directly in `corpus_packer.ts` byte calculations so final on-disk chunk sizes never exceed `hard_split_bytes` (45 KB).
- **Split files (`> 45 KB`) span two chunks:** Clearly labeled with `(part 1/2, lines 1-580)` and `(part 2/2, lines 581-1120)` so original line numbers remain unambiguous across chunks.
