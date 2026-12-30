export const updaterVersion = '1.2.1';

/** Keep native packaging as the default; universal is an explicit macOS target. */
export function packageArchitecture(requested, platform = process.platform, current = process.arch) {
  const arch = requested || current;
  if (platform === 'darwin' && !['arm64', 'x64', 'universal'].includes(arch))
    throw new Error(`Unsupported Mac package architecture: ${arch}`);
  if (arch === 'universal' && platform !== 'darwin')
    throw new Error('Universal Mac packaging requires macOS.');
  return arch;
}
