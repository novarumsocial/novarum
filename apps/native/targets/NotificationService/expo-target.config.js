/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'notification-service',
  deploymentTarget: '16.4',
  // the app's own keychain, for the keys that open a push
  entitlements: {
    'keychain-access-groups': config.ios.entitlements['keychain-access-groups'],
  },
});
