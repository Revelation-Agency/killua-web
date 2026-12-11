// Read the private topic array from stdin. Keep its source and base64url key
// outside the checkout. Redirect stdout to src/data/rep-guide.json.
import { createCipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const key = Buffer.from(process.env.REP_GUIDE_KEY ?? '', 'base64url');
if (key.length !== 32) throw new Error('REP_GUIDE_KEY must encode 32 random bytes');
const topics = JSON.parse(readFileSync(0, 'utf8'));
const sealed = topics.map(({ slug, group, title, ...content }) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(slug));
  const body = Buffer.concat([cipher.update(JSON.stringify(content), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { slug, group, title, iv: iv.toString('base64'), body: body.toString('base64') };
});
console.log(JSON.stringify(sealed, null, 2));
