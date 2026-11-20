import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min, ValidateIf } from 'class-validator';
import { AccountsService } from '../accounts/accounts.service';
import type { PublicAuthorProfile } from '../accounts/contracts';
import { PUBLIC_AUTHOR_ITINERARIES } from '../itineraries/public-author-itineraries';
import type { PublicAuthorItineraries } from '../itineraries/public-author-itineraries';
import { ItineraryPageDto } from '../itineraries/itinerary-response.dto';
import type { ItineraryPageView } from '../itineraries/itinerary-view';
import { maximumFeedPage, PostIdParamDto } from './post.dto';
import { PostsService } from './posts.service';
import type { PostPageView } from './post-view';

function isSupplied(_object: object, value: unknown): boolean { return value !== undefined; }

/** BLG-12: independently select pages of an author's posts and itineraries. */
export class AuthorPageQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumFeedPage }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumFeedPage) postsPage?: number;
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumFeedPage }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumFeedPage) itinerariesPage?: number;
}

export class PublicAuthorDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class AuthorPostSummaryDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: PublicAuthorDto }) author!: PublicAuthorDto;
  @ApiProperty() title!: string;
  @ApiProperty() excerpt!: string;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ enum: ['Draft', 'Published'] }) publicationStatus!: 'Draft' | 'Published';
  @ApiProperty({ enum: ['Visible', 'Hidden'] }) moderationState!: 'Visible' | 'Hidden';
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) publishedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ minimum: 0 }) likeCount!: number;
  @ApiProperty({ minimum: 0 }) commentCount!: number;
}

export class AuthorPostPageDto {
  @ApiProperty({ type: [AuthorPostSummaryDto] }) items!: AuthorPostSummaryDto[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: number;
  @ApiProperty({ minimum: 0 }) total!: number;
}

export class AuthorPageDto {
  @ApiProperty({ type: PublicAuthorDto }) author!: PublicAuthorDto;
  @ApiProperty({ format: 'date-time' }) joinedAt!: string;
  @ApiProperty({ type: AuthorPostPageDto }) posts!: PostPageView;
  @ApiProperty({ type: ItineraryPageDto }) itineraries!: ItineraryPageView;
}

@ApiTags('community')
@Controller('authors')
export class AuthorsController {
  constructor(private readonly accounts: AccountsService, private readonly posts: PostsService, @Inject(PUBLIC_AUTHOR_ITINERARIES) private readonly itineraries: PublicAuthorItineraries) {}

  /** BLG-12: return independently paged public content for a non-deactivated author. */
  @Get(':id')
  @ApiOperation({ summary: 'BLG-12: public author profile, posts and itineraries' })
  @ApiOkResponse({ type: AuthorPageDto })
  async read(@Param() params: PostIdParamDto, @Query() query: AuthorPageQueryDto): Promise<AuthorPageDto> {
    const author: PublicAuthorProfile = await this.accounts.readPublicAuthorProfile(params.id);
    const [posts, itineraries]: [PostPageView, ItineraryPageView] = await Promise.all([
      this.posts.listPublicByAuthor(params.id, query.postsPage ?? 1),
      this.itineraries.listPublicByAuthor(params.id, query.itinerariesPage ?? 1),
    ]);
    return { author: { id: author.accountId, name: author.displayName }, joinedAt: author.joinedAt.toISOString(), posts, itineraries };
  }
}
