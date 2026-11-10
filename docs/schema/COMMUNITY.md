# Community and reporting fields

**Status:** Proposed. Read [conventions](CONVENTIONS.md). Requirements: BLG-01..12 mandatory, GEN-05/08/09/10, ACC-10/11/12/16. DMs, follows, personalized recommendations and blog-itinerary attachment are outside this backend scope.

## Implemented persistence coverage

Private `Post`, `Comment`, `Like`, and `Report` schemas are registered with explicit collections and the listed indexes. Local validation supplies publication/moderation/report enums, non-empty content, comment limits, five unique lowercase trimmed tags of at most 30 characters, and five-image bounds. Real unique indexes back one like per user/post and one report per reporter/typed target.

No content routes, ownership checks, public visibility filtering, safe rendering, parent/author-status checks, rankings or report-resolution operations are implemented. Explicit setup generates MongoDB type/required/enum and string/numeric metadata bounds, including comment length. Custom tag/image-array constraints currently remain Mongoose/owning-operation checks; server validation does not complete concurrent mutation behavior. Future content APIs must define and safely render their text representation.


## Post

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `authorId` | ObjectId | Post and immutable author |
| `title`, `body` | non-empty strings | Required full-post content; a future feed does not remove full post pages |
| `publicationStatus` | Draft / Published | Author-controlled publication |
| `moderationState` | Visible / Hidden | Independent administrative visibility |
| `publishedAt` | Instant or null | Publication timing |
| `tags` | normalized string[0..5] | Unique searchable values, max 30 characters each |
| `imageAssetIds` | ObjectId[0..5] | Target-owned image associations |
| `revision` | non-negative integer | Coordinates parent/interactions/visibility mutations where required |

The body is content, never executable HTML. Define the chosen text/Markdown representation and safe rendering in the content/API contract. Do not silently strip legitimate content with an undocumented rich-text format. Inputs and future rendering must prevent script/unsafe-link injection.

## Comment

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `postId`, `authorId` | ObjectId | Comment, published parent, author |
| `body` | non-empty string, max 500 | Trim/validate deliberately |
| `moderationState` | Visible / Hidden | Hidden author/admin exception |

Comments are chronological. Only their authors edit/delete them; admin moderation uses its own authorized operation. Creating a comment on a deleted/draft/inaccessible post must fail consistently, including a concurrent parent change.

## Like

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `postId`, `userId` | ObjectId | One user's interaction with an accessible published post |
| `createdAt` | Instant | Immutable interaction evidence |

Unique `(postId, userId)` enforces one like. Repeated requests cannot increase counts twice. Do not keep an unbounded user-ID array inside Post. Removal is scoped to the current user.

## Report

| Field | Type | Meaning / invariant |
| --- | --- | --- |
| `_id`, `reporterId` | ObjectId | Report and authenticated reporter |
| `targetKind` | Post / Comment / Review / Itinerary | Closed set of supported targets |
| `targetId` | ObjectId | Valid, reportable target checked through its owning module |
| `reason` | non-empty string | Reporter-provided reason |
| `status` | Open / Resolved | Report workflow, separate from target visibility |
| `resolution` | Dismissed / Hidden / Deleted or null | Chosen administrative outcome |
| `resolvedBy`, `resolvedAt` | ObjectId / Instant or null | Administrative evidence |

Unique `(reporterId, targetKind, targetId)` supplies the once-per-item rule. Do not build a collection name from user input. The report module owns report records; the target's module owns hide/delete/access operations. Resolving a report and recording required audit/delivery work must be recoverable and idempotent.

## Counts, ranking, and visibility

Mandatory keyword search matches title, tags, or author name, sorts by likes + comments descending, then newest first. Read the author through a safe batch contract rather than importing account models or creating one account query per result.

Start with counts computed from canonical interactions. If counters/interaction score are materialized to meet measured query needs, update/rebuild them under Community's mutation boundary, with tests for duplicates, deletes and moderation. Never treat a cache as the only evidence of an interaction.

Proposed visibility convention: public comment counts and interaction score use publicly visible comments, while an author/admin may separately read hidden content. Do not leak hidden comment text through excerpts or a cached feed. Derive excerpts from safely rendered content; they are not an independently editable field. Apply visibility and current author-status rules before sorting/pagination, not after fetching a page.

Resolve author-name matching through Accounts' typed batch/search operations, then compose Community's title/tag/author-ID condition. Do not copy names as permanent search truth or let Community query the private users model. The contract task must specify one coherent filter/pagination plan; batch fetching authors only after the final page would not correctly implement author-name search or deactivated-author exclusion.

Published public content must also satisfy moderation and current author-status rules. Drafts remain private; hidden content is visible only to its author/admin. Deactivated authors' posts/public itineraries are hidden, while suspended authors' content remains unless moderated. Public author views must apply the same conditions.

The planned milestone-two public feed uses these APIs with page size ten and full details. It is not a commitment to a follower graph, messaging store, real-time channel, or personalized ranking.

## Public operation proposal

- Distinct create/edit/publish/delete post operations, with explicit ownership and state rules.
- Distinct add/edit/delete comment and add/remove like operations; no client-supplied author IDs.
- `readPublicAuthorSummary` composes safe Accounts, Community and Itineraries read contracts.
- `createContentReport` validates one typed target through its owner; admin resolution invokes the matching owner moderation operation.

## Index proposal and checks

- Unique Like `(postId, userId)`; Comment `(postId, moderationState, createdAt, _id)` for public chronological reads.
- Post `(authorId, updatedAt descending, _id descending)` for owner lists and `(publicationStatus, moderationState, publishedAt descending, _id descending)` for public list candidates.
- Tag/search indexes follow the chosen query plan, including author-name matching and interaction sorting; a single index does not solve every query.
- Unique Report `(reporterId, targetKind, targetId)` and status/created-at index for admin queue.

Verify duplicate-like races, inaccessible parents, foreign-owner mutations, draft/hidden/deactivated visibility in every read path, tag/image limits under concurrent attachment, ranking ties, chronological comments, report uniqueness/resolution, and safe author output.
