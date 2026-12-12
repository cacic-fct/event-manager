import { EventManagerKeycloakRole } from '@cacic-fct/shared-permissions';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { DEFAULT_KEYCLOAK_CLIENT_ID } from '../auth/auth.constants';
import { keycloakJsonResponse } from '../auth/keycloak-http';
import { KeycloakM2mTokenService } from '../auth/keycloak-m2m-token.service';

@Injectable()
export class ReviewerAccessService {
  constructor(
    private readonly tokens: KeycloakM2mTokenService,
    private readonly config: ConfigService,
  ) {}

  async members() {
    const token = await this.tokens.getClientCredentialsToken();
    const clientId = this.config.get<string>('KEYCLOAK_CLIENT_ID')?.trim() || DEFAULT_KEYCLOAK_CLIENT_ID;
    const realm = new URL(this.tokens.realmUrl);
    if (!/\/realms\/[^/]+$/.test(realm.pathname)) throw new Error('Invalid Keycloak realm URL');
    realm.pathname = realm.pathname.replace(/\/realms\//, '/admin/realms/');
    const api = axios.create({
      ...keycloakJsonResponse,
      baseURL: realm.href,
      headers: { Authorization: `Bearer ${token}` },
      maxRedirects: 0,
      timeout: 5000,
      signal: AbortSignal.timeout(10000),
    });
    const clients = await api.get<{ id: string; clientId: string }[]>('clients', { params: { clientId } });
    const client = clients.data.find((entry) => entry.clientId === clientId);
    if (!client?.id) throw new Error('Missing Event Manager client');

    const clientUuid = encodeURIComponent(client.id);
    async function enabledMembers(role: EventManagerKeycloakRole) {
      const ids = new Set<string>();
      const max = 100;
      for (let first = 0; ; first += max) {
        const { data } = await api.get<{ id: string; enabled: boolean }[]>(
          `clients/${clientUuid}/roles/${role}/users`,
          { params: { first, max, briefRepresentation: true } },
        );
        for (const user of data) {
          if (user.enabled === true && user.id) ids.add(user.id);
        }
        if (data.length < max) return ids;
      }
    }

    const [access, superAdmins] = await Promise.all([
      enabledMembers(EventManagerKeycloakRole.Access),
      enabledMembers(EventManagerKeycloakRole.SuperAdmin),
    ]);
    return { access, superAdmins };
  }
}
