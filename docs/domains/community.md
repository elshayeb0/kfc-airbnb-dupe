# Community and reporting

## Responsibility and owner

Community owns posts, comments, likes and reports; target owners apply resource-specific moderation. Accountability: **Hana Ahmed**; the canonical full [owner table](../ARCHITECTURE.md#final-responsibility-map) defines coordinated contributions and merge authority.

## Requirement references

Mandatory owning-family records: BLG-01, BLG-02, BLG-03, BLG-04, BLG-05, BLG-06, BLG-07, BLG-08, BLG-09, BLG-10, BLG-12. Read exact source wording and dependency IDs in [requirements.json](../requirements/requirements.json); the original workbook is authoritative. Related cross-domain references: GEN-05, GEN-08, GEN-09, GEN-10, ACC-10, ACC-11, ACC-12, ACC-16. DMs, follows, personalized recommendations and blog-itinerary attachment are outside mandatory backend scope.

Bonus owning-family records are separate from mandatory scope: BLG-13.

## Implementation status

- **Implemented:** Private domain persistence and local constraints exist; complete feature workflows remain unimplemented.
- **Approved:** Only conventions explicitly recorded in [DECISIONS.md](../DECISIONS.md) and the approved foundation scope. This does not approve every proposed business operation below.
- **Proposed:** Remaining operation contracts, workflow guards and unimplemented persistence detail below; task-specific approval is still required.
- **Blocked or unresolved:** C-05; see the [contract-review register](../DECISIONS.md#contract-review-register). A gate blocks affected behavior, not unrelated work in this domain.

## Business rules and persistence design

The retained design notes preserve business invariants and unimplemented schema proposals. For implemented field types, validation and indexes, the linked source code is authoritative; update it when behavior changes. DTOs/Swagger own the implemented HTTP field contract. These notes are not evidence that a workflow has been implemented. Shared representations/transaction rules live in [architecture](../ARCHITECTURE.md#persistence-conventions).

### Post

- `_id`, `authorId`: Post and immutable author.
- `title`, `body`: Required full-post content; a future feed does not remove full post pages.
- `publicationStatus`: Author-controlled publication. Allowed values: Draft / Published.
- `moderationState`: Independent administrative visibility. Allowed values: Visible / Hidden.
- `publishedAt`: Publication timing.
- `tags`: Unique searchable values, max 30 characters each.
- `imageAssetIds`: Target-owned image associations.
- `revision`: Coordinates parent/interactions/visibility mutations where required.

The body is content, never executable HTML. Define the chosen text/Markdown representation and safe rendering in the content/API contract. Do not silently strip legitimate content with an undocumented rich-text format. Inputs and future rendering must prevent script/unsafe-link injection.

### Comment

- `_id`, `postId`, `authorId`: Comment, published parent, author.
- `body`: Trim/validate deliberately.
- `moderationState`: Hidden author/admin exception. Allowed values: Visible / Hidden.

Comments are chronological. Only their authors edit/delete them; admin moderation uses its own authorized operation. Creating a comment on a deleted/draft/inaccessible post must fail consistently, including a concurrent parent change.

### Like

- `_id`, `postId`, `userId`: One user's interaction with an accessible published post.
- `createdAt`: Immutable interaction evidence.

Unique `(postId, userId)` enforces one like. Repeated requests cannot increase counts twice. Do not keep an unbounded user-ID array inside Post. Removal is scoped to the current user.

### Report

- `_id`, `reporterId`: Report and authenticated reporter.
- `targetKind`: Closed set of supported targets. Allowed values: Post / Comment / Review / Itinerary.
- `targetId`: Valid, reportable target checked through its owning module.
- `reason`: Reporter-provided reason.
- `status`: Report workflow, separate from target visibility. Allowed values: Open / Resolved.
- `resolution`: Chosen administrative outcome. Allowed values: Dismissed / Hidden / Deleted or null.
- `resolvedBy`, `resolvedAt`: Administrative evidence.

Unique `(reporterId, targetKind, targetId)` supplies the once-per-item rule. Do not build a collection name from user input. The report module owns report records; the target's module owns hide/delete/access operations. Resolving a report and recording required audit/delivery work must be recoverable and idempotent.

### Counts, ranking, and visibility

Mandatory keyword search matches title, tags, or author name, sorts by likes + comments descending, then newest first. Read the author through a safe batch contract rather than importing account models or creating one account query per result.

Start with counts computed from canonical interactions. If counters/interaction score are materialized to meet measured query needs, update/rebuild them under Community's mutation boundary, with tests for duplicates, deletes and moderation. Never treat a cache as the only evidence of an interaction.

Proposed visibility convention: public comment counts and interaction score use publicly visible comments, while an author/admin may separately read hidden content. Do not leak hidden comment text through excerpts or a cached feed. Derive excerpts from safely rendered content; they are not an independently editable field. Apply visibility and current author-status rules before sorting/pagination, not after fetching a page.

Resolve author-name matching through Accounts' typed batch/search operations, then compose Community's title/tag/author-ID condition. Do not copy names as permanent search truth or let Community query the private users model. The contract task must specify one coherent filter/pagination plan; batch fetching authors only after the final page would not correctly implement author-name search or deactivated-author exclusion.

Published public content must also satisfy moderation and current author-status rules. Drafts remain private; hidden content is visible only to its author/admin. Deactivated authors' posts/public itineraries are hidden, while suspended authors' content remains unless moderated. Public author views must apply the same conditions.

The planned milestone-two public feed uses these APIs with page size ten and full details. It is not a commitment to a follower graph, messaging store, real-time channel, or personalized ranking.

### Index proposal and checks

- Unique Like `(postId, userId)`; Comment `(postId, moderationState, createdAt, _id)` for public chronological reads.
- Post `(authorId, updatedAt descending, _id descending)` for owner lists and `(publicationStatus, moderationState, publishedAt descending, _id descending)` for public list candidates.
- Tag/search indexes follow the chosen query plan, including author-name matching and interaction sorting; a single index does not solve every query.
- Unique Report `(reporterId, targetKind, targetId)` and status/created-at index for admin queue.

Verify duplicate-like races, inaccessible parents, foreign-owner mutations, draft/hidden/deactivated visibility in every read path, tag/image limits under concurrent attachment, ranking ties, chronological comments, report uniqueness/resolution, and safe author output.

## Public operations and dependencies

- Distinct create/edit/publish/delete post operations, with explicit ownership and state rules.
- Distinct add/edit/delete comment and add/remove like operations; no client-supplied author IDs.
- `readPublicAuthorSummary` composes safe Accounts, Community and Itineraries read contracts.
- `createContentReport` validates one typed target through its owner; admin resolution invokes the matching owner moderation operation.

No domain may import a foreign Mongoose model. Compose narrow typed operations/read DTOs and keep unresolved cross-module behavior visible in the assigned issue.

## Implementation and verification references

Private `Post`, `Comment`, `Like`, and `Report` schemas are registered with explicit collections and their declared source indexes. Local validation supplies publication/moderation/report enums, non-empty content, comment limits, five unique lowercase trimmed tags of at most 30 characters, and five-image bounds. Real unique indexes back one like per user/post and one report per reporter/typed target.

No content routes, ownership checks, public visibility filtering, safe rendering, parent/author-status checks, rankings or report-resolution operations are implemented. Explicit setup generates MongoDB type/required/enum and string/numeric metadata bounds, including comment length. Custom tag/image-array constraints currently remain Mongoose/owning-operation checks; server validation does not complete concurrent mutation behavior. Future content APIs must define and safely render their text representation.

- [Owning source](../../apps/api/src/modules/community/)
- [Existing persistence.test.mjs](../../apps/api/test/persistence.test.mjs)
- [Existing collection-validator.test.mjs](../../apps/api/test/collection-validator.test.mjs)

Future acceptance scenarios above remain requirements for their implementation issues. The existence of an index/model or a proposed API name does not prove transaction safety or endpoint coverage.
