export interface ContributorEntry {
  login: string;
  name?: string;
  contributions?: string[];
}

export interface ContributorsConfig {
  contributors?: ContributorEntry[];
  [key: string]: unknown;
}

export const CONTRIBUTION_TYPES: Record<string, string>;
export const TABLE_START: string;
export const TABLE_END: string;
export function typesFromLabels(labels: readonly (string | { name?: string })[]): string[];
export function addContributor(
  config: ContributorsConfig,
  login: string,
  types: readonly string[],
): ContributorsConfig;
export function renderTable(config: ContributorsConfig): string;
export function updateReadme(readme: string, config: ContributorsConfig): string;
