// app.json holds the config; Expo passes it in as `config`.
// SIMPLESWING_NO_WATCH=1 leaves the Apple Watch app out of the iOS project, for builds signed by a free
// (Personal Team) account: it can only sign for registered devices, so a watch target with no watch
// registered fails to sign. Regenerate without it: SIMPLESWING_NO_WATCH=1 npx expo prebuild -p ios --clean
module.exports = ({ config }) => {
  if (process.env.SIMPLESWING_NO_WATCH !== '1') return config;
  const name = (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin);
  return { ...config, plugins: config.plugins.filter((plugin) => name(plugin) !== '@bacons/apple-targets') };
};
