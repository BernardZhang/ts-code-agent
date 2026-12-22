/** An explicit allowlist assembled by the host, independent of model input. */
export class PermissionManager {
  private readonly allowed: ReadonlySet<string>;

  constructor(allowedTools: Iterable<string>) {
    this.allowed = new Set(allowedTools);
  }

  allowsTool(name: string): boolean {
    return this.allowed.has(name);
  }
}
