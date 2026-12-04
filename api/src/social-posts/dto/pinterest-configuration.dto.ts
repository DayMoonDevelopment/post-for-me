import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsEnum, IsInt, Min, ValidateIf } from 'class-validator';

export class PinterestAiDisclosuresDto {
  @ApiProperty({
    description:
      'Creator AI declarations. An empty list declares neither category; this is not a boolean flag.',
    enum: ['AI_MODIFIED', 'SYNTHETIC_PERFORMER'],
    isArray: true,
  })
  @IsArray()
  @IsEnum(
    { AI_MODIFIED: 'AI_MODIFIED', SYNTHETIC_PERFORMER: 'SYNTHETIC_PERFORMER' },
    { each: true },
  )
  values: ('AI_MODIFIED' | 'SYNTHETIC_PERFORMER')[];
}

export class PinterestMediaSourceDto {
  @ApiProperty({ enum: ['multiple_image_urls'] })
  @IsEnum({ multiple_image_urls: 'multiple_image_urls' })
  source_type: 'multiple_image_urls';

  @ApiProperty({
    description:
      'Zero-based starting card. Must be smaller than the number of images. Omitted: Pinterest chooses the default.',
    required: false,
    minimum: 0,
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsInt()
  @Min(0)
  index?: number;
}
