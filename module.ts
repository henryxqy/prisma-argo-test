import { appRoot } from '@prisma/composer';
import { publicUrl } from '@prisma/composer-prisma-cloud';
import probeService from './src/service.ts';

export default appRoot('dunkirk', ({ provision }) => {
  const probe = provision(probeService);
  provision(publicUrl({
    id: 'probePage',
    url: publicUrl.prismaBuild(),
    target: probe.http,
  }));
});
