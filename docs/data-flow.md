# Data flow

Diagrams of the key paths. Component overview and trust boundaries: [architecture.md](architecture.md).

## 1. Tool execution path (the only way data changes)

```mermaid
flowchart TD
  A["Model emits tool call<br/>(e.g. create_meeting)"] --> B["AI SDK tool.execute<br/>frontend/src/lib/ai/tools/index.ts"]
  B --> C["POST /action-plans/stage<br/>Bearer = user's session token"]
  C --> D{"Strict schema<br/>(extra fields forbidden)"}
  D -- invalid --> E["ok:false VALIDATION error<br/>returned to the model as data"]
  D -- valid --> F["validate_step: attendees owned by user,<br/>policy rules (active version), preferences,<br/>conflicts (stored + same-plan), past times"]
  F -- violation --> E2["ok:false POLICY_VIOLATION / CALENDAR_CONFLICT<br/>+ suggested free slots"]
  F -- ok --> G["action_steps row: PROPOSED<br/>args + resolved preview"]
  G --> H["End of turn: POST /action-plans/finalize"]
  H -- "calendar change" --> I["PENDING_APPROVAL<br/>(version, payload_hash)"]
  H -- "no calendar change" --> J["auto-approved → execute"]
  I -- "user clicks Approve (exact version + hash)" --> J
  J --> K["Per step: savepoint + idempotency record<br/>+ unique idempotency_key on created row"]
  K -- success --> L["SUCCEEDED (+ tool_executions log)"]
  K -- failure --> M["FAILED → dependents BLOCKED<br/>plan PARTIALLY_FAILED"]
  M -- "Retry (only failed/blocked)" --> K
```

## 2. Chat turn context assembly

```mermaid
flowchart LR
  S1["recent 12 messages<br/>(compact: text + tool summary)"] --> P
  S2["open plans: id, version,<br/>status, steps, results"] --> P
  S3["preferences relevant to<br/>the message categories"] --> P
  S4["attached card extractions<br/>(untrusted wrapper)"] --> P
  S5["business clock + 14-day date table"] --> P
  P["buildInstructions()"] --> M["streamText(model, instructions, messages, tools,<br/>stopWhen: 10 steps, maxRetries: 2)"]
```

## 3. Business card

```mermaid
flowchart LR
  U["Upload PNG/JPEG/WebP ≤ 5 MB"] --> V["/api/vision/card<br/>magic bytes must match MIME"]
  V --> W["generateText + Output.object(CardSchema)<br/>all fields nullable; prompt forbids guessing"]
  W --> X["POST /card-extractions<br/>re-validate (email/phone/url), placeholders → null,<br/>duplicates by email/name, image hash only"]
  X --> Y["Review UI: correct fields"]
  Y --> Z1["Save contact now"]
  Y --> Z2["Use in chat → extractionIds<br/>model stages create_contact / draft / reminder"]
```

## 4. Knowledge base

```mermaid
flowchart LR
  D1["Seed policies / .txt-.md upload"] --> D2["parse header (Title, Version, Status,<br/>Effective date); uploads cannot set Owner"]
  D2 --> D3["chunk ≈600 chars; extract policy rules<br/>(active version only is enforced)"]
  D3 --> D4["npm run kb:index / 'Index' button<br/>embedMany in the configured space"]
  D4 --> D5[("document_chunks<br/>vector + (provider, model, dims)")]
  Q["search_knowledge_base(query)"] --> Q1["embed query (same space)"] --> Q2["SQL: owner = user AND space = active<br/>AND status ≠ superseded (default)<br/>ORDER BY cosine distance"] --> D5
  Q2 --> Q3["results + citation + untrusted flag"]
