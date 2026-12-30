// What expo-sharing leaves out of the shares MainActivity receives on Android
import { withMainActivity, type ConfigPlugin } from 'expo/config-plugins';

const helper = `
  private fun prepareShare(intent: Intent) {
    // reopened from recents, Android hands over the old share again
    val fromRecents = (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (fromRecents && intent.action?.startsWith(Intent.ACTION_SEND) == true) {
      intent.action = Intent.ACTION_MAIN
    }
    // expo-sharing only looks for a message in "text/plain", so a .txt file would arrive empty
    if (intent.type == "text/plain" && intent.hasExtra(Intent.EXTRA_STREAM)) {
      intent.type = "application/octet-stream"
    }
  }

  override fun onNewIntent(intent: Intent) {
    prepareShare(intent)
    super.onNewIntent(intent)
  }
`;

const replaceOnce = (source: string, find: string, replacement: string) => {
  if (source.split(find).length !== 2) throw new Error(`share-intents: expected one "${find}"`);
  return source.replace(find, () => replacement);
};

const withShareIntents: ConfigPlugin = (config) =>
  withMainActivity(config, (mod) => {
    let source = mod.modResults.contents;
    source = replaceOnce(
      source,
      'import android.os.Bundle\n',
      'import android.content.Intent\nimport android.os.Bundle\n'
    );
    source = replaceOnce(
      source,
      'class MainActivity : ReactActivity() {\n',
      `class MainActivity : ReactActivity() {${helper}\n`
    );
    source = replaceOnce(
      source,
      'super.onCreate(null)',
      'prepareShare(intent)\n    super.onCreate(null)'
    );
    mod.modResults.contents = source;
    return mod;
  });

export default withShareIntents;
