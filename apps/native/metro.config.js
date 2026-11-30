// Startup: production bundles drop unused exports (e.g. the ~1600 lucide icons we don't use) and only run a
// module when it's first used. Tree shaking is what makes inlineRequires safe (it keeps side-effect order).
process.env.EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH ??= '1';
process.env.EXPO_UNSTABLE_TREE_SHAKING ??= '1';

const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);
const getTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const options = await getTransformOptions(...args);
  return { ...options, transform: { ...options.transform, inlineRequires: true } };
};
// Expo detects the Bun workspace on its own, so `anchor` and hoisted packages resolve without extra setup
config.resolver.assetExts.push('opus'); // the sounds we share with the web

// NativeWind's native rem is 14, which made every `size-11` / `text-sm` 12.5% smaller than on the web
module.exports = withNativeWind(config, { input: './global.css', inlineRem: 16 });
