import { jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { ReviewerAccessService } from './reviewer-access.service';

describe('ReviewerAccessService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses the configured client UUID and collects enabled accounts across role pages', async () => {
    const get = jest.fn(async (path: string, options: { params: { first?: number } }) => {
      if (path === 'clients') return { data: [{ id: 'uuid', clientId: 'app' }] };
      if (path === 'clients/uuid/roles/super-admin/users') return { data: [{ id: 'super', enabled: true }] };
      if (path !== 'clients/uuid/roles/access/users') throw new Error('Unexpected request');
      if (options.params.first === 0) {
        return { data: Array.from({ length: 100 }, (_, i) => ({ id: String(i), enabled: i === 1 })) };
      }
      return { data: [{ id: 'last', enabled: true }, { id: '1', enabled: true }, { id: 'unknown' }] };
    });
    const create = jest.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const tokens = {
      realmUrl: 'https://example.org/auth/realms/test',
      getClientCredentialsToken: async () => 'test',
    };
    const service = new ReviewerAccessService(tokens as never, new ConfigService({ KEYCLOAK_CLIENT_ID: 'app' }));
    await expect(service.members()).resolves.toEqual({
      access: new Set(['1', 'last']),
      superAdmins: new Set(['super']),
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: 'https://example.org/auth/admin/realms/test',
        maxRedirects: 0,
      }),
    );
    expect(get).toHaveBeenCalledWith('clients', { params: { clientId: 'app' } });
  });
});
