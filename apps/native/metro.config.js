const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);
// Startup: modules only run when first used. No Expo tree shaking: it empties NativeWind's compiled
// global.css (injectData({})), so release builds render with no styles at all.
const getTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const options = await getTransformOptions(...args);
  return { ...options, transform: { ...options.transform, inlineRequires: true } };
};
// Expo detects the Bun workspace on its own, so `anchor` and hoisted packages resolve without extra setup
config.resolver.assetExts.push('opus'); // the sounds we share with the web

// NativeWind's native rem is 14, which made every `size-11` / `text-sm` 12.5% smaller than on the web
module.exports = withNativeWind(config, { input: './global.css', inlineRem: 16 });
