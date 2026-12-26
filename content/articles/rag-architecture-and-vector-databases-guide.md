---
title: "RAG Architecture Guide: Chunking, Embeddings, and Vector Search"
seoTitle: "RAG Architecture Guide: Chunking & Vector Search"
description: Design accurate Retrieval-Augmented Generation pipelines with effective document chunking, hybrid BM25 + vector search, reranking, and grounding evaluation.
author: BlogAI Editors
authorType: Organization
publishedAt: 2026-12-26
updatedAt: 2026-12-26
status: published
categories:
  - Artificial Intelligence
  - Programming and Technology
tags:
  - ai
  - large language models
  - generative ai
  - machine learning
  - python
---

**Retrieval-Augmented Generation (RAG)** connects a large language model to external, up-to-date, or private knowledge at query time—dramatically reducing hallucinations without retraining model weights. Yet naive "split PDF by 500 characters and dump into a vector store" pipelines frequently fail on exact identifiers, tables, and multi-hop questions.

This guide walks through the complete production RAG architecture: ingestion and chunking, dense vs. hybrid retrieval, cross-encoder reranking, prompt grounding, and retrieval evaluation.

## End-to-end RAG pipeline

A production RAG system splits into two distinct pipelines:

1. **Offline ingestion pipeline:** Parse source documents (HTML, Markdown, PDF, SQL rows) -> clean and normalize -> split into semantically coherent chunks with metadata -> compute embeddings and lexical index entries -> store in a search index.
2. **Online query pipeline:** Rewrite or expand the user query -> run hybrid search (vector similarity + keyword BM25) with metadata filters -> rerank top candidates -> assemble grounded context with citations -> generate response.

## Document chunking strategies

Chunking determines what information can actually be retrieved together. If a chunk splits a table header from its rows or cuts a function definition in half, even the best embedding model will miss it.

| Strategy | How it works | Best for | Watch out for |
| --- | --- | --- | --- |
| Fixed-size + overlap | Split every $N$ tokens with 10–15% overlap | Uniform prose | Cuts sentences, code blocks, and tables mid-thought |
| Structure-aware | Split on Markdown headings (`##`), HTML tags, or AST nodes | Docs, wikis, code | Very long sections still need a max-token cap |
| Parent-child (small-to-big) | Index small 200-token child chunks; return the parent 1,000-token section | Technical manuals | Slightly higher storage complexity |
| Semantic chunking | Split where embedding similarity between adjacent sentences drops | Unstructured transcripts | Extra embedding compute at ingestion time |

**Practical rule of thumb:** Start with structure-aware chunking targeting **300–600 tokens** per chunk, preserve section headings and document title inside every chunk's metadata/prefix, and attach structured metadata (`source_url`, `updated_at`, `category`, `access_scope`) for pre-filtering.

## Dense embeddings vs. hybrid search (BM25 + vectors)

Pure dense vector search captures semantic similarity ("car" matches "automobile"), but it struggles with **exact tokens**: error codes (`ERR_CONNECTION_REFUSED`), SKUs, function names, acronyms, and version numbers.

**Hybrid search** combines:
- **Dense vector search** (cosine or dot-product similarity over embeddings) for conceptual meaning.
- **Sparse / lexical search** (BM25 or SPLADE) for exact keyword and identifier matches.
- **Reciprocal Rank Fusion (RRF)** to merge both ranked lists cleanly without needing to calibrate incompatible score scales:

$$\text{RRF}(d) = \sum_{r \in R} \frac{1}{k + \text{rank}_r(d)}$$

where $k = 60$ is a standard smoothing constant and $R$ is the set of rankers (dense and BM25).

## Reranking: the highest-ROI accuracy upgrade

Bi-encoder embeddings compress an entire 500-token chunk into a single vector, losing fine-grained token-to-token interactions. A **two-stage retrieval** pipeline fixes this:

1. **Stage 1 (Fast recall):** Retrieve the top 40–100 candidate chunks using hybrid search.
2. **Stage 2 (High precision):** Score those 40–100 `(query, chunk)` pairs with a **cross-encoder reranker** (or late-interaction model), and pass only the top 5–8 chunks to the LLM.

Two-stage retrieval consistently improves Recall@5 and reduces prompt token usage because irrelevant chunks are filtered out before generation.

## Grounded generation and citation formatting

Once you have the top chunks, instruct the LLM to:
- Answer **only** using the provided context blocks, and explicitly say when the context does not contain the answer.
- Cite chunk IDs inline (e.g., `[doc-12]`) so your UI can render clickable source links and users can verify claims.

## Measuring RAG quality

Never guess whether a chunking or embedding change helped—measure retrieval and generation separately using the metrics covered in our [LLM Evaluation Metrics Guide](/articles/llm-evaluation-metrics):

- **Retrieval:** Recall@k, Mean Reciprocal Rank (MRR), and NDCG@k on a golden set of `(question, expected_doc_id)` pairs.
- **Generation:** Faithfulness (are all claims supported by retrieved chunks?) and Answer Relevance.

If your RAG pipeline feeds an autonomous assistant that decides when and what to search, pair these retrieval practices with the tool-use patterns in [AI Agents Architecture: Planning, Memory, and Tool Use Explained](/articles/ai-agents-architecture-and-tool-use).

## Frequently Asked Questions

### What is the ideal chunk size for RAG?
Most production text pipelines perform best with 300 to 600 tokens per chunk and 10% to 15% overlap, or with parent-child chunking where small 200-token chunks are indexed for search precision and their 1,000-token parent sections are passed to the LLM for full context.

### Why does pure vector search fail on product codes and error messages?
Dense embeddings compress text into continuous semantic vectors, which blur exact alphanumeric strings like `HTTP 502`, part numbers, or symbol names. Combining dense vectors with BM25 keyword search (hybrid search) solves this.

### Do I always need a dedicated vector database for RAG?
Not always. For datasets under a few hundred thousand chunks, PostgreSQL with `pgvector` and built-in full-text search (`tsvector`) gives you hybrid search, ACID metadata filtering, and backups in a single database you already operate.

### How do I reduce hallucinations in a RAG system?
Improve retrieval precision with hybrid search and a reranker first—most "hallucinations" happen because the right chunk was never retrieved. Then require inline source citations and instruct the model to abstain when evidence is missing.
