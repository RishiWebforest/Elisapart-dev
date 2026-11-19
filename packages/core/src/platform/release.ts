// The release the running portal was built from. Set APP_RELEASE at build time (release step, kit 17);
// go-live records store it (PLAT-77). Without it the portal says "dev".
export function releaseVersion(): string {
  return process.env.APP_RELEASE?.trim() || 'dev';
}
