//! BibleLM retrieval pipeline utilities:
//! - Reciprocal Rank Fusion (RRF) for lexical and semantic rank combination
//! - Linear-time citation scrubber ensuring strict scriptural fidelity

use biblelm_types::normalize_book;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::OnceLock;

// ---------------------------------------------------------------------------
// Reciprocal Rank Fusion (RRF)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RrfHit {
    #[serde(rename = "verseId")]
    pub verse_id: String,
    pub score: f64,
}

/// Fuses lexical and semantic search results using Reciprocal Rank Fusion.
///
/// Formula matches `lib/retrieval/search.ts:fuseWithRrf`:
/// `lexical_rank` is 1-indexed.
/// `semantic_rank` is 1-indexed (or 0 contribution if not present).
/// `score = (1 / (rrf_k + lexical_rank)) + (semantic_rank ? 1 / (rrf_k + semantic_rank) : 0)`.
pub fn fuse_lexical_semantic_rrf(
    lexical: &[String],
    semantic: &[String],
    rrf_k: f64,
) -> Vec<RrfHit> {
    let mut lexical_rank_map = std::collections::HashMap::with_capacity(lexical.len());
    for (i, id) in lexical.iter().enumerate() {
        lexical_rank_map.entry(id.trim().to_uppercase()).or_insert((i + 1) as f64);
    }

    let mut semantic_rank_map = std::collections::HashMap::with_capacity(semantic.len());
    for (i, id) in semantic.iter().enumerate() {
        semantic_rank_map.entry(id.trim().to_uppercase()).or_insert((i + 1) as f64);
    }

    let mut all_ids: Vec<String> = Vec::with_capacity(lexical_rank_map.len() + semantic_rank_map.len());
    let mut seen = HashSet::with_capacity(lexical_rank_map.len() + semantic_rank_map.len());
    for id in lexical.iter().chain(semantic.iter()) {
        let key = id.trim().to_uppercase();
        if seen.insert(key.clone()) {
            all_ids.push(key);
        }
    }

    let mut fused: Vec<RrfHit> = all_ids
        .into_iter()
        .map(|key| {
            let lex_contrib = lexical_rank_map
                .get(&key)
                .map_or(0.0, |&rank| 1.0 / (rrf_k + rank));
            let sem_contrib = semantic_rank_map
                .get(&key)
                .map_or(0.0, |&rank| 1.0 / (rrf_k + rank));
            RrfHit {
                verse_id: key,
                score: lex_contrib + sem_contrib,
            }
        })
        .collect();

    fused.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.verse_id.cmp(&b.verse_id)));
    fused
}

/// Multi-list Reciprocal Rank Fusion for combining arbitrary N result sets.
///
/// Matches `lib/retrieval/pipeline.ts`:
/// For each list, rank is 0-indexed; `rrf_inc = 1.0 / (rrf_k + rank + 1)`.
pub fn fuse_multi_rrf(lists: &[&[String]], rrf_k: f64) -> Vec<RrfHit> {
    let mut score_map = std::collections::HashMap::new();
    let mut order = Vec::new();

    for list in lists {
        for (rank, item) in list.iter().enumerate() {
            let key = item.trim().to_uppercase();
            let rrf_inc = 1.0 / (rrf_k + (rank + 1) as f64);
            let entry = score_map.entry(key.clone()).or_insert_with(|| {
                order.push(key.clone());
                0.0
            });
            *entry += rrf_inc;
        }
    }

    let mut results: Vec<RrfHit> = order
        .into_iter()
        .map(|id| {
            let score = score_map[&id];
            RrfHit {
                verse_id: id,
                score,
            }
        })
        .collect();

    results.sort_by(|a, b| b.score.total_cmp(&a.score));
    results
}

// ---------------------------------------------------------------------------
// Linear-Time Citation Scrubber
// ---------------------------------------------------------------------------

fn citation_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        let mut names_and_codes: Vec<&str> = biblelm_types::BookCode::all()
            .into_iter()
            .flat_map(|b| [b.name(), b.code()])
            .collect();
        names_and_codes.push("Song of Solomon");
        names_and_codes.push("Psalm");
        names_and_codes.sort_by(|a, b| b.len().cmp(&a.len()));
        names_and_codes.dedup();
        let book_alts: Vec<String> = names_and_codes
            .into_iter()
            .map(|name| regex::escape(name).replace("\\ ", "\\s+"))
            .collect();
        let pattern = format!(
            r"(?i)\b(?:{})\s+\d+:\d+(?:[-–]\d+)?\b",
            book_alts.join("|")
        );
        Regex::new(&pattern).expect("valid citation regex")
    })
}

