import { isContentPubliclyVisible } from './contracts';

/** BLG-01/08/09: pure plain-text, tag, keyword and excerpt rules for community posts; no database, no clock. */

export interface FieldProblem {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}
/** `tags` is only meaningful when `problems` is empty. */
export interface NormalizedTags {
  readonly tags: readonly string[];
  readonly problems: readonly FieldProblem[];
}
export interface NormalizedText {
  readonly value: string;
  readonly problem: FieldProblem | null;
}
export interface NormalizedKeyword {
  readonly keyword: string | null;
  readonly problem: FieldProblem | null;
}

export const MAX_TAGS: number = 5;
export const MAX_TAG_LENGTH: number = 30;
export const MAX_KEYWORD_LENGTH: number = 100;
export const EXCERPT_LENGTH: number = 200;
/** BLG-05: the workbook limit for one comment. */
export const MAX_COMMENT_LENGTH: number = 500;
/** GEN-09: proposed limit awaiting Ziad's confirmation; the contract only requires a non-empty reason. */
export const MAX_REPORT_REASON_LENGTH: number = 1000;

/** BLG-08: trim and lowercase, then reject empty, over-long, duplicate or surplus tags without silently merging. */
export function normalizeTags(rawTags: readonly string[]): NormalizedTags {
  const problems: FieldProblem[] = [];
  const seen: Set<string> = new Set<string>();
  const tags: string[] = [];
  if (rawTags.length > MAX_TAGS) {
    problems.push({ field: 'tags', code: 'maxSize', message: `A post can have at most ${MAX_TAGS} tags` });
  }
  for (const [index, rawTag] of rawTags.entries()) {
    const field: string = `tags.${index}`;
    const tag: string = rawTag.trim().toLowerCase();
    if (tag.length === 0) {
      problems.push({ field, code: 'empty', message: 'A tag must not be empty' });
      continue;
    }
    // Length counts UTF-16 units, exactly like the persistence schema, so a stored tag never fails its own validator.
    if (tag.length > MAX_TAG_LENGTH) {
      problems.push({ field, code: 'maxLength', message: `A tag must be at most ${MAX_TAG_LENGTH} characters` });
      continue;
    }
    if (seen.has(tag)) {
      problems.push({ field, code: 'duplicate', message: 'Tags must be unique after trimming and lowercasing' });
      continue;
    }
    seen.add(tag);
    tags.push(tag);
  }
  return { tags, problems };
}

/** BLG-01: titles and bodies are plain text, trimmed like the schema trims them, and blank values are rejected. */
export function normalizeRequiredText(field: string, raw: string): NormalizedText {
  const value: string = raw.trim();
  if (value.length === 0) {
    return { value, problem: { field, code: 'empty', message: `${field} must not be blank` } };
  }
  return { value, problem: null };
}

/** BLG-09: a missing or blank keyword means no keyword filter; an over-long keyword is a field error. */
export function normalizeKeyword(raw: string | undefined): NormalizedKeyword {
  if (raw === undefined) return { keyword: null, problem: null };
  const keyword: string = raw.trim();
  if (keyword.length === 0) return { keyword: null, problem: null };
  if (keyword.length > MAX_KEYWORD_LENGTH) {
    return { keyword: null, problem: { field: 'keyword', code: 'maxLength', message: `The keyword must be at most ${MAX_KEYWORD_LENGTH} characters` } };
  }
  return { keyword, problem: null };
}

export interface NormalizedTagFilter {
  readonly tag: string | null;
  readonly problem: FieldProblem | null;
}

/** BLG-02: a tag filter is compared exactly with stored tags, so it is normalized the same way; blank means no tag filter. */
export function normalizeTagFilter(raw: string | undefined): NormalizedTagFilter {
  if (raw === undefined) return { tag: null, problem: null };
  const tag: string = raw.trim().toLowerCase();
  if (tag.length === 0) return { tag: null, problem: null };
  if (tag.length > MAX_TAG_LENGTH) {
    return { tag: null, problem: { field: 'tag', code: 'maxLength', message: `A tag must be at most ${MAX_TAG_LENGTH} characters` } };
  }
  return { tag, problem: null };
}

/** BLG-09: make every regular-expression character an ordinary letter, so search is a literal substring match. */
export function escapeLiteralPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** BLG-09: the excerpt is the first 200 characters (code points, so an emoji is never cut in half). */
export function makeExcerpt(body: string): string {
  const characters: string[] = Array.from(body);
  if (characters.length <= EXCERPT_LENGTH) return body;
  return characters.slice(0, EXCERPT_LENGTH).join('');
}

/** The stored post facts that decide who may open it. */
export interface ReadablePostFacts {
  readonly authorId: string;
  readonly publicationStatus: 'Draft' | 'Published';
  readonly moderationState: 'Visible' | 'Hidden';
  readonly authorDeactivated: boolean;
}

/** The signed-in reader, or null for a guest. */
export interface PostReader {
  readonly id: string;
  readonly isAdministrator: boolean;
}

/**
 * BLG-02/03, GEN-09: the author reads every own post; an administrator reads any published post, including hidden
 * and deactivated-author posts, as moderation evidence, but never another user's draft; everyone else sees only public posts.
 */
export function canReadPost(post: ReadablePostFacts, reader: PostReader | null): boolean {
  if (reader !== null && reader.id === post.authorId) return true;
  if (reader !== null && reader.isAdministrator) return post.publicationStatus === 'Published';
  return isContentPubliclyVisible({
    publicationStatus: post.publicationStatus, moderationState: post.moderationState,
    authorStatus: post.authorDeactivated ? 'Deactivated' : 'Active',
  });
}
