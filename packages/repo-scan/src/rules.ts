import { contextPathProblem } from '@ai-code-reviewer/shared';

/**
 * Why a file or folder is not offered for analysis. Folders excluded by name
 * are never opened, so nothing inside them is read or even listed when the
 * browser allows it.
 */
export type ExclusionReason =
  | 'version-control'
  | 'dependencies'
  | 'build-output'
  | 'editor-config'
  | 'sensitive'
  | 'lockfile'
  | 'generated'
  | 'binary-type'
  | 'unsupported-type'
  | 'unsupported-path'
  | 'gitignored'
  | 'too-large'
  | 'binary-content'
  | 'not-utf8'
  | 'empty'
  | 'limit';

/** Plain-language explanation for each reason, shown in the UI. */
export const EXCLUSION_LABEL: Readonly<Record<ExclusionReason, string>> = {
  'version-control': 'Version control data (.git)',
  dependencies: 'Installed dependencies (node_modules, vendor, virtualenvs)',
  'build-output': 'Build output and caches',
  'editor-config': 'Editor and IDE settings',
  sensitive: 'Possibly sensitive (.env, keys, credentials)',
  lockfile: 'Lockfile',
  generated: 'Minified or generated file',
  'binary-type': 'Binary or media file',
  'unsupported-type': 'File type not supported for review',
  'unsupported-path': 'Path contains characters that cannot be sent',
  gitignored: 'Ignored by .gitignore',
  'too-large': 'Too large to read',
  'binary-content': 'Binary content',
  'not-utf8': 'Not valid UTF-8 text',
  empty: 'Empty file',
  limit: 'Not scanned: folder limits reached',
};

/** Short form for badges in the file tree; the full label is shown as its tooltip. */
export const EXCLUSION_SHORT_LABEL: Readonly<Record<ExclusionReason, string>> = {
  'version-control': 'Version control',
  dependencies: 'Dependencies',
  'build-output': 'Build output',
  'editor-config': 'Editor settings',
  sensitive: 'Sensitive',
  lockfile: 'Lockfile',
  generated: 'Generated',
  'binary-type': 'Binary',
  'unsupported-type': 'Unsupported type',
  'unsupported-path': 'Unsupported path',
  gitignored: '.gitignore',
  'too-large': 'Too large',
  'binary-content': 'Binary',
  'not-utf8': 'Not UTF-8',
  empty: 'Empty',
  limit: 'Not scanned',
};

const DIRECTORY_REASON: ReadonlyMap<string, ExclusionReason> = new Map([
  ...['.git', '.hg', '.svn'].map((name) => [name, 'version-control'] as const),
  ...[
    'node_modules',
    'bower_components',
    'jspm_packages',
    'vendor',
    '.venv',
    'venv',
    '__pypackages__',
    '.pnpm-store',
    '.yarn',
    'Pods',
    '.bundle',
  ].map((name) => [name, 'dependencies'] as const),
  ...[
    'dist',
    'build',
    'out',
    'target',
    'coverage',
    '.next',
    '.nuxt',
    '.svelte-kit',
    '.output',
    '.turbo',
    '.parcel-cache',
    '.cache',
    '.gradle',
    '__pycache__',
    '.pytest_cache',
    '.mypy_cache',
    '.ruff_cache',
    '.tox',
    'storybook-static',
  ].map((name) => [name, 'build-output'] as const),
  ...['.ssh', '.aws', '.gnupg', '.docker', '.kube', '.azure', '.gcloud'].map(
    (name) => [name, 'sensitive'] as const,
  ),
  ...['.idea', '.vscode', '.fleet'].map((name) => [name, 'editor-config'] as const),
]);

const SENSITIVE_FILE =
  /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|ppk|asc|gpg|tfstate|tfvars)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|\.npmrc|\.pypirc|\.netrc|\.htpasswd|\.git-credentials|credentials(?:\..*)?|secrets?\.(?:json|ya?ml|toml|env)|service[-_]?account.*\.json|kubeconfig)$/i;

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
]);

const GENERATED_FILE = /\.(?:min\.(?:js|css|mjs)|bundle\.js|chunk\.js|map)$/i;

const BINARY_EXTENSIONS = new Set(
  (
    'png jpg jpeg gif webp avif ico bmp tif tiff svg psd ai heic ' +
    'woff woff2 ttf otf eot ' +
    'zip tar gz tgz bz2 xz 7z rar jar war ear ' +
    'mp3 mp4 m4a mov avi mkv wav flac ogg webm ' +
    'pdf doc docx xls xlsx ppt pptx key numbers pages ' +
    'exe dll so dylib bin o a lib obj class pyc pyo wasm node ' +
    'db sqlite sqlite3 dat iso dmg'
  ).split(' '),
);

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

/** Reason a folder is never opened, or `null` to descend into it. */
export function directoryExclusion(name: string): ExclusionReason | null {
  return DIRECTORY_REASON.get(name) ?? null;
}

/**
 * Reason a file is excluded by default, or `null` when it may be read.
 * `path` is relative to the selected folder, with forward slashes.
 */
export function fileExclusion(path: string): ExclusionReason | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (SENSITIVE_FILE.test(name)) return 'sensitive';
  if (LOCKFILES.has(name.toLowerCase())) return 'lockfile';
  if (GENERATED_FILE.test(name)) return 'generated';
  if (BINARY_EXTENSIONS.has(extensionOf(name))) return 'binary-type';
  // Only what the API accepts as context can ever be sent.
  const problem = contextPathProblem(path);
  if (problem)
    return /type|could not be determined/i.test(problem) ? 'unsupported-type' : 'unsupported-path';
  return null;
}
