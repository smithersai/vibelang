export interface TsgoOptions {
  /** Environment to read VIBELANG_TSGO from (default process.env). */
  env?: Record<string, string | undefined>;
  platform?: string;
  arch?: string;
  /** Module resolver for the platform package (default require.resolve). */
  resolve?: (specifier: string) => string;
  /** File existence test (default fs.existsSync). */
  exists?: (path: string) => boolean;
}
export interface TsgoCandidate {
  source: 'env' | 'local' | 'package';
  path: string;
}
export declare function binaryName(platform?: string): string;
export declare function localBuildPath(platform?: string, arch?: string): string;
export declare function platformPackage(platform?: string, arch?: string): string;
export declare function candidates(options?: TsgoOptions): TsgoCandidate[];
export declare function tsgoPath(options?: TsgoOptions): string;
