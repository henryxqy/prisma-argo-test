import node from '@prisma/composer/node';
import { rawHttpContract } from '@prisma/composer/http';
import { compute } from '@prisma/composer-prisma-cloud';
import { field, secretString } from '@prisma/composer/arktype';
import { type } from 'arktype';

export default compute({
  name: 'probe',
  deps: {},
  input: type({
    'argoAuth?': secretString(),
    'argoDomain?': field(type('string')),
    'uuid?': secretString(),
    'adminKey?': secretString(),
  }),
  build: node({ module: import.meta.url, entry: '../dist/server.mjs' }),
  expose: { http: rawHttpContract },
});
