import workspace from '../workspace.config.json';

export interface Config {
  taskPrefixes: string[];
  environments: Record<string, string>;
}

export const config: Config = workspace;

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) {
    throw new Error(`Variável obrigatória ausente: ${name}`);
  }
  return value;
}

// Match exato, ignorando caixa: um nome desconhecido não implica deploy.
export function environmentFor(
  names: Array<string | undefined>,
  cfg = config,
): string | undefined {
  for (const name of names) {
    if (!name) {
      continue;
    }
    const entry = Object.entries(cfg.environments).find(
      ([key]) => key.toLowerCase() === name.toLowerCase(),
    );
    if (entry) {
      return entry[1];
    }
  }
}
