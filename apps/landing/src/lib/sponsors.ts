export const sponsorsUrl = 'https://github.com/sponsors/srizan10';

/** Reads the goal off the public sponsors page, because GitHub's API only gives it to logged in users. */
export async function fetchGoal(url = sponsorsUrl) {
  const html = await fetch(url).then((res) => res.text());
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const [, percent, target] = text.match(/(\d+)% towards (\$[\d,]+) per month goal/) ?? [];
  return percent && target ? { percent: Number(percent), target } : undefined;
}
