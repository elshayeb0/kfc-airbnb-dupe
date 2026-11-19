import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/*
 * ITN-03/10/14/21: OpenAPI response schemas for itinerary routes. These classes only document responses; the services
 * build the views (itinerary-view.ts, activities.service.ts, budget-summary.service.ts) and the API catalog in
 * docs/api/foundation-contracts.json stays the authority for every field and required list.
 */

const idPattern: string = '^[a-fA-F0-9]{24}$';
const decimalPattern: string = '^(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$';
const currencyPattern: string = '^[A-Z]{3}$';
const maximumSafeInteger: number = Number.MAX_SAFE_INTEGER;

/** Catalog `Author`: a deactivated author has a null ID and the name "Deleted user". */
export class ItineraryAuthorDto {
  @ApiProperty({ type: String, nullable: true, pattern: idPattern }) id!: string | null;
  @ApiProperty({ minLength: 1 }) name!: string;
}

/** Catalog `Day`: number and date derive from the start date and the day's place in the ordered list. */
export class ItineraryDayDto {
  @ApiProperty({ pattern: idPattern }) id!: string;
  @ApiProperty({ minimum: 1, maximum: 60 }) position!: number;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ minLength: 1 }) cityId!: string;
  @ApiPropertyOptional() notes?: string;
  @ApiProperty({ type: [String], description: 'Activity IDs of this day' }) activities!: string[];
}

/** Catalog `CloneAttribution`: root creator and immediate source of a clone. */
export class CloneAttributionDto {
  @ApiProperty({ pattern: idPattern }) originalItineraryId!: string;
  @ApiProperty({ type: ItineraryAuthorDto }) originalAuthor!: ItineraryAuthorDto;
  @ApiProperty({ pattern: idPattern }) sourceItineraryId!: string;
  @ApiProperty({ type: ItineraryAuthorDto }) sourceAuthor!: ItineraryAuthorDto;
}

/** Catalog `Itinerary`. */
export class ItineraryDto {
  @ApiProperty({ pattern: idPattern }) id!: string;
  @ApiProperty({ type: ItineraryAuthorDto }) owner!: ItineraryAuthorDto;
  @ApiProperty({ maxLength: 100 }) title!: string;
  @ApiProperty({ type: [String] }) countryCodes!: string[];
  @ApiProperty({ format: 'date' }) startDate!: string;
  @ApiProperty({ type: [ItineraryDayDto], maxItems: 60 }) days!: ItineraryDayDto[];
  @ApiProperty({ enum: ['Private', 'Public'] }) visibility!: 'Private' | 'Public';
  @ApiProperty({ enum: ['Visible', 'Hidden'] }) moderationState!: 'Visible' | 'Hidden';
  @ApiProperty({ type: CloneAttributionDto, nullable: true }) cloneAttribution!: CloneAttributionDto | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

/** Catalog `ItineraryPage`: ten per page. */
export class ItineraryPageDto {
  @ApiProperty({ type: [ItineraryDto] }) items!: ItineraryDto[];
  @ApiProperty({ minimum: 1, maximum: maximumSafeInteger }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: number;
  @ApiProperty({ minimum: 0, maximum: maximumSafeInteger }) total!: number;
}

/** Catalog `Cost`: the exact original amount and its supported currency. */
export class ActivityCostDto {
  @ApiProperty({ pattern: decimalPattern, example: '12.50' }) amount!: string;
  @ApiProperty({ pattern: currencyPattern, example: 'EUR' }) currency!: string;
}

/** Catalog `Media`: delivered with the shared media capability (SHR-MEDIA); empty until then. */
export class ActivityImageDto {
  @ApiProperty({ pattern: idPattern }) id!: string;
  @ApiProperty({ format: 'uri-reference' }) url!: string;
  @ApiProperty({ enum: ['image/jpeg', 'image/png'] }) mimeType!: string;
  @ApiProperty({ minimum: 1, maximum: 5242880 }) byteSize!: number;
}

/** Catalog `Activity`: absent optional fields answer null. */
export class ActivityDto {
  @ApiProperty({ pattern: idPattern }) id!: string;
  @ApiProperty({ pattern: idPattern }) itineraryId!: string;
  @ApiProperty({ pattern: idPattern }) dayId!: string;
  @ApiProperty({ minLength: 1 }) name!: string;
  @ApiProperty({ minLength: 1 }) description!: string;
  @ApiProperty({ type: String, nullable: true, pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }) time!: string | null;
  @ApiProperty({ type: ActivityCostDto, nullable: true }) cost!: ActivityCostDto | null;
  @ApiProperty({ type: String, nullable: true }) attractionId!: string | null;
  @ApiProperty({ type: [ActivityImageDto], maxItems: 5 }) images!: ActivityImageDto[];
}

/** Catalog `ActivityPage`: ten per page, oldest first. */
export class ActivityPageDto {
  @ApiProperty({ type: [ActivityDto] }) items!: ActivityDto[];
  @ApiProperty({ minimum: 1, maximum: maximumSafeInteger }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: number;
  @ApiProperty({ minimum: 0, maximum: maximumSafeInteger }) total!: number;
}

/** Catalog `CategoryTotal`. */
export class CategoryTotalDto {
  @ApiProperty({ enum: ['Food', 'Accommodation', 'LocalTransport', 'Activities', 'IntercityTransport'] }) category!: string;
  @ApiProperty({ pattern: decimalPattern }) amount!: string;
}

/** Catalog `DayTotal`. */
export class DayTotalDto {
  @ApiProperty({ pattern: idPattern }) dayId!: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ type: [CategoryTotalDto] }) categories!: CategoryTotalDto[];
  @ApiProperty({ pattern: decimalPattern }) total!: string;
}

/** Catalog `CityGroup`: consecutive days in one city. */
export class CityGroupTotalDto {
  @ApiProperty({ pattern: idPattern }) firstDayId!: string;
  @ApiProperty({ pattern: idPattern }) lastDayId!: string;
  @ApiProperty({ minLength: 1 }) cityId!: string;
  @ApiProperty({ minimum: 1, maximum: maximumSafeInteger }) dayCount!: number;
  @ApiProperty({ format: 'date' }) checkInDate!: string;
  @ApiProperty({ format: 'date' }) checkOutDate!: string;
  @ApiProperty({ pattern: decimalPattern }) total!: string;
}

/** Catalog `BudgetSummary`: every entry converted half-up to the target minor unit, then summed. */
export class BudgetSummaryDto {
  @ApiProperty({ pattern: currencyPattern }) currency!: string;
  @ApiProperty({ format: 'date-time' }) rateDate!: string;
  @ApiProperty() usingCachedRates!: boolean;
  @ApiProperty({ type: [CategoryTotalDto] }) categories!: CategoryTotalDto[];
  @ApiProperty({ type: [DayTotalDto] }) days!: DayTotalDto[];
  @ApiProperty({ type: [CityGroupTotalDto] }) cityGroups!: CityGroupTotalDto[];
  @ApiProperty({ pattern: decimalPattern }) total!: string;
}
