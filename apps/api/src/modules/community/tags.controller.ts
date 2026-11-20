import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PostPageQueryDto, TagParamDto } from './post.dto';
import { PostsService } from './posts.service';
import type { PostPageView } from './post-view';

@ApiTags('community')
@Controller('tags')
export class TagsController {
  constructor(private readonly posts: PostsService) {}

  /** BLG-08: public for guests and registered users; the service decides which posts are public. */
  @Get(':tag/posts')
  @ApiOperation({ summary: 'BLG-08: public posts with one exact tag, ranked like the feed, ten per page' })
  @ApiOkResponse({ description: 'Ranked by visible likes plus comments, then newest first publication. An unknown tag is an empty page.' })
  list(@Param() params: TagParamDto, @Query() query: PostPageQueryDto): Promise<PostPageView> {
    return this.posts.listByTag(params.tag, query);
  }
}
