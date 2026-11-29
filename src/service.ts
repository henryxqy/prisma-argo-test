import node from '@prisma/composer/node';
import { rawHttpContract } from '@prisma/composer/http';
import { compute } from '@prisma/composer-prisma-cloud';

export default compute({
  name: 'probe',
  deps: {},
  build: node({ module: import.meta.url, entry: '../dist/server.mjs' }),
  expose: { http: rawHttpContract },
});
