import { validateMcpResourceEnvironment } from './shared/environment';

export function validateMcpAdminEnvironment(config: Record<string, unknown>, errors: string[]): void {
  validateMcpResourceEnvironment(config, errors, 'admin');
}
