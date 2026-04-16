import { decrypt } from '../../utils/encryption';

export async function publishToInstagram(
  encryptedToken: string,
  igAccountId: string,
  caption: string,
  mediaUrls: string[],
  mediaType: string
): Promise<{ platformPostId: string }> {
  const accessToken = decrypt(encryptedToken);

  if (mediaType === 'video' && mediaUrls.length > 0) {
    // Step 1: create media container (Reel)
    const containerRes = await fetch(`https://graph.facebook.com/v18.0/${igAccountId}/media`, {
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

    // Step 2: poll until ready (simplified — in prod use webhook or polling loop)
    await new Promise((r) => setTimeout(r, 5000));

    // Step 3: publish
    const publishRes = await fetch(`https://graph.facebook.com/v18.0/${igAccountId}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creation_id: container.id, access_token: accessToken }),
    });
    if (!publishRes.ok) throw new Error(`Instagram reel publish failed: ${await publishRes.text()}`);
    const data = await publishRes.json() as { id: string };
    return { platformPostId: data.id };
  }

  // Image post
  const imageUrl = mediaUrls[0];
  const containerRes = await fetch(`https://graph.facebook.com/v18.0/${igAccountId}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_url: imageUrl,
      caption,
      access_token: accessToken,
    }),
  });
  if (!containerRes.ok) throw new Error(`Instagram image container failed: ${await containerRes.text()}`);
  const container = await containerRes.json() as { id: string };

  const publishRes = await fetch(`https://graph.facebook.com/v18.0/${igAccountId}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ creation_id: container.id, access_token: accessToken }),
  });
  if (!publishRes.ok) throw new Error(`Instagram publish failed: ${await publishRes.text()}`);
  const data = await publishRes.json() as { id: string };
  return { platformPostId: data.id };
}