pub fn normalize_citation_token(citation: &str) -> String {
    let trimmed = citation.trim();
    let stripped = trimmed.trim_end_matches(['(', ')', '[', ']', ',', '.', ';', ':', '!', '?']);
    // Collapse multiple whitespace
    let mut res = String::new();
    let mut prev_space = false;
    for c in stripped.chars() {
        if c.is_whitespace() {
            if !prev_space {
                res.push(' ');
                prev_space = true;
            }
        } else {
            res.push(c);
            prev_space = false;
        }
    }
    res
}

pub fn expand_citation_reference(reference: &str) -> String {
    let trimmed = reference.trim();
    if let Some((book_raw, rest)) = trimmed.rsplit_once(char::is_whitespace) {
        if let Some(book) = normalize_book(book_raw.trim()) {
            return format!("{} {}", book.name(), rest.trim());
        }
    }
    trimmed.to_string()
}

pub fn build_citation_whitelist_set(allowed_references: &[&str]) -> HashSet<String> {
    let mut whitelist = HashSet::new();
    for &ref_str in allowed_references {
        let norm = normalize_citation_token(ref_str);
        if !norm.is_empty() {
            whitelist.insert(norm.to_lowercase());
            let expanded = expand_citation_reference(&norm);
            whitelist.insert(expanded.to_lowercase());
        }
    }
    whitelist
}

pub fn extract_citations(content: &str) -> Vec<String> {
    citation_regex()
        .find_iter(content)
        .map(|m| normalize_citation_token(m.as_str()))
        .collect()
}

fn is_allowed_citation(citation: &str, whitelist: &HashSet<String>) -> bool {
    let norm = normalize_citation_token(citation);
    if norm.is_empty() {
        return true;
    }
    let lower = norm.to_lowercase();
    if whitelist.contains(&lower) {
        return true;
    }
    let expanded = expand_citation_reference(&norm).to_lowercase();
    whitelist.contains(&expanded)
}

fn strip_bracketed_citation_segments(
    content: &str,
    citation: &str,
    opening: char,
    closing: char,
    whitelist: &HashSet<String>,
) -> String {
    if citation.is_empty() {
        return content.to_string();
    }

    let mut result = content.to_string();
    let mut search_start = 0;

    while search_start < result.len() {
        let citation_index = match result[search_start..].find(citation) {
            Some(idx) => search_start + idx,
            None => break,
        };

        let opening_index = result[..citation_index].rfind(opening);
        if let Some(open_idx) = opening_index {
            if let Some(first_close) = result[open_idx..].find(closing) {
                let first_close_idx = open_idx + first_close;
                if first_close_idx < citation_index {
                    search_start = citation_index + citation.len();
                    continue;
                }
            }
        }

        let closing_index = result[citation_index + citation.len()..]
            .find(closing)
            .map(|idx| citation_index + citation.len() + idx);

        if let (Some(open_idx), Some(close_idx)) = (opening_index, closing_index) {
            let segment = &result[open_idx + 1..close_idx];
            let has_valid_citation = !whitelist.is_empty()
                && extract_citations(segment)
                    .into_iter()
                    .any(|c| is_allowed_citation(&c, whitelist));
            if segment.contains(citation) && !has_valid_citation {
                result.replace_range(open_idx..close_idx + closing.len_utf8(), "");
                search_start = open_idx;
                continue;
            }
        }
        search_start = citation_index + citation.len();
    }

    result
}

fn remove_citation_with_boundaries(content: &str, citation: &str) -> String {
    if citation.is_empty() {
        return content.to_string();
    }
    let mut out = String::with_capacity(content.len());
    let mut rest = content;
    while let Some(idx) = rest.find(citation) {
        let before_ok = idx == 0
            || !rest[..idx]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric());
        let after_idx = idx + citation.len();
        let after_ok = after_idx == rest.len()
            || !rest[after_idx..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_digit() || c == ':');
        if before_ok && after_ok {
            out.push_str(&rest[..idx]);
            rest = &rest[after_idx..];
        } else {
            out.push_str(&rest[..after_idx]);
            rest = &rest[after_idx..];
        }
    }
    out.push_str(rest);
    out
}

