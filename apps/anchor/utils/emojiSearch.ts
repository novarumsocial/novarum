import { db } from '../src/db';

// uFuzzy (~7 MB) is only used by emoji search, so it loads on the first search instead of at boot.
let fuzzy: InstanceType<typeof import('@leeoniya/ufuzzy').default> | undefined;
const getFuzzy = async () => (fuzzy ??= new (await import('@leeoniya/ufuzzy')).default());
let index: ReturnType<typeof loadIndex> | undefined;

async function loadIndex() {
  return db.query.emojis
    .findMany({
      columns: { name: true, unicode: true, url: true },
    })
    .then((emojis) => ({
      emojis,
      names: emojis.map((emoji) => emoji.name),
    }));
}

export async function searchEmojis(query: string, limit = 50) {
  const needle = query.trim().replaceAll(/[_-]+/g, ' ');
  if (!needle) return [];

  const { emojis, names } = await (index ??= loadIndex());
  const [indices, info, order] = (await getFuzzy()).search(names, needle, 0, 10_000);
  if (!indices) return [];

  return (info && order ? order.map((position) => info.idx[position]!) : indices)
    .slice(0, limit)
    .map((position) => emojis[position]!);
}
