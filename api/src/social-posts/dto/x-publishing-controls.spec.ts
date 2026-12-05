import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { ModelPropertiesAccessor } from '@nestjs/swagger/dist/services/model-properties-accessor';
import { SchemaObjectFactory } from '@nestjs/swagger/dist/services/schema-object-factory';
import { SwaggerTypesMapper } from '@nestjs/swagger/dist/services/swagger-types-mapper';
import {
  AccountConfigurationDetailsDto,
  TwitterConfigurationDto,
} from './post-configurations.dto';

for (const dto of [TwitterConfigurationDto, AccountConfigurationDetailsDto]) {
  describe(`${dto.name} X publishing controls`, () => {
    it('exposes controls in the public Swagger schema', () => {
      const factory = new SchemaObjectFactory(
        new ModelPropertiesAccessor(),
        new SwaggerTypesMapper(),
      );
      const schemas: Record<string, SchemaObject> = {};
      factory.exploreModelSchema(dto, schemas);
      expect(schemas[dto.name].properties).toMatchObject({
        geo: { allOf: [{ $ref: '#/components/schemas/TwitterGeoDto' }] },
        edit_options: {
          allOf: [{ $ref: '#/components/schemas/TwitterEditOptionsDto' }],
        },
        tagged_user_ids: {
          type: 'array',
          maxItems: 10,
          items: { type: 'string' },
        },
        exclude_reply_user_ids: { type: 'array', items: { type: 'string' } },
      });
      expect(schemas[dto.name].required ?? []).not.toContain('geo');
      expect(schemas[dto.name].required ?? []).not.toContain('edit_options');
    });
    it.each([
      {},
      { geo: { place_id: 'place' } },
      { exclude_reply_user_ids: [] },
      { tagged_user_ids: ['123'] },
      { edit_options: { previous_post_id: '123' } },
    ])('preserves valid configuration %j', async (input) => {
      const config = plainToInstance(dto, input);
      expect(await validate(config)).toEqual([]);
      expect(config).toMatchObject(input);
    });

    it.each([
      { geo: {} },
      { geo: { place_id: ' ' } },
      { geo: [] },
      { geo: null },
      { tagged_user_ids: null },
      { exclude_reply_user_ids: null },
      { edit_options: null },
      { tagged_user_ids: Array(11).fill('123') },
      { tagged_user_ids: ['invalid'] },
      { exclude_reply_user_ids: [0] },
      { edit_options: {} },
      { edit_options: { previous_post_id: 0 } },
      { edit_options: { previous_post_id: '' } },
    ])('rejects malformed configuration %j', async (input) => {
      expect(
        (await validate(plainToInstance(dto, input))).length,
      ).toBeGreaterThan(0);
    });
  });
}
