import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { SchemaObjectFactory } from '@nestjs/swagger/dist/services/schema-object-factory';
import { ModelPropertiesAccessor } from '@nestjs/swagger/dist/services/model-properties-accessor';
import { SwaggerTypesMapper } from '@nestjs/swagger/dist/services/swagger-types-mapper';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import {
  AccountConfigurationDetailsDto,
  InstagramConfigurationDto,
} from './post-configurations.dto';

describe('Instagram publishing configuration schema', () => {
  it.each([InstagramConfigurationDto, AccountConfigurationDetailsDto])(
    'exposes the same publishing options for %s',
    (dto) => {
      const schemas: Record<string, SchemaObject> = {};
      const factory = new SchemaObjectFactory(
        new ModelPropertiesAccessor(),
        new SwaggerTypesMapper(),
      );
      const name = factory.exploreModelSchema(dto, schemas);
      const schema = schemas[name];
      for (const field of [
        'poll_attachment',
        'is_poll_duration_extended',
        'is_comment_prompt_used',
        'is_paid_partnership',
        'branded_content_sponsor_ids',
        'caption',
        'media',
        'audio_configuration',
      ]) {
        expect(schema.properties).toHaveProperty(field);
        expect(schema.required ?? []).not.toContain(field);
      }
      expect(schemas.InstagramPollAttachmentDto.required).toEqual([
        'option_a',
        'option_b',
      ]);
    },
  );
});