fn cleanup_post_scrub(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut prev_space = false;
    let mut consecutive_newlines = 0;

    for c in value.chars() {
        if c == '\n' {
            consecutive_newlines += 1;
            prev_space = false;
            if consecutive_newlines <= 2 {
                out.push('\n');
            }
        } else if c == ' ' || c == '\t' {
            consecutive_newlines = 0;
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            consecutive_newlines = 0;
            prev_space = false;
            if matches!(c, ',' | '.' | ';' | ':' | '!' | '?') && out.ends_with(' ') {
                out.pop();
            }
            out.push(c);
        }
    }

    out.trim().to_string()
}

fn strip_empty_citation_delimiters(content: &str) -> String {
    let mut result = content.to_string();
    let mut changed = true;
    while changed {
        changed = false;
        for pair in ["()", "[]"] {
            if result.contains(pair) {
                result = result.replace(pair, "");
                changed = true;
            }
        }
    }
    result
}

/// Returns the invalid citations that `scrub_invalid_citations` would remove,
/// deduplicated and sorted. Used by hosts to emit whitelist-enforcement
/// telemetry without reimplementing extraction.
pub fn find_invalid_citations(content: &str, allowed_references: &[&str]) -> Vec<String> {
    let whitelist = build_citation_whitelist_set(allowed_references);
    let citations = extract_citations(content);
    if citations.is_empty() {
        return Vec::new();
    }
    if whitelist.is_empty() {
        let mut all = citations;
        all.sort();
        all.dedup();
        return all;
    }
    let mut invalid: Vec<String> = citations
        .into_iter()
        .filter(|c| !is_allowed_citation(c, &whitelist))
        .collect();
    invalid.sort();
    invalid.dedup();
    invalid
}
/// Removes any biblical citations from `content` that are not present in `allowed_references`.
///
/// Preserves valid citations (both abbreviated e.g. `JHN 3:16` and expanded e.g. `John 3:16`),
/// strips empty brackets and delimiters, and normalizes resulting whitespace.
pub fn scrub_invalid_citations(content: &str, allowed_references: &[&str]) -> String {
    let whitelist = build_citation_whitelist_set(allowed_references);
    let citations = extract_citations(content);
    if citations.is_empty() {
        return content.to_string();
    }

    let mut invalid_citations: Vec<String> = if whitelist.is_empty() {
        citations
    } else {
        citations
            .into_iter()
            .filter(|c| !is_allowed_citation(c, &whitelist))
            .collect()
    };

    // Deduplicate
    invalid_citations.sort();
    invalid_citations.dedup();

    if invalid_citations.is_empty() {
        return content.to_string();
    }

    let mut sanitized = content.to_string();
    for citation in &invalid_citations {
        sanitized = strip_bracketed_citation_segments(&sanitized, citation, '(', ')', &whitelist);
        sanitized = strip_bracketed_citation_segments(&sanitized, citation, '[', ']', &whitelist);
        sanitized = remove_citation_with_boundaries(&sanitized, citation);
    }

    sanitized = strip_empty_citation_delimiters(&sanitized);
    cleanup_post_scrub(&sanitized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fuse_lexical_semantic_rrf() {
        let lexical = vec!["GEN 1:1".to_string(), "PSA 23:1".to_string(), "JHN 3:16".to_string()];
        let semantic = vec!["JHN 3:16".to_string(), "GEN 1:1".to_string()];

        let fused = fuse_lexical_semantic_rrf(&lexical, &semantic, 60.0);
        assert_eq!(fused.len(), 3);
        // JHN 3:16: lex rank 3 (1/63 = 0.01587), sem rank 1 (1/61 = 0.01639) => 0.03226
        // GEN 1:1:  lex rank 1 (1/61 = 0.01639), sem rank 2 (1/62 = 0.01612) => 0.03251
        // GEN 1:1 should be top
        assert_eq!(fused[0].verse_id, "GEN 1:1");
        assert_eq!(fused[1].verse_id, "JHN 3:16");
        assert_eq!(fused[2].verse_id, "PSA 23:1");
    }

    #[test]
    fn test_fuse_multi_rrf() {
        let list1 = ["GEN 1:1".to_string(), "ROM 8:28".to_string()];
        let list2 = ["ROM 8:28".to_string(), "GEN 1:1".to_string()];
        let fused = fuse_multi_rrf(&[&list1, &list2], 60.0);

        assert_eq!(fused.len(), 2);
        // Both have rank 0 in one list and rank 1 in the other, so scores are equal
        assert!((fused[0].score - fused[1].score).abs() < 1e-12);
    }

    // Mirroring tests/unit/scrubInvalidCitations.test.ts:

    #[test]
    fn keeps_valid_citation() {
        let input = "God loved the world [JHN 3:16].";
        assert_eq!(scrub_invalid_citations(input, &["JHN 3:16"]), input);
    }

    #[test]
    fn keeps_multiple_valid_citations() {
        let input = "See [JHN 3:16] and [ROM 8:28].";
        assert_eq!(scrub_invalid_citations(input, &["JHN 3:16", "ROM 8:28"]), input);
    }

    #[test]
    fn case_insensitive_match() {
        let input = "See [jhn 3:16].";
        assert_eq!(scrub_invalid_citations(input, &["JHN 3:16"]), input);
    }

    #[test]
    fn removes_invalid_citation() {
        let input = "Unsubstantiated claim [MAT 5:3].";
        let result = scrub_invalid_citations(input, &["JHN 3:16"]);
        assert!(!result.contains("[MAT 5:3]"));
        assert!(result.contains("Unsubstantiated claim"));
    }

    #[test]
    fn removes_multiple_phantom_citations() {
        let input = "See [JHN 3:16] and [ROM 8:28].";
        let result = scrub_invalid_citations(input, &[]);
        assert!(!result.contains("[JHN 3:16]"));
        assert!(!result.contains("[ROM 8:28]"));
    }

    #[test]
    fn removes_invalid_while_preserving_valid() {
        let input = "Valid [JHN 3:16] and phantom [MAT 5:3].";
        let result = scrub_invalid_citations(input, &["JHN 3:16"]);
        assert!(result.contains("[JHN 3:16]"));
        assert!(!result.contains("[MAT 5:3]"));
    }

    #[test]
    fn edge_cases() {
        assert_eq!(scrub_invalid_citations("No citations here at all.", &["JHN 3:16"]), "No citations here at all.");
        assert_eq!(scrub_invalid_citations("", &["JHN 3:16"]), "");
        assert_eq!(scrub_invalid_citations("Some text with (parens) and {braces}.", &[]), "Some text with (parens) and {braces}.");
    }

    #[test]
    fn find_invalid_lists_what_scrub_removes() {
        let input = "Valid [JHN 3:16] and phantom [MAT 5:3] and again [MAT 5:3].";
        let invalid = find_invalid_citations(input, &["JHN 3:16"]);
        assert_eq!(invalid, vec!["MAT 5:3".to_string()]);
        assert!(find_invalid_citations(input, &["JHN 3:16", "MAT 5:3"]).is_empty());
        assert!(find_invalid_citations("No citations.", &[]).is_empty());
    }

    #[test]
    fn boundary_and_mixed_bracket_scrubbing_is_safe() {
        let boundary = scrub_invalid_citations("Compare GEN 1:10 with GEN 1:1.", &["GEN 1:10"]);
        assert!(boundary.contains("GEN 1:10"));
        assert!(!boundary.contains("GEN 1:1."));

        let mixed = scrub_invalid_citations("(see John 3:16 and Romans 8:28)", &["JHN 3:16"]);
        assert!(mixed.contains("John 3:16"));
        assert!(!mixed.contains("Romans 8:28"));
        assert!(mixed.starts_with('(') && mixed.ends_with(')'));

        let song = scrub_invalid_citations("Song of Songs 1:1 is poetic.", &["SNG 1:1"]);
        assert!(song.contains("Song of Songs 1:1"));
    }

    #[test]
    fn rrf_union_preserves_semantic_only_candidates() {
        let lexical = vec!["GEN 1:1".to_string()];
        let semantic = vec!["JHN 3:16".to_string()];
        let fused = fuse_lexical_semantic_rrf(&lexical, &semantic, 60.0);
        let ids: Vec<&str> = fused.iter().map(|r| r.verse_id.as_str()).collect();
        assert!(ids.contains(&"GEN 1:1"));
        assert!(ids.contains(&"JHN 3:16"));
    }
}
