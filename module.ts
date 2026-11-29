import { appRoot } from '@prisma/composer';
import { publicUrl } from '@prisma/composer-prisma-cloud';
import probeService from './src/service.ts';

export default appRoot('prisma-argo-probe', ({ provision }) => {
  const probe = provision(probeService);
  provision(publicUrl({
    id: 'probe-page',
    url: publicUrl.prismaBuild(),
    target: probe.http,
  }));
});
