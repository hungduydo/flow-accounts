import { decrypt } from '../../utils/encryption';
import { log } from '../../utils/logger';

const IG_API = 'https://graph.instagram.com/v21.0';

export async function publishToInstagram(
  encryptedToken: string,
  igAccountId: string,
  caption: string,
  mediaUrls: string[],
  mediaType: string
): Promise<{ platformPostId: string }> {
  const accessToken = decrypt(encryptedToken);
  log.debug('[IG Publish] Starting publish', { igAccountId, mediaType, mediaCount: mediaUrls.length });

  if (mediaType === 'video' && mediaUrls.length > 0) {
    const containerRes = await fetch(`${IG_API}/${igAccountId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        media_type: 'REELS',
        video_url: mediaUrls[0],
        caption,
        access_token: accessToken,
      }),
    });
    if (!containerRes.ok) throw new Error(`Instagram reel container failed: ${await containerRes.text()}`);
    const container = await containerRes.json() as { id: string };

    await new Promise((r) => setTimeout(r, 5000));

    const publishRes = await fetch(`${IG_API}/${igAccountId}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creation_id: container.id, access_token: accessToken }),
    });
    if (!publishRes.ok) throw new Error(`Instagram reel publish failed: ${await publishRes.text()}`);
    const data = await publishRes.json() as { id: string };
    return { platformPostId: data.id };
  }

  // Image post — pass public URL directly (Instagram API requires accessible URL)
  const containerRes = await fetch(`${IG_API}/${igAccountId}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_url: mediaUrls[0],
      caption,
      access_token: accessToken,
    }),
  });
  if (!containerRes.ok) throw new Error(`Instagram image container failed: ${await containerRes.text()}`);
  const container = await containerRes.json() as { id: string };

  const publishRes = await fetch(`${IG_API}/${igAccountId}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ creation_id: container.id, access_token: accessToken }),
  });
  if (!publishRes.ok) throw new Error(`Instagram publish failed: ${await publishRes.text()}`);
  const data = await publishRes.json() as { id: string };
  return { platformPostId: data.id };
}
