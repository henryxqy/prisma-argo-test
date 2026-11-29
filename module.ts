import { appRoot } from '@prisma/composer';
import { publicUrl, variable } from '@prisma/composer-prisma-cloud';
import probeService from './src/service.ts';

export default appRoot('dunkirk', ({ provision }) => {
  const argoAuth = provision(variable.secret({ name: 'ARGO_AUTH' }), { id: 'argoAuth' });
  const argoDomain = provision(variable({ name: 'ARGO_DOMAIN' }), { id: 'argoDomain' });
  const uuid = provision(variable.secret({ name: 'UUID' }), { id: 'uuidValue' });
  const adminKey = provision(variable.secret({ name: 'ADMIN_KEY' }), { id: 'adminKey' });
  const probe = provision(probeService, { input: { argoAuth, argoDomain, uuid, adminKey } });
  provision(publicUrl({
    id: 'probePage',
    url: publicUrl.prismaBuild(),
    target: probe.http,
  }));
});
