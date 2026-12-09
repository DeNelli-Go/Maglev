/**
 * Whether this build can hand an APK to the installer. plugins/withSelfUpdate.js adds REQUEST_INSTALL_PACKAGES and a
 * Play build drops that plugin with the `canInstallApks` extra in app.json, so the Install label follows the
 * permission. Without it the same tap reads Open and the system decides what to do.
 * The unit scripts run in Node, where there is no Expo config: they see the full build.
 */
export function canInstallApks(): boolean {
  let constants: { expoConfig?: { extra?: { canInstallApks?: boolean } } | null } | undefined;
  try {
    constants = require('expo-constants').default;
  } catch {
    return true;
  }
  return constants?.expoConfig?.extra?.canInstallApks === true;
}
